import * as THREE from 'three';
import { TownRoadGraph } from './roadGraph';
import {
  ActiveCrime,
  AssailantActor,
  CivilianVehicle,
  OfficerActor,
  PedestrianActor,
  PoliceUnit,
  resolveCrimePrimaryAssailant,
} from './simActors';
import { AIDebugFlags, AIDebugStats, UnitStatus } from './types';

const MAX_LINE_VERTICES = 6144;
const MAX_NODE_INSTANCES = 512;
const MAX_STATUS_RINGS = 256;

interface Vec3Pt {
  x: number;
  y: number;
  z: number;
}

class DynamicLineLayer {
  public readonly lineSegments: THREE.LineSegments;
  private readonly positions: Float32Array;
  private readonly attr: THREE.BufferAttribute;
  private readonly mat: THREE.LineBasicMaterial;
  private count = 0;

  constructor(colorHex: number, parent: THREE.Group, renderOrder = 10) {
    this.positions = new Float32Array(MAX_LINE_VERTICES * 3);
    this.attr = new THREE.BufferAttribute(this.positions, 3);
    this.attr.setUsage(THREE.DynamicDrawUsage);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', this.attr);
    geo.setDrawRange(0, 0);
    // Opaque basic raster lines (zero alpha-blend fade overhead)
    this.mat = new THREE.LineBasicMaterial({
      color: colorHex,
      transparent: false,
      depthTest: true,
    });
    this.lineSegments = new THREE.LineSegments(geo, this.mat);
    this.lineSegments.frustumCulled = false;
    this.lineSegments.renderOrder = renderOrder;
    parent.add(this.lineSegments);
  }

  public begin(): void {
    this.count = 0;
  }

  public addSegment(
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
  ): void {
    if (this.count + 2 > MAX_LINE_VERTICES) return;
    if (
      !Number.isFinite(x1) ||
      !Number.isFinite(y1) ||
      !Number.isFinite(z1) ||
      !Number.isFinite(x2) ||
      !Number.isFinite(y2) ||
      !Number.isFinite(z2)
    ) {
      return;
    }
    const base = this.count * 3;
    this.positions[base] = x1;
    this.positions[base + 1] = y1;
    this.positions[base + 2] = z1;
    this.positions[base + 3] = x2;
    this.positions[base + 4] = y2;
    this.positions[base + 5] = z2;
    this.count += 2;
  }

  public addPolyline(points: Vec3Pt[]): void {
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i];
      const b = points[i + 1];
      this.addSegment(a.x, a.y, a.z, b.x, b.y, b.z);
    }
  }

  public addObservationConeLines(
    ox: number,
    oy: number,
    oz: number,
    yaw: number,
    halfAngleRad: number,
    range: number,
  ): void {
    const lx = ox + Math.sin(yaw - halfAngleRad) * range;
    const lz = oz + Math.cos(yaw - halfAngleRad) * range;
    const mx = ox + Math.sin(yaw) * range;
    const mz = oz + Math.cos(yaw) * range;
    const rx = ox + Math.sin(yaw + halfAngleRad) * range;
    const rz = oz + Math.cos(yaw + halfAngleRad) * range;
    this.addSegment(ox, oy, oz, lx, oy, lz);
    this.addSegment(ox, oy, oz, rx, oy, rz);
    this.addSegment(lx, oy, lz, mx, oy, mz);
    this.addSegment(mx, oy, mz, rx, oy, rz);
  }

  public addDiamondMarker(x: number, y: number, z: number, radius: number): void {
    this.addSegment(x, y, z - radius, x + radius, y, z);
    this.addSegment(x + radius, y, z, x, y, z + radius);
    this.addSegment(x, y, z + radius, x - radius, y, z);
    this.addSegment(x - radius, y, z, x, y, z - radius);
  }

  public addCrossMarker(x: number, y: number, z: number, radius: number): void {
    this.addSegment(x - radius, y, z - radius, x + radius, y, z + radius);
    this.addSegment(x - radius, y, z + radius, x + radius, y, z - radius);
  }

  public commit(forceVisible = true): void {
    this.lineSegments.visible = forceVisible && this.count > 0;
    this.lineSegments.geometry.setDrawRange(0, this.count);
    if (this.count > 0) {
      this.attr.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.lineSegments.geometry.dispose();
    this.mat.dispose();
  }
}

export class AIDebugVisualizer {
  private readonly root = new THREE.Group();
  private readonly policeLines: DynamicLineLayer;
  private readonly detourLines: DynamicLineLayer;
  private readonly pursuitLines: DynamicLineLayer;
  private readonly trafficLines: DynamicLineLayer;
  private readonly coneLines: DynamicLineLayer;
  private readonly coneLosLines: DynamicLineLayer;
  private readonly avoidLines: DynamicLineLayer;
  private readonly avoidTargetLines: DynamicLineLayer;
  private readonly avoidDestLines: DynamicLineLayer;

  private readonly nodeMarkers: THREE.InstancedMesh;
  private readonly crosswalkRings: THREE.InstancedMesh;
  private readonly statusRings: THREE.InstancedMesh;

  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  constructor(scene: THREE.Scene) {
    this.root.name = 'AIDebugVisualizerRoot';
    this.root.visible = false;
    scene.add(this.root);

    this.policeLines = new DynamicLineLayer(0x00ffff, this.root, 10);
    this.detourLines = new DynamicLineLayer(0xff00ff, this.root, 11);
    this.pursuitLines = new DynamicLineLayer(0xff6600, this.root, 10);
    this.trafficLines = new DynamicLineLayer(0x00ff88, this.root, 9);
    this.coneLines = new DynamicLineLayer(0x0088ff, this.root, 9);
    this.coneLosLines = new DynamicLineLayer(0xffff00, this.root, 10);
    this.avoidLines = new DynamicLineLayer(0xffff00, this.root, 11);
    this.avoidTargetLines = new DynamicLineLayer(0xff0000, this.root, 13);
    this.avoidDestLines = new DynamicLineLayer(0x00ff00, this.root, 13);

    const nodeGeo = new THREE.RingGeometry(0.9, 1.45, 16).rotateX(-Math.PI / 2);
    const nodeMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
    });
    this.nodeMarkers = new THREE.InstancedMesh(nodeGeo, nodeMat, MAX_NODE_INSTANCES);
    this.nodeMarkers.count = 0;
    this.nodeMarkers.frustumCulled = false;
    this.nodeMarkers.renderOrder = 11;
    this.root.add(this.nodeMarkers);

    const cwGeo = new THREE.CircleGeometry(0.55, 12).rotateX(-Math.PI / 2);
    const cwMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
    });
    this.crosswalkRings = new THREE.InstancedMesh(cwGeo, cwMat, MAX_NODE_INSTANCES);
    this.crosswalkRings.count = 0;
    this.crosswalkRings.frustumCulled = false;
    this.crosswalkRings.renderOrder = 12;
    this.root.add(this.crosswalkRings);

    const statusGeo = new THREE.RingGeometry(1.7, 2.25, 16).rotateX(-Math.PI / 2);
    const statusMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
    });
    this.statusRings = new THREE.InstancedMesh(statusGeo, statusMat, MAX_STATUS_RINGS);
    this.statusRings.count = 0;
    this.statusRings.frustumCulled = false;
    this.statusRings.renderOrder = 12;
    this.root.add(this.statusRings);
  }

  public computeStats(data: {
    units: PoliceUnit[];
    civilianCars: CivilianVehicle[];
    crimes: ActiveCrime[];
    roadGraph: TownRoadGraph | null;
  }): AIDebugStats {
    let activePoliceRoutes = 0;
    let activePursuits = 0;
    let impatientCount = 0;
    let reversingCount = 0;
    let avoidingCount = 0;

    for (const u of data.units) {
      if (u.status !== UnitStatus.AtStation && u.waypointIndex < u.waypoints.length) {
        activePoliceRoutes++;
      }
      if (u.status === UnitStatus.Pursuing) activePursuits++;
      if (u.impatience >= 0.45) impatientCount++;
      if (u.reverseTimer > 0) reversingCount++;
      if (u.debugAvoidActive) avoidingCount++;
    }

    let activeTrafficRoutes = 0;
    for (const c of data.civilianCars) {
      if (!c.immobilized) activeTrafficRoutes++;
      if (c.impatience >= 0.45) impatientCount++;
      if (c.reverseTimer > 0) reversingCount++;
      if (c.debugAvoidActive) avoidingCount++;
    }

    return {
      activePoliceRoutes,
      activePursuits,
      activeTrafficRoutes,
      impatientCount,
      reversingCount,
      avoidingCount,
      roadNodeCount: data.roadGraph?.nodes.length ?? 0,
      roadEdgeCount: data.roadGraph?.edges.length ?? 0,
    };
  }

  public update(
    flags: AIDebugFlags,
    data: {
      units: PoliceUnit[];
      officers?: OfficerActor[];
      civilianCars: CivilianVehicle[];
      crimes: ActiveCrime[];
      assailantsById: Map<string, AssailantActor>;
      pedestrians?: PedestrianActor[];
      roadGraph: TownRoadGraph | null;
      simTime?: number;
    },
  ): void {
    const anyOn =
      flags.showPolicePaths ||
      flags.showPursuitPaths ||
      flags.showTrafficRoutes ||
      flags.showNodesAndPriority ||
      flags.showAvoidanceAndStuck;

    this.root.visible = anyOn;
    if (!anyOn) return;

    const simTime = data.simTime ?? 0;
    const roadY = (data.roadGraph?.roadSurfaceY ?? 0.035) + 0.52;

    // 1. Police Basic Raster Routes (#00ffff), Detour/Multi-Stop (#ff00ff), & Observation Cones (#0088ff / #ffff00)
    this.policeLines.begin();
    this.detourLines.begin();
    this.coneLines.begin();
    this.coneLosLines.begin();

    if (flags.showPolicePaths) {
      for (const u of data.units) {
        if (u.status === UnitStatus.AtStation) continue;

        if (u.mounted && !u.immobilized) {
          const targetCone = u.debugLosActive ? this.coneLosLines : this.coneLines;
          targetCone.addObservationConeLines(u.pos.x, roadY - 0.14, u.pos.z, u.yaw, 0.72, 34.0);
        }

        if (u.debugLookaheadPos && !u.immobilized && u.mounted) {
          this.policeLines.addSegment(
            u.pos.x,
            roadY + 0.14,
            u.pos.z,
            u.debugLookaheadPos.x,
            roadY + 0.14,
            u.debugLookaheadPos.z,
          );
          this.policeLines.addDiamondMarker(
            u.debugLookaheadPos.x,
            roadY + 0.14,
            u.debugLookaheadPos.z,
            0.4,
          );
        }

        if (u.waypointIndex < u.waypoints.length) {
          const pts: Vec3Pt[] = [{ x: u.pos.x, y: roadY, z: u.pos.z }];
          for (let i = u.waypointIndex; i < u.waypoints.length; i++) {
            const wp = u.waypoints[i];
            pts.push({ x: wp.x, y: roadY, z: wp.z });
            this.policeLines.addCrossMarker(wp.x, roadY + 0.02, wp.z, 0.34);
          }

          if (u.lastDetourMode === 'splice_ahead') {
            this.detourLines.addPolyline(pts);
          } else {
            this.policeLines.addPolyline(pts);
          }
        }

        if (u.plannedStops && u.plannedStops.length > 0) {
          const stopPts: Vec3Pt[] = [{ x: u.pos.x, y: roadY + 0.08, z: u.pos.z }];
          for (const st of u.plannedStops) {
            stopPts.push({ x: st.x, y: roadY + 0.08, z: st.z });
            this.detourLines.addDiamondMarker(st.x, roadY + 0.12, st.z, 0.88);
          }
          if (stopPts.length >= 2) {
            this.detourLines.addPolyline(stopPts);
          }
        }
      }

      if (data.officers) {
        for (const off of data.officers) {
          if (off.hp <= 0 || off.boardingState !== 'dismounted') continue;

          this.coneLines.addObservationConeLines(
            off.pos.x,
            off.pos.y + 0.25,
            off.pos.z,
            off.yaw,
            0.78,
            20.0,
          );

          const path = off.footNav.path;
          if (!path || off.footNav.idx >= path.length) continue;
          const fy = off.pos.y + 0.36;
          const pts: Vec3Pt[] = [{ x: off.pos.x, y: fy, z: off.pos.z }];
          for (let i = off.footNav.idx; i < path.length; i++) {
            const wp = path[i];
            pts.push({ x: wp.x, y: fy, z: wp.z });
            this.policeLines.addCrossMarker(wp.x, fy, wp.z, 0.22);
          }
          this.policeLines.addPolyline(pts);
        }
      }
    }
    this.policeLines.commit();
    this.detourLines.commit();
    this.coneLines.commit();
    this.coneLosLines.commit();

    // 2. Pursuits (#ff6600 basic raster lines)
    this.pursuitLines.begin();
    if (flags.showPursuitPaths) {
      for (const cr of data.crimes) {
        const primarySuspect = resolveCrimePrimaryAssailant(cr, data.assailantsById);
        if (!cr.inVehiclePursuit || !primarySuspect?.alive) continue;
        const next = data.roadGraph?.getNodeById(cr.vehicleNextNodeId);
        if (next) {
          this.pursuitLines.addSegment(
            cr.vehiclePos.x,
            roadY + 0.16,
            cr.vehiclePos.z,
            next.x,
            roadY + 0.16,
            next.z,
          );
        }
        for (const u of data.units) {
          if (u.targetCrimeId === cr.id && u.status === UnitStatus.Pursuing) {
            this.pursuitLines.addSegment(
              u.pos.x,
              roadY + 0.25,
              u.pos.z,
              cr.vehiclePos.x,
              roadY + 0.25,
              cr.vehiclePos.z,
            );
          }
        }
      }
    }
    this.pursuitLines.commit();

    // 3. Civilian Traffic Basic Raster Polylines (#00ff88)
    this.trafficLines.begin();
    if (flags.showTrafficRoutes && data.roadGraph) {
      for (const car of data.civilianCars) {
        if (car.immobilized) continue;
        const pts: Vec3Pt[] = [{ x: car.pos.x, y: roadY - 0.1, z: car.pos.z }];
        if (car.debugNextTarget) {
          pts.push({ x: car.debugNextTarget.x, y: roadY - 0.1, z: car.debugNextTarget.z });
        }
        const nextNode = data.roadGraph.getNodeById(car.nextNodeId);
        if (nextNode) {
          pts.push({ x: nextNode.x, y: roadY - 0.1, z: nextNode.z });
        }
        for (let k = 0; k < Math.min(4, car.routeQueue.length); k++) {
          const qn = data.roadGraph.getNodeById(car.routeQueue[k]);
          if (qn) pts.push({ x: qn.x, y: roadY - 0.1, z: qn.z });
        }
        this.trafficLines.addPolyline(pts);
      }
    }
    this.trafficLines.commit();

    // 4. Road Nodes, Node Types, Crosswalks & Priorities
    let nodeCount = 0;
    let cwCount = 0;
    if (flags.showNodesAndPriority && data.roadGraph) {
      for (const n of data.roadGraph.nodes) {
        if (nodeCount >= MAX_NODE_INSTANCES) break;
        this.dummy.position.set(n.x, roadY - 0.2, n.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.nodeMarkers.setMatrixAt(nodeCount, this.dummy.matrix);

        if (n.nodeType === 'join') {
          this.tmpColor.setHex(0x00ffff);
        } else if (n.priority === 'stop') {
          this.tmpColor.setHex(0xff0000);
        } else if (n.priority === 'yield') {
          this.tmpColor.setHex(0xffaa00);
        } else if (n.priority === 'major') {
          this.tmpColor.setHex(0x00ff00);
        } else {
          this.tmpColor.setHex(0xff00ff);
        }
        this.nodeMarkers.setColorAt(nodeCount, this.tmpColor);
        nodeCount++;

        if (n.hasCrosswalk && cwCount < MAX_NODE_INSTANCES) {
          this.dummy.position.set(n.x, roadY - 0.18, n.z);
          this.dummy.updateMatrix();
          this.crosswalkRings.setMatrixAt(cwCount, this.dummy.matrix);
          cwCount++;
        }
      }
    }
    this.nodeMarkers.count = nodeCount;
    this.nodeMarkers.visible = nodeCount > 0;
    this.nodeMarkers.instanceMatrix.needsUpdate = true;
    if (this.nodeMarkers.instanceColor) this.nodeMarkers.instanceColor.needsUpdate = true;

    this.crosswalkRings.count = cwCount;
    this.crosswalkRings.visible = cwCount > 0;
    this.crosswalkRings.instanceMatrix.needsUpdate = true;

    // 5. Hard Square-Wave Strobing Red Targets (#ff0000) & Green/Lime Dest (#00ff00) — NO FADE
    const redStrobeOn = Math.floor(simTime * 12) % 2 === 0;
    const greenStrobeOn = Math.floor(simTime * 12 + 0.5) % 2 === 0;

    this.avoidLines.begin();
    this.avoidTargetLines.begin();
    this.avoidDestLines.begin();
    let statusCount = 0;

    if (flags.showAvoidanceAndStuck) {
      const addVehicleAvoidDebug = (
        x: number,
        z: number,
        yaw: number,
        impatience: number,
        reversing: boolean,
        avoidActive?: boolean,
        avoidTargets?: Array<{ x: number; z: number; kind: string }>,
        avoidDest?: { x: number; z: number } | null,
      ) => {
        if (reversing || impatience >= 0.45) {
          if (statusCount < MAX_STATUS_RINGS) {
            this.dummy.position.set(x, roadY - 0.1, z);
            this.dummy.rotation.set(0, 0, 0);
            this.dummy.scale.set(1, 1, 1);
            this.dummy.updateMatrix();
            this.statusRings.setMatrixAt(statusCount, this.dummy.matrix);
            this.tmpColor.setHex(reversing ? 0xff0000 : 0xffff00);
            this.statusRings.setColorAt(statusCount, this.tmpColor);
            statusCount++;
          }
        }
        const fx = Math.sin(yaw);
        const fz = Math.cos(yaw);
        if (avoidActive) {
          this.avoidLines.addSegment(x, roadY + 0.25, z, x + fx * 4.5, roadY + 0.25, z + fz * 4.5);
        }

        if (redStrobeOn && avoidTargets && avoidTargets.length > 0) {
          const originX = x + fx * 1.25;
          const originZ = z + fz * 1.25;
          for (const tgt of avoidTargets) {
            this.avoidTargetLines.addSegment(
              originX,
              roadY + 0.35,
              originZ,
              tgt.x,
              roadY + 0.35,
              tgt.z,
            );
            this.avoidTargetLines.addCrossMarker(tgt.x, roadY + 0.36, tgt.z, 0.55);
          }
        }

        if (greenStrobeOn && avoidDest) {
          this.avoidDestLines.addSegment(
            x,
            roadY + 0.32,
            z,
            avoidDest.x,
            roadY + 0.32,
            avoidDest.z,
          );
          this.avoidDestLines.addDiamondMarker(avoidDest.x, roadY + 0.35, avoidDest.z, 0.65);
        }
      };

      for (const u of data.units) {
        if (u.status === UnitStatus.AtStation) continue;
        addVehicleAvoidDebug(
          u.pos.x,
          u.pos.z,
          u.yaw,
          u.impatience,
          u.reverseTimer > 0,
          u.debugAvoidActive,
          u.debugAvoidTargets,
          u.debugAvoidDest,
        );
      }
      for (const car of data.civilianCars) {
        if (car.immobilized) continue;
        addVehicleAvoidDebug(
          car.pos.x,
          car.pos.z,
          car.yaw,
          car.impatience,
          car.reverseTimer > 0,
          car.debugAvoidActive,
          car.debugAvoidTargets,
          car.debugAvoidDest,
        );
      }
      if (data.pedestrians) {
        for (const ped of data.pedestrians) {
          if (ped.dead || ped.ragdoll.active) continue;
          if (ped.activeGoal === 'EVADE_VEHICLE' || ped.activeGoal === 'FLEE_THREAT') {
            this.avoidLines.addSegment(
              ped.pos.x,
              roadY + 0.15,
              ped.pos.z,
              ped.pos.x + ped.velX * 0.45,
              roadY + 0.15 + ped.jumpY,
              ped.pos.z + ped.velZ * 0.45,
            );
          }
          if (
            ped.activeGoal !== 'SIDEWALK_STROLL' &&
            ped.footNav.path &&
            ped.footNav.idx < ped.footNav.path.length
          ) {
            const fy = ped.pos.y + 0.3;
            const pts: Vec3Pt[] = [{ x: ped.pos.x, y: fy, z: ped.pos.z }];
            for (let i = ped.footNav.idx; i < ped.footNav.path.length; i++) {
              const wp = ped.footNav.path[i];
              pts.push({ x: wp.x, y: fy, z: wp.z });
            }
            this.avoidLines.addPolyline(pts);
          }
        }
      }
    }
    this.avoidLines.commit();
    this.avoidTargetLines.commit(redStrobeOn);
    this.avoidDestLines.commit(greenStrobeOn);

    this.statusRings.count = statusCount;
    this.statusRings.visible = statusCount > 0;
    this.statusRings.instanceMatrix.needsUpdate = true;
    if (this.statusRings.instanceColor) this.statusRings.instanceColor.needsUpdate = true;
  }

  public dispose(): void {
    this.policeLines.dispose();
    this.detourLines.dispose();
    this.pursuitLines.dispose();
    this.trafficLines.dispose();
    this.coneLines.dispose();
    this.coneLosLines.dispose();
    this.avoidLines.dispose();
    this.avoidTargetLines.dispose();
    this.avoidDestLines.dispose();
    this.nodeMarkers.geometry.dispose();
    (this.nodeMarkers.material as THREE.Material).dispose();
    this.crosswalkRings.geometry.dispose();
    (this.crosswalkRings.material as THREE.Material).dispose();
    this.statusRings.geometry.dispose();
    (this.statusRings.material as THREE.Material).dispose();
    this.root.parent?.remove(this.root);
  }
}
