import * as THREE from 'three';
import {
  AssetIssue,
  CustomMapAsset,
  EngineConfigAsset,
  LightbarAssetDef,
  LoadedJsonAssets,
  SeatPartSpec,
} from '../assets/assetTypes';
import { JsonAudioSynth } from '../assets/jsonAudioSynth';
import { isExperimentalComplexMeshesEnabled } from '../assets/jsonModelBuilder';
import { simEventLog } from '../assets/simEventLog';
import { TextureRegistry } from '../assets/textureRegistry';
import { StaticObstacleBVH, computeVehicleOBB } from './bvh';
import { CombatSystem, stepOfficerMoraleAndCowardice } from './combatSystem';
import {
  AvoidanceVehicleProxy,
  ImpatienceReverseState,
  computeAvoidanceSteerAndSpeed,
  computePurePursuitLookahead,
  computeUpcomingCornerSpeedCap,
  updateImpatienceAndReverse,
} from './drivingAvoidance';
import {
  FootNavGrid,
  FootSteeringHumanProxy,
  computeDoorApproachTarget,
  computeFootSteeringAndAvoidance,
  resolveHumanoidWithVehiclesAndEnv,
} from './footNav';
import { playBoundAudioEvent } from './eventBindings';
import {
  HumanoidAnimMode,
  beginRagdollRecoveryAnim,
  createHumanoidAnimState,
  stepHumanoidAnim,
} from './humanoidAnim';
import { lightbarModeToAssetId, updateLightbarVisuals } from './lightbarSystem';
import {
  RoadNode,
  getSurfaceHeight,
  pruneBacktrackSpikes,
  pruneLeadingWaypoints,
  TownRoadGraph,
  WorldConfig,
} from './roadGraph';
import { SceneWorldHierarchy } from './sceneHierarchy';
import {
  ActiveCrime,
  AssailantActor,
  CivilianVehicle,
  NailMatActor,
  OfficerActor,
  PedestrianActor,
  PersistentCorpse,
  PersistentWreck,
  PoliceUnit,
  VehicleSeatState,
  canUnitOperateLights,
  canUnitOperateSiren,
  createActorTraits,
  createFootNavState,
  createOfficerSideQuestState,
  findBestOfficerSeat,
  findBestPrisonerSeat,
  getDefaultSeatCapabilities,
  hasActiveDriver,
  isSeatEmpty,
  resolveCrimePrimaryAssailant,
  resolveUnitOfficers,
} from './simActors';
import { getPrecinctDoorPos } from './townBuilder';
import {
  DrivingMode,
  LightbarMode,
  LightbarStage,
  PoliceUnitGoalId,
  UnitStatus,
  WeatherCondition,
} from './types';
import {
  createHumanoid,
  createPoliceCruiser,
  syncHumanoidArsenalVisuals,
} from './vehicleModels';
import {
  applyVehicleWheelVisuals,
  createVehicleDynState,
  normalizeAngle,
  stepVehicleDynamics,
} from './vehiclePhysics';
import { createRagdollState, SimVfxManager, stepRagdollPhysics } from './vfx';

let officerIdSeq = 1;

function getSeatedTorsoScaleY(vehicleKind: string): number {
  switch (vehicleKind) {
    case 'sedan':
      return 0.76;
    case 'suv':
      return 0.86;
    case 'van':
      return 0.92;
    case 'apc':
      return 0.9;
    default:
      return 0.82;
  }
}

export function resetOfficerPose(off: OfficerActor, yaw: number): void {
  off.rig.root.rotation.set(0, yaw, 0);
  stepHumanoidAnim(off.rig, off.anim, 'idle', { snap: true, dt: 0 });
  if (off.rig.muzzleFlash) off.rig.muzzleFlash.visible = false;
}

function getUnitWheelbase(vehicleKind: string): number {
  if (vehicleKind === 'apc') return 3.2;
  if (vehicleKind === 'van') return 3.05;
  return 2.86;
}

function areNodePathsEqual(a: number[] | undefined, b: number[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function resolveSafeDriveTarget(
  rawTarget: THREE.Vector3,
  crime: ActiveCrime,
  roadGraph: TownRoadGraph,
  staticBvh: StaticObstacleBVH | undefined,
  halfW: number,
  halfL: number,
  shiftDist = 0,
  shiftYaw = 0,
): { spot: THREE.Vector3; segA: number; segB: number } {
  const entry = roadGraph.findNearestRoadEntryPoint(
    rawTarget.x,
    rawTarget.z,
    staticBvh,
    rawTarget.y,
  );
  if (crime.inVehiclePursuit) {
    if (crime.hasLineOfSight) {
      return {
        spot: rawTarget.clone(),
        segA: crime.vehicleNodeId,
        segB: crime.vehicleNextNodeId,
      };
    }
    const offRoadDist = Math.hypot(rawTarget.x - entry.point.x, rawTarget.z - entry.point.z);
    if (offRoadDist > 9 || (staticBvh && !staticBvh.sweepCorridor(entry.point.x, entry.point.z, rawTarget.x - entry.point.x, rawTarget.z - entry.point.z, Math.max(0.1, offRoadDist), halfW + 0.35, 0.35).clear)) {
      return {
        spot: entry.point.clone(),
        segA: entry.segmentNodeA,
        segB: entry.segmentNodeB,
      };
    }
    return {
      spot: rawTarget.clone(),
      segA: entry.segmentNodeA,
      segB: entry.segmentNodeB,
    };
  }

  // Foot crime: keep vehicle target on BVH-clear road/curb so cruisers never drive into walls/courtyards
  const roadBase = entry.point.clone();
  if (Math.abs(shiftDist) > 0.2) {
    const shifted = new THREE.Vector3(
      roadBase.x + Math.sin(shiftYaw) * shiftDist,
      roadBase.y,
      roadBase.z + Math.cos(shiftYaw) * shiftDist,
    );
    staticBvh?.resolveCircle(shifted, Math.max(halfW, halfL) + 0.45);
    const sDist = Math.hypot(shifted.x - roadBase.x, shifted.z - roadBase.z);
    const sClear =
      !staticBvh ||
      sDist < 0.25 ||
      staticBvh.sweepCorridor(
        roadBase.x,
        roadBase.z,
        shifted.x - roadBase.x,
        shifted.z - roadBase.z,
        sDist,
        halfW + 0.4,
        0.35,
      ).clear;
    if (sClear && shifted.distanceToSquared(roadBase) <= 22 * 22) {
      return {
        spot: shifted,
        segA: entry.segmentNodeA,
        segB: entry.segmentNodeB,
      };
    }
  }

  const offRoadDist = Math.hypot(rawTarget.x - roadBase.x, rawTarget.z - roadBase.z);
  if (
    offRoadDist <= 8.5 &&
    (!staticBvh ||
      offRoadDist < 0.25 ||
      staticBvh.sweepCorridor(
        roadBase.x,
        roadBase.z,
        rawTarget.x - roadBase.x,
        rawTarget.z - roadBase.z,
        offRoadDist,
        halfW + 0.45,
        0.35,
      ).clear)
  ) {
    return {
      spot: rawTarget.clone(),
      segA: entry.segmentNodeA,
      segB: entry.segmentNodeB,
    };
  }

  return {
    spot: roadBase,
    segA: entry.segmentNodeA,
    segB: entry.segmentNodeB,
  };
}

function resolveClearApronExitZ(
  pos: THREE.Vector3,
  apronExitX: number,
  preferredZ: number,
  doorZ: number,
  staticBvh?: StaticObstacleBVH,
  halfW = 0.96,
): number {
  if (!staticBvh) return preferredZ;
  const candidates = [pos.z, preferredZ, doorZ, 0];
  for (const cz of candidates) {
    const dx = apronExitX - pos.x;
    const dz = cz - pos.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.25 || staticBvh.sweepCorridor(pos.x, pos.z, dx / len, dz / len, len, halfW + 0.35, 0.3).clear) {
      return cz;
    }
  }
  return preferredZ;
}

function buildSegmentTargetRoute(
  roadGraph: TownRoadGraph,
  startPos: THREE.Vector3,
  startYaw: number,
  nodeAId: number,
  nodeBId: number,
  finalSpot: THREE.Vector3,
  aggressive: boolean,
  laneIndex: number,
  staticBvh?: StaticObstacleBVH,
): { waypoints: THREE.Vector3[]; routeNodeIds: number[] } {
  const res = roadGraph.planSegmentTargetRoute({
    startX: startPos.x,
    startZ: startPos.z,
    startYaw,
    nodeAId,
    nodeBId,
    finalSpot,
    aggressive,
    laneIndex,
    staticBvh,
    hintY: startPos.y,
  });
  return {
    waypoints: res.waypoints,
    routeNodeIds: res.routeNodeIds,
  };
}

function resolveActiveRoadSegment(
  pos: THREE.Vector3,
  yaw: number,
  routeNodeIds: number[] | undefined,
  roadGraph: TownRoadGraph,
): { fromNode: RoadNode; toNode: RoadNode } | null {
  if (!routeNodeIds || routeNodeIds.length < 2) return null;
  const fwdX = Math.sin(yaw);
  const fwdZ = Math.cos(yaw);
  let bestFrom: RoadNode | null = null;
  let bestTo: RoadNode | null = null;
  let bestScore = Infinity;

  for (let i = 0; i < routeNodeIds.length - 1; i++) {
    const a = roadGraph.getNodeById(routeNodeIds[i]);
    const b = roadGraph.getNodeById(routeNodeIds[i + 1]);
    if (!a || !b || a.id === b.id) continue;
    const edge = roadGraph.getEdge(a.id, b.id);
    if (!edge) continue;
    const prog = roadGraph.findDirectedEdgeProgress(pos.x, pos.z, a, b);
    if (prog.t < -0.15 || prog.t > 1.05) continue;
    const perpDist = Math.hypot(pos.x - prog.projX, pos.z - prog.projZ);
    if (perpDist > edge.roadWidth * 0.58 + 3.2) continue;
    const align = prog.tx * fwdX + prog.tz * fwdZ;
    if (align < -0.25) continue;
    const score = perpDist + (align < 0.35 ? 2.5 : 0);
    if (score < bestScore) {
      bestScore = score;
      bestFrom = a;
      bestTo = b;
    }
  }

  return bestFrom && bestTo ? { fromNode: bestFrom, toNode: bestTo } : null;
}

function pickPursuitCanvassTarget(
  unit: PoliceUnit,
  crime: ActiveCrime,
  roadGraph: TownRoadGraph,
  staticBvh: StaticObstacleBVH,
  laneIdx: number,
  aggressive: boolean,
  rng: () => number,
): { targetNodeId: number; waypoints: THREE.Vector3[]; routeNodeIds: number[] } | null {
  if (roadGraph.nodes.length === 0) return null;
  const entry = roadGraph.findNearestRoadEntryPoint(unit.pos.x, unit.pos.z, staticBvh, unit.pos.y);
  const fwdX = Math.sin(unit.yaw);
  const fwdZ = Math.cos(unit.yaw);
  const hasVel = crime.lastKnownVel.lengthSq() > 1.2;
  const velLen = hasVel ? crime.lastKnownVel.length() : 1;
  const velDirX = hasVel ? crime.lastKnownVel.x / velLen : fwdX;
  const velDirZ = hasVel ? crime.lastKnownVel.z / velLen : fwdZ;
  const roleIdx = Math.max(0, crime.assignedUnitIds.indexOf(unit.id));

  // Gather 1-hop and 2-hop candidate road nodes connected to BOTH ends of the current segment
  const candSet = new Set<number>();
  for (const seedId of [entry.segmentNodeA, entry.segmentNodeB, entry.nearestNode.id]) {
    const seedNode = roadGraph.getNodeById(seedId);
    if (!seedNode) continue;
    candSet.add(seedNode.id);
    for (const nbId of seedNode.neighbors) {
      candSet.add(nbId);
      const nb = roadGraph.getNodeById(nbId);
      if (nb) {
        for (const hop2 of nb.neighbors) {
          candSet.add(hop2);
        }
      }
    }
  }
  if (candSet.size === 0) {
    for (const n of roadGraph.nodes) {
      candSet.add(n.id);
    }
  }

  let bestNode: RoadNode | null = null;
  let bestScore = -Infinity;
  for (const nid of candSet) {
    const n = roadGraph.getNodeById(nid);
    if (!n) continue;
    const dx = n.x - unit.pos.x;
    const dz = n.z - unit.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 16) continue;
    const ux = dx / dist;
    const uz = dz / dist;
    const fwdDot = ux * fwdX + uz * fwdZ;
    const velDot = ux * velDirX + uz * velDirZ;
    const distToPred = Math.hypot(n.x - crime.predictedPos.x, n.z - crime.predictedPos.z);

    let score = fwdDot * 1.65 + velDot * (hasVel ? 1.8 : 0.4);
    if (nid === unit.pursuitCanvassNodeId) score -= 2.4;
    if (fwdDot < -0.2) score -= 3.2; // strongly discourage U-turns unless dead-end
    if (dist >= 26 && dist <= 105) score += 0.9;
    if (distToPred > 140) score -= (distToPred - 140) * 0.025;
    const angleSpread = ((roleIdx % 3) - 1) * 0.45;
    const spreadDot = ux * Math.sin(unit.yaw + angleSpread) + uz * Math.cos(unit.yaw + angleSpread);
    score += spreadDot * 0.65 + (rng() - 0.5) * 0.35;

    if (score > bestScore) {
      bestScore = score;
      bestNode = n;
    }
  }

  if (!bestNode) return null;
  const opt = roadGraph.findOptimalNodePath(unit.pos.x, unit.pos.z, unit.yaw, bestNode.id, staticBvh, unit.pos.y);
  if (opt.nodePath.length === 0) return null;
  const wps: THREE.Vector3[] = [];
  if (unit.pos.distanceToSquared(entry.point) > 7.5 * 7.5) {
    wps.push(entry.point);
  }
  wps.push(...roadGraph.buildLaneWaypoints(opt.nodePath, undefined, aggressive, laneIdx, unit.pos));
  pruneLeadingWaypoints(unit.pos, unit.yaw, wps, staticBvh);
  pruneBacktrackSpikes(wps, staticBvh);
  if (wps.length === 0) {
    wps.push(new THREE.Vector3(bestNode.x, bestNode.y, bestNode.z));
  }
  return {
    targetNodeId: bestNode.id,
    waypoints: wps,
    routeNodeIds: opt.nodePath.map((n) => n.id),
  };
}

function nudgeVehicleOntoClearRoad(
  unit: PoliceUnit,
  roadGraph: TownRoadGraph,
  staticBvh: StaticObstacleBVH,
  allVehicles: AvoidanceVehicleProxy[],
  surfaceSource: CustomMapAsset | WorldConfig,
): void {
  const entry = roadGraph.findNearestRoadEntryPoint(unit.pos.x, unit.pos.z, staticBvh, unit.pos.y);
  const segA = roadGraph.getNodeById(entry.segmentNodeA) ?? entry.nearestNode;
  const segB = roadGraph.getNodeById(entry.segmentNodeB);
  const fwdX = segB ? segB.x - segA.x : Math.sin(unit.yaw);
  const fwdZ = segB ? segB.z - segA.z : Math.cos(unit.yaw);
  const fwdLen = Math.hypot(fwdX, fwdZ) || 1;
  const tx = fwdX / fwdLen;
  const tz = fwdZ / fwdLen;
  const rightX = -tz;
  const rightZ = tx;

  const baseSpot = entry.point.clone();
  const offsets: Array<[number, number]> = [
    [0, 0],
    [rightX * 3.0, rightZ * 3.0],
    [-rightX * 3.0, -rightZ * 3.0],
    [tx * 4.5, tz * 4.5],
    [-tx * 4.5, -tz * 4.5],
  ];

  let chosen = baseSpot;
  for (const [ox, oz] of offsets) {
    const cand = new THREE.Vector3(baseSpot.x + ox, baseSpot.y, baseSpot.z + oz);
    staticBvh.resolveCircle(cand, Math.max(unit.halfW, unit.halfL) + 0.35);
    const blockedByVeh = allVehicles.some((v) => {
      if (v.id === unit.id) return false;
      const dx = v.x - cand.x;
      const dz = v.z - cand.z;
      return dx * dx + dz * dz < (v.halfL + unit.halfL + 0.5) ** 2 && Math.abs(dx) < v.halfL + unit.halfL;
    });
    if (!blockedByVeh) {
      chosen = cand;
      break;
    }
  }

  unit.pos.copy(chosen);
  unit.pos.y = getSurfaceHeight(unit.pos.x, unit.pos.z, surfaceSource, unit.pos.y);
  if (segB) {
    const wp = unit.waypoints[unit.waypointIndex];
    const toTargetX = wp ? wp.x - unit.pos.x : tx;
    const toTargetZ = wp ? wp.z - unit.pos.z : tz;
    if (toTargetX * tx + toTargetZ * tz >= 0) {
      unit.yaw = Math.atan2(tx, tz);
    } else {
      unit.yaw = Math.atan2(-tx, -tz);
    }
  }
  unit.speed = 0;
  unit.dyn.vx = 0;
  unit.dyn.vz = 0;
  unit.dyn.omega = 0;
  unit.avoidanceSteer = 0;
  unit.stuckTimer = 0;
  unit.reverseTimer = 0;
  unit.postReverseTimer = 0;
  unit.stallCount = 0;
  unit.stalledGoalTimer = 0;
  unit.repathTimer = 0;
  unit.waypoints = [];
  unit.waypointIndex = 0;
}

function clearInvestigateScene(unit: PoliceUnit): void {
  unit.investigateScenePos = null;
  unit.investigateTimer = 0;
  unit.investigateWaypoints = [];
  unit.investigateIdx = 0;
  unit.investigateStopDwell = 0;
  unit.investigateStallTimer = 0;
}

function clearAreaSearch(unit: PoliceUnit): void {
  unit.searchTimer = 0;
  unit.searchWaypoints = [];
  unit.searchIdx = 0;
}

function clearRouteCommitState(unit: PoliceUnit): void {
  unit.committedTargetPos = null;
  unit.committedTargetSegA = undefined;
  unit.committedTargetSegB = undefined;
  unit.targetCommitTimer = 0;
  unit.plannedStops = [];
  unit.lastDetourMode = undefined;
  unit.debugAvoidTargets = undefined;
  unit.debugAvoidDest = null;
  unit.debugLookaheadPos = null;
}

function hasVerifiedSceneToInvestigate(
  unit: PoliceUnit,
  scenePos: THREE.Vector3 | null,
  livingFieldCrew: OfficerActor[],
  persistentWrecks: PersistentWreck[],
  persistentCorpses: PersistentCorpse[],
  assailants: AssailantActor[],
): boolean {
  if (!scenePos || unit.immobilized || livingFieldCrew.length === 0) return false;
  if (!Number.isFinite(scenePos.x) || !Number.isFinite(scenePos.z)) return false;
  if (unit.pos.distanceToSquared(scenePos) > 44 * 44) return false;
  const crewNearScene = livingFieldCrew.some((o) => o.pos.distanceToSquared(scenePos) <= 38 * 38);
  if (!crewNearScene) return false;

  const sceneRadiusSq = 34 * 34;
  for (const w of persistentWrecks) {
    if ((w.x - scenePos.x) ** 2 + (w.z - scenePos.z) ** 2 <= sceneRadiusSq) return true;
  }
  for (const c of persistentCorpses) {
    if ((c.x - scenePos.x) ** 2 + (c.z - scenePos.z) ** 2 <= sceneRadiusSq) return true;
  }
  for (const a of assailants) {
    if (a.custodyState === 'booked') continue;
    if ((a.pos.x - scenePos.x) ** 2 + (a.pos.z - scenePos.z) ** 2 <= sceneRadiusSq) return true;
  }
  // Also allow freshly dismounted on-scene sweep if crew is right beside the scene spot
  return livingFieldCrew.some((o) => o.pos.distanceToSquared(scenePos) <= 20 * 20);
}

export function applyOfficerSeatedPose(
  off: OfficerActor,
  unit: PoliceUnit,
  seat: VehicleSeatState,
  dt = 0.016,
): void {
  const cos = Math.cos(unit.yaw);
  const sin = Math.sin(unit.yaw);
  const lx = seat.localOffset.x;
  const ly = seat.localOffset.y;
  const lz = seat.localOffset.z;

  // World position mirrors seat transform for AI/distance queries while scene-graph rig stays parented under unit.rig.root
  const wx = unit.pos.x + lx * cos + lz * sin;
  const wz = unit.pos.z - lx * sin + lz * cos;
  const wy = unit.pos.y;

  off.pos.set(wx, wy, wz);
  off.yaw = unit.yaw;
  off.locationState = 'field';

  if (off.rig.root.parent !== unit.rig.root) {
    unit.rig.root.add(off.rig.root);
  }
  off.rig.root.visible = true;
  off.rig.root.position.set(lx, 0, lz);
  stepHumanoidAnim(off.rig, off.anim, 'seated', {
    isDriver: seat.role === 'driver',
    seatedPitch: seat.seatedPitch,
    torsoScaleY: getSeatedTorsoScaleY(unit.vehicleKind),
    hipY: Math.max(0.44, ly - 0.06),
    steerAngle: unit.dyn.steerAngle,
    dt,
  });
}

export function seatOffsetToWorld(
  unit: PoliceUnit,
  offset: THREE.Vector3,
  out = new THREE.Vector3(),
): THREE.Vector3 {
  const cos = Math.cos(unit.yaw);
  const sin = Math.sin(unit.yaw);
  return out.set(
    unit.pos.x + offset.x * cos + offset.z * sin,
    unit.pos.y,
    unit.pos.z - offset.x * sin + offset.z * cos,
  );
}

export function updateVehicleHinges(unit: PoliceUnit, dt: number): void {
  if (!isExperimentalComplexMeshesEnabled()) return;
  const openHinges = new Set<string>();
  for (const seat of unit.seats) {
    if (seat.doorOpenTimer > 0) {
      seat.doorOpenTimer = Math.max(0, seat.doorOpenTimer - dt);
      if (seat.hingePartId) openHinges.add(seat.hingePartId);
    }
  }
  for (const [hingeId, hinge] of Object.entries(unit.hinges)) {
    const isOpen = openHinges.has(hingeId) || unit.status === UnitStatus.Dismounting;
    const target = isOpen ? hinge.spec.openAngle : hinge.spec.closedAngle ?? 0;
    const speed = hinge.spec.speed && hinge.spec.speed > 0 ? hinge.spec.speed : 5.5;
    hinge.currentAngle = THREE.MathUtils.damp(hinge.currentAngle, target, speed, dt);
    hinge.object.rotation.set(
      hinge.spec.axis === 'x' ? hinge.currentAngle : 0,
      hinge.spec.axis === 'y' ? hinge.currentAngle : 0,
      hinge.spec.axis === 'z' ? hinge.currentAngle : 0,
    );
  }
}

export function canOfficerOperateVehicle(
  officer: Pick<OfficerActor, 'officerClass'>,
  unit: Pick<PoliceUnit, 'vehicleClass'>,
): boolean {
  return officer.officerClass >= unit.vehicleClass;
}

export function assignOfficerToUnitSeat(
  off: OfficerActor,
  unit: PoliceUnit,
  preferredSeatIndex?: number,
): boolean {
  if (!unit.officerRefs.includes(off.id) && !canOfficerOperateVehicle(off, unit)) return false;
  const seat = findBestOfficerSeat(unit, preferredSeatIndex);
  if (!seat) return false;

  const seatIdx = seat.slotIndex;
  seat.occupantOfficerId = off.id;
  seat.doorOpenTimer = 0.85;

  off.occupiedUnitId = unit.id;
  off.occupiedSeatIndex = seatIdx;
  off.targetUnitId = unit.id;
  off.targetSeatIndex = seatIdx;
  off.boardingState = 'seated';
  off.mountPhase = 'walk';
  off.boardTimer = 0;
  off.ragdoll.active = false;
  off.roamTarget = null;
  if (!unit.officerRefs.includes(off.id)) {
    unit.officerRefs.push(off.id);
    if (!off.unitId) off.unitId = unit.id;
  }
  applyOfficerSeatedPose(off, unit, seat);
  return true;
}

export function applyPrisonerSeatedPose(
  suspect: AssailantActor,
  unit: PoliceUnit,
  seat: VehicleSeatState,
  dt = 0.016,
): void {
  const cos = Math.cos(unit.yaw);
  const sin = Math.sin(unit.yaw);
  const lx = seat.localOffset.x;
  const ly = seat.localOffset.y;
  const lz = seat.localOffset.z;
  const wx = unit.pos.x + lx * cos + lz * sin;
  const wz = unit.pos.z - lx * sin + lz * cos;
  suspect.pos.set(wx, unit.pos.y, wz);
  suspect.yaw = unit.yaw;
  if (suspect.rig.root.parent !== unit.rig.root) {
    unit.rig.root.add(suspect.rig.root);
  }
  suspect.rig.root.visible = true;
  suspect.rig.root.position.set(lx, 0, lz);
  suspect.rig.root.rotation.set(0, 0, 0);
  syncHumanoidArsenalVisuals(suspect.rig, suspect.arsenal, suspect.custodyState);
  stepHumanoidAnim(suspect.rig, suspect.anim, 'cuffed_seated', {
    isDriver: false,
    seatedPitch: seat.seatedPitch,
    torsoScaleY: getSeatedTorsoScaleY(unit.vehicleKind),
    hipY: Math.max(0.44, ly - 0.06),
    dt,
  });
}

export function assignPrisonerToUnitSeat(
  suspect: AssailantActor,
  unit: PoliceUnit,
): boolean {
  const seat = findBestPrisonerSeat(unit);
  if (!seat) return false;
  seat.occupantSuspectId = suspect.id;
  seat.doorOpenTimer = 1.05;
  suspect.custodyState = 'in_cruiser';
  suspect.inVehicle = true;
  suspect.escortingOfficerId = null;
  suspect.occupiedUnitId = unit.id;
  suspect.occupiedSeatIndex = seat.slotIndex;
  suspect.velX = 0;
  suspect.velZ = 0;
  suspect.ragdoll.active = false;
  if (suspect.rig.threatRing) suspect.rig.threatRing.visible = false;
  if (suspect.rig.muzzleFlash) suspect.rig.muzzleFlash.visible = false;
  applyPrisonerSeatedPose(suspect, unit, seat);
  return true;
}

export function ejectPrisonerFromSeat(
  suspect: AssailantActor,
  unit: PoliceUnit,
  staticBvh: StaticObstacleBVH,
  surfaceSource: CustomMapAsset | WorldConfig,
  hierarchy?: SceneWorldHierarchy,
): boolean {
  if (suspect.occupiedUnitId !== unit.id || suspect.occupiedSeatIndex === null) return false;
  const seat = unit.seats.find((s) => s.slotIndex === suspect.occupiedSeatIndex);
  if (seat) {
    if (seat.occupantSuspectId === suspect.id) seat.occupantSuspectId = null;
    seat.doorOpenTimer = 1.1;
    seatOffsetToWorld(unit, seat.exitOffset, suspect.pos);
  } else {
    suspect.pos.set(unit.pos.x - 1.35, unit.pos.y, unit.pos.z - 0.8);
  }
  staticBvh.resolveCircle(suspect.pos, 0.45);
  suspect.pos.y = getSurfaceHeight(suspect.pos.x, suspect.pos.z, surfaceSource);

  if (hierarchy) {
    hierarchy.addEntity(suspect.rig.root);
  } else if (suspect.rig.root.parent === unit.rig.root) {
    unit.rig.root.parent?.add(suspect.rig.root);
  }
  suspect.occupiedUnitId = null;
  suspect.occupiedSeatIndex = null;
  suspect.custodyState = 'cuffed';
  suspect.inVehicle = false;
  suspect.yaw = unit.yaw + (seat && seat.localOffset.x < 0 ? -Math.PI * 0.45 : Math.PI * 0.45);
  suspect.rig.root.position.copy(suspect.pos);
  suspect.rig.root.rotation.set(0, suspect.yaw, 0);
  suspect.rig.root.visible = true;
  syncHumanoidArsenalVisuals(suspect.rig, suspect.arsenal, 'cuffed');
  stepHumanoidAnim(suspect.rig, suspect.anim, 'cuffed_idle', { snap: true, dt: 0 });
  return true;
}

function ensureDriverSeatOccupied(
  unit: PoliceUnit,
  officersById: Map<string, OfficerActor>,
): boolean {
  if (hasActiveDriver(unit, officersById)) return true;
  const driverSeat = unit.seats.find(
    (s) => s.capabilities.canDrive && s.capabilities.allowOfficer && isSeatEmpty(s),
  );
  if (!driverSeat) return false;
  for (const s of unit.seats) {
    if (!s.occupantOfficerId || s === driverSeat) continue;
    const off = officersById.get(s.occupantOfficerId);
    if (off && off.hp > 0 && off.boardingState === 'seated') {
      s.occupantOfficerId = null;
      driverSeat.occupantOfficerId = off.id;
      off.occupiedSeatIndex = driverSeat.slotIndex;
      off.targetSeatIndex = driverSeat.slotIndex;
      applyOfficerSeatedPose(off, unit, driverSeat);
      return true;
    }
  }
  return false;
}

export function ejectOfficerFromSeat(
  off: OfficerActor,
  unit: PoliceUnit,
  staticBvh: StaticObstacleBVH,
  surfaceSource: CustomMapAsset | WorldConfig,
  hierarchy?: SceneWorldHierarchy,
): boolean {
  if (off.occupiedUnitId !== unit.id || off.occupiedSeatIndex === null) return false;
  const seat = unit.seats.find((s) => s.slotIndex === off.occupiedSeatIndex) ?? unit.seats[off.occupiedSeatIndex];
  if (seat) {
    if (seat.occupantOfficerId === off.id) seat.occupantOfficerId = null;
    seat.doorOpenTimer = 1.05;
    seatOffsetToWorld(unit, seat.exitOffset, off.pos);
  } else {
    off.pos.set(unit.pos.x + 1.35, unit.pos.y, unit.pos.z);
  }
  staticBvh.resolveCircle(off.pos, 0.45);
  off.pos.y = getSurfaceHeight(off.pos.x, off.pos.z, surfaceSource);

  if (hierarchy) {
    hierarchy.addEntity(off.rig.root);
  } else if (off.rig.root.parent === unit.rig.root) {
    unit.rig.root.parent?.add(off.rig.root);
  }

  off.occupiedUnitId = null;
  off.occupiedSeatIndex = null;
  off.boardingState = 'dismounted';
  off.mountPhase = 'walk';
  off.boardTimer = 0;
  off.ragdoll.active = false;
  off.yaw = unit.yaw + (seat && seat.localOffset.x < 0 ? -Math.PI * 0.35 : Math.PI * 0.35);
  resetOfficerPose(off, off.yaw);
  off.rig.root.position.copy(off.pos);
  off.rig.root.visible = true;
  return true;
}

export function buildSeatStatesFromRig(rigSeats: PoliceUnit['rig']['seats'], hinges: PoliceUnit['hinges']): VehicleSeatState[] {
  if (rigSeats.length > 0) {
    return rigSeats.map((s, idx) => {
      const slotIndex = s.spec.slotIndex ?? idx;
      const enterTuple = s.spec.mountPoint ?? s.spec.enterOffset ?? [s.localOffset.x >= 0 ? 1.45 : -1.45, 0, s.localOffset.z];
      const exitTuple = s.spec.exitOffset ?? s.spec.mountPoint ?? s.spec.enterOffset ?? [s.localOffset.x >= 0 ? 1.45 : -1.45, 0, s.localOffset.z];
      return {
        slotIndex,
        role: s.spec.role,
        spec: s.spec,
        localOffset: s.localOffset.clone(),
        enterOffset: new THREE.Vector3(...enterTuple),
        exitOffset: new THREE.Vector3(...exitTuple),
        mountPoint: new THREE.Vector3(...enterTuple),
        hingePartId: s.spec.hingePartId,
        hingeRef: s.spec.hingePartId ? hinges[s.spec.hingePartId] : undefined,
        seatedPitch: s.spec.seatedPitch ?? -1.48,
        capabilities: getDefaultSeatCapabilities(s.spec.role, slotIndex, s.spec.capabilities),
        occupantOfficerId: null,
        occupantSuspectId: null,
        doorOpenTimer: 0,
      };
    });
  }

  // Fallback front driver/passenger/prisoner seats if custom model omitted explicit seat parts
  const fallbackSpecs: Array<{ spec: SeatPartSpec; local: [number, number, number]; exit: [number, number, number] }> = [
    {
      spec: {
        slotIndex: 0,
        role: 'driver',
        enterOffset: [1.38, 0, 0.25],
        exitOffset: [1.45, 0, 0.25],
        seatedPitch: -1.48,
        capabilities: { canDrive: true, canOperateLights: true, canOperateSiren: true, allowOfficer: true, allowPrisoner: false },
      },
      local: [0.42, 0.62, 0.22],
      exit: [1.45, 0, 0.25],
    },
    {
      spec: {
        slotIndex: 1,
        role: 'passenger',
        enterOffset: [-1.38, 0, 0.25],
        exitOffset: [-1.45, 0, 0.25],
        seatedPitch: -1.48,
        capabilities: { canDrive: false, canOperateLights: true, canOperateSiren: true, allowOfficer: true, allowPrisoner: false },
      },
      local: [-0.42, 0.62, 0.22],
      exit: [-1.45, 0, 0.25],
    },
    {
      spec: {
        slotIndex: 2,
        role: 'prisoner',
        enterOffset: [1.38, 0, -0.78],
        exitOffset: [1.45, 0, -0.78],
        seatedPitch: -1.48,
        capabilities: { canDrive: false, canOperateLights: false, canOperateSiren: false, allowOfficer: false, allowPrisoner: true },
      },
      local: [0.38, 0.62, -0.78],
      exit: [1.45, 0, -0.78],
    },
    {
      spec: {
        slotIndex: 3,
        role: 'prisoner',
        enterOffset: [-1.38, 0, -0.78],
        exitOffset: [-1.45, 0, -0.78],
        seatedPitch: -1.48,
        capabilities: { canDrive: false, canOperateLights: false, canOperateSiren: false, allowOfficer: false, allowPrisoner: true },
      },
      local: [-0.38, 0.62, -0.78],
      exit: [-1.45, 0, -0.78],
    },
  ];
  return fallbackSpecs.map((f, idx) => ({
    slotIndex: idx,
    role: f.spec.role,
    spec: f.spec,
    localOffset: new THREE.Vector3(...f.local),
    enterOffset: new THREE.Vector3(...(f.spec.enterOffset ?? f.exit)),
    exitOffset: new THREE.Vector3(...f.exit),
    mountPoint: new THREE.Vector3(...(f.spec.enterOffset ?? f.exit)),
    seatedPitch: f.spec.seatedPitch ?? -1.48,
    capabilities: getDefaultSeatCapabilities(f.spec.role, idx, f.spec.capabilities),
    occupantOfficerId: null,
    occupantSuspectId: null,
    doorOpenTimer: 0,
  }));
}

export function spawnPoliceUnits(
  hierarchy: SceneWorldHierarchy,
  config: EngineConfigAsset,
  assets: LoadedJsonAssets,
  textures: TextureRegistry,
  isSoftwareGl: boolean,
  rng: () => number,
  clickables: THREE.Object3D[],
  onAssetIssue?: (issue: AssetIssue) => void,
  map?: CustomMapAsset,
): { units: PoliceUnit[]; officers: OfficerActor[] } {
  const units: PoliceUnit[] = [];
  const officers: OfficerActor[] = [];
  const palette = config.vehicles.paintPalette;
  const stationBays = map?.stationBays?.length ? map.stationBays : config.vehicles.stationBays;

  const doorSpec = map
    ? getPrecinctDoorPos(map, config)
    : {
        x: config.world.apronBounds.maxX - 17,
        y: config.world.surfaceHeights.apron,
        z: -38,
      };

  stationBays.forEach((bay, idx) => {
    const baseSwatch = palette[Math.floor(rng() * palette.length)] ?? palette[0];
    const baseColorHex = parseInt(baseSwatch.color.replace('#', ''), 16);
    const parkPos = new THREE.Vector3(...bay.parkPos);
    const vehDef = assets.vehicleDefs?.[bay.vehicleKind];
    const resolvedLightbarId = bay.lightbarId ?? vehDef?.defaultLightbarId ?? 'led_array';
    const vehicleClass: 0 | 1 =
      bay.vehicleClass ?? vehDef?.vehicleClass ?? (bay.isHeavyUnit ? 1 : 0);

    const rig = createPoliceCruiser(
      idx + 1,
      bay.vehicleKind,
      bay.liveryId,
      config.vehicles,
      assets,
      textures,
      isSoftwareGl,
      baseColorHex,
      onAssetIssue,
    );
    rig.root.position.copy(parkPos);
    rig.root.rotation.y = bay.parkYaw;
    rig.clickableMesh.userData.unitId = bay.id;
    rig.cabinCrewGroup.visible = false; // Real seated OfficerActors replace static crew placeholders
    hierarchy.addEntity(rig.root);
    clickables.push(rig.clickableMesh);

    const maxHp =
      vehDef?.maxHp ?? (bay.vehicleKind === 'apc' ? 185 : bay.isHeavyUnit ? 160 : 100);
    const maxArmor =
      vehDef?.maxArmor ?? (bay.vehicleKind === 'apc' ? 150 : bay.isHeavyUnit ? 120 : 45);
    const magSize = config.weapons[bay.weaponKind].magSize;

    const seats = buildSeatStatesFromRig(rig.seats, rig.hinges);
    const chassis = config.vehicles.chassis[bay.vehicleKind] ?? config.vehicles.chassis['sedan'];
    const mass =
      vehDef?.chassis.mass ??
      (bay.isHeavyUnit && bay.vehicleKind === 'van'
        ? chassis.mass
        : bay.isHeavyUnit
        ? Math.max(chassis.mass, 1.85)
        : chassis.mass);

    const unit: PoliceUnit = {
      id: bay.id,
      callsign: bay.callsign,
      bayIndex: idx,
      vehicleKind: bay.vehicleKind,
      liveryId: bay.liveryId,
      lightbarId: resolvedLightbarId,
      baseColorHex,
      isHeavyUnit: bay.isHeavyUnit,
      vehicleClass,
      weaponKind: bay.weaponKind,
      wheelRadius: chassis.wheelRadius,
      halfW: chassis.halfW,
      halfL: chassis.halfL,
      mass,
      rig,
      pos: parkPos.clone(),
      yaw: bay.parkYaw,
      speed: 0,
      dyn: createVehicleDynState(),
      lateralOffset: 0,
      status: UnitStatus.AtStation,
      activeGoal: 'STATION_STANDBY',
      goalReason: 'Parked empty at precinct bay (crew on standby inside)',
      goalHoldTimer: 0,
      mounted: false,
      freeRoam: false,
      dismountTimer: 0,
      mountTimer: 0,
      immobilized: false,
      immobilizeTilt: 0,
      lightsActive: false,
      sirensActive: false,
      lightbarStage: 'off',
      lightbarUserOverride: false,
      takedownsOn: false,
      alleyOn: false,
      advisorOn: false,
      retreatingToStation: false,
      waypoints: [],
      waypointIndex: 0,
      routeNodeIds: [],
      laneIndex: idx % 2,
      laneLateralPos: undefined,
      laneChangeCooldown: 0,
      repathTimer: 0,
      avoidanceSteer: 0,
      damageSmokeTimer: 0,
      smokeAccum: 0,
      lightPhaseOffset: idx * 0.43 + rng() * 0.31,
      lightRateMult: 0.94 + idx * 0.045 + (rng() - 0.5) * 0.03,
      targetCrimeId: null,
      assignedCaseNumber: null,
      assignedRole: null,
      pursuitRole: 'direct',
      officerRefs: [],
      seats,
      hinges: rig.hinges,
      holdTimer: 0,
      stuckTimer: 0,
      impatience: 0,
      reverseTimer: 0,
      reverseSteerDir: 1,
      stallCount: 0,
      towRequested: false,
      beingTowed: false,
      patrolTimer: 0,
      patrolPauseTimer: 0,
      patrolTargetNodeId: null,
      sceneSecureTimer: 0,
      stalledGoalTimer: 0,
      bayApproachTimer: 0,
      bayBlockedTimer: 0,
      investigateScenePos: null,
      investigateTimer: 0,
      investigateWaypoints: [],
      investigateIdx: 0,
      searchWaypoints: [],
      searchIdx: 0,
      searchTimer: 0,
      searchCooldown: 0,
      pursuitCanvassNodeId: null,
    };

    const officerClass: 0 | 1 = bay.isHeavyUnit || vehicleClass === 1 ? 1 : 0;
    const crewCount = Math.min(Math.max(2, seats.length >= 2 ? 2 : seats.length), 2);
    for (let sIdx = 0; sIdx < crewCount; sIdx++) {
      const oRig = createHumanoid(
        officerClass === 1 ? 'heavy_officer' : 'officer',
        assets,
        textures,
        undefined,
        onAssetIssue,
      );
      const oid = `officer-${officerIdSeq++}`;
      oRig.root.userData.unitId = bay.id;
      oRig.root.userData.officerId = oid;
      const doorSpawn = new THREE.Vector3(
        doorSpec.x + 0.35,
        doorSpec.y,
        doorSpec.z + (sIdx % 2 === 0 ? -0.45 : 0.45),
      );
      oRig.root.position.copy(doorSpawn);
      oRig.root.visible = false; // Officers start inside the precinct until dispatched
      hierarchy.addEntity(oRig.root);

      const officer: OfficerActor = {
        id: oid,
        unitId: bay.id,
        occupiedUnitId: null,
        occupiedSeatIndex: null,
        boardingState: 'dismounted',
        targetUnitId: bay.id,
        targetSeatIndex: sIdx,
        assignedCrimeId: null,
        rig: oRig,
        anim: createHumanoidAnimState(),
        footNav: createFootNavState(doorSpawn),
        traits: createActorTraits(rng, officerClass === 1),
        sideQuest: createOfficerSideQuestState(doorSpawn),
        activeGoal: 'IN_PRECINCT',
        goalHoldTimer: 0,
        pos: doorSpawn,
        yaw: bay.parkYaw,
        velX: 0,
        velZ: 0,
        hp: maxHp,
        maxHp,
        armor: maxArmor,
        maxArmor,
        weaponKind: bay.weaponKind,
        isHeavy: bay.isHeavyUnit,
        officerClass,
        morale: 100,
        cowardiceState: 'steady',
        ragdoll: createRagdollState(),
        fireCooldown: 0.25 + rng() * 0.2,
        muzzleTimer: 0,
        walkPhase: 0,
        ammo: magSize,
        reloadTimer: 0,
        recoilKick: 0,
        strafeSign: sIdx === 0 ? 1 : -1,
        strafeTimer: 1.5 + rng() * 1.5,
        roamTarget: null,
        roamTimer: 0,
        roamPauseTimer: 0,
        mountPhase: 'walk',
        boardTimer: 0,
        locationState: 'in_precinct',
      };
      unit.officerRefs.push(officer.id);
      officers.push(officer);
    }

    units.push(unit);
  });

  return { units, officers };
}

export function resolveStationReturnSpot(
  unit: PoliceUnit,
  units: PoliceUnit[],
  bays: EngineConfigAsset['vehicles']['stationBays'],
  doorSpec: { x: number; y: number; z: number },
  roadGraph: TownRoadGraph,
  config: EngineConfigAsset,
  staticBvh?: StaticObstacleBVH,
  map?: CustomMapAsset,
): { parkPos: [number, number, number]; parkYaw: number; isPrimaryBay: boolean } {
  const surface = map ?? config.world;
  const assignedBay = unit.bayIndex !== null ? bays[unit.bayIndex] : undefined;
  if (assignedBay) {
    return {
      parkPos: assignedBay.parkPos,
      parkYaw: assignedBay.parkYaw,
      isPrimaryBay: true,
    };
  }

  const apron = roadGraph.stationZones[0];
  const baseBay = bays[0];
  const yaw = baseBay?.parkYaw ?? Math.PI * 0.5;
  const overflowUnits = units.filter((u) => u.bayIndex === null);
  const rank = Math.max(0, overflowUnits.indexOf(unit));

  const apronMinX = apron ? apron.cx - apron.width * 0.44 : config.world.apronBounds.minX + 6;
  const apronMaxX = apron ? apron.cx + apron.width * 0.36 : config.world.apronBounds.maxX - 10;
  const apronMinZ = apron ? apron.cz - apron.height * 0.42 : config.world.apronBounds.minZ + 6;
  const apronMaxZ = apron ? apron.cz + apron.height * 0.42 : config.world.apronBounds.maxZ - 6;

  const cols = Math.max(2, Math.floor(Math.max(12, apronMaxX - apronMinX) / 6.2));
  const maxRows = Math.max(2, Math.floor(Math.max(12, apronMaxZ - apronMinZ) / 6.8));
  const validSlots: Array<[number, number]> = [];
  for (let r = 0; r < maxRows; r++) {
    for (let c = 0; c < cols; c++) {
      const sx = THREE.MathUtils.clamp(apronMinX + c * 6.2, apronMinX, apronMaxX);
      const sz = THREE.MathUtils.clamp(apronMaxZ - r * 6.8, apronMinZ, apronMaxZ);
      if (Math.hypot(sx - doorSpec.x, sz - doorSpec.z) < 5.2) continue;
      if (bays.some((b) => Math.hypot(sx - b.parkPos[0], sz - b.parkPos[2]) < 4.0)) continue;
      validSlots.push([sx, sz]);
    }
  }

  let slotX: number;
  let slotZ: number;
  if (rank < validSlots.length) {
    slotX = validSlots[rank][0];
    slotZ = validSlots[rank][1];
  } else {
    const extraIdx = rank - validSlots.length;
    const extraCol = extraIdx % cols;
    const extraRow = Math.floor(extraIdx / cols);
    slotX = THREE.MathUtils.clamp(apronMinX + extraCol * 6.2, apronMinX, apronMaxX);
    slotZ = apronMinZ - 6.6 - extraRow * 6.6;
  }

  const candidate = new THREE.Vector3(slotX, surface.surfaceHeights.apron, slotZ);
  staticBvh?.resolveCircle(candidate, Math.max(unit.halfW, unit.halfL) + 0.3);
  candidate.y = surface.surfaceHeights.apron;

  return {
    parkPos: [candidate.x, candidate.y, candidate.z],
    parkYaw: yaw,
    isPrimaryBay: false,
  };
}

export function routeUnitToStation(
  unit: PoliceUnit,
  retreatMode: boolean,
  roadGraph: TownRoadGraph,
  config: EngineConfigAsset,
  staticBvh?: StaticObstacleBVH,
  map?: CustomMapAsset,
  allUnits?: PoliceUnit[],
): void {
  const surface = map ?? config.world;
  const laneOffset = roadGraph.laneOffset;
  const bays = map?.stationBays?.length ? map.stationBays : config.vehicles.stationBays;
  const primaryApron = roadGraph.stationZones[0];
  const apronThresholdX = primaryApron
    ? primaryApron.cx + primaryApron.width * 0.5 + 1
    : config.world.apronBounds.maxX + 1;
  const doorSpec = map
    ? getPrecinctDoorPos(map, config)
    : { x: apronThresholdX - 18, y: surface.surfaceHeights.apron, z: -38 };
  const returnSpot = resolveStationReturnSpot(
    unit,
    allUnits ?? [unit],
    bays,
    doorSpec,
    roadGraph,
    config,
    staticBvh,
    map,
  );
  const { primary, secondary } = roadGraph.findStationExitNodeIds();
  const primaryNode = roadGraph.getNodeById(primary);
  const secondaryNode = roadGraph.getNodeById(secondary);
  const exitRoadX = primaryNode?.x ?? config.world.roadCoords[1] ?? -75;
  const [apronExitX] = roadGraph.stationExitPoint;
  const apronSurfaceY = surface.surfaceHeights.apron;
  const roadSurfaceY = roadGraph.roadSurfaceY;

  unit.targetCrimeId = null;
  unit.assignedCaseNumber = null;
  unit.assignedRole = null;
  unit.pursuitRole = 'direct';
  unit.manualHoldMounted = false;
  unit.patrolTimer = 0;
  unit.patrolTargetNodeId = null;
  unit.lightsActive = retreatMode;
  unit.sirensActive = retreatMode;
  unit.retreatingToStation = retreatMode;
  unit.status = retreatMode ? UnitStatus.Retreating : UnitStatus.Returning;
  unit.activeGoal = retreatMode ? 'RETREAT_TO_STATION' : 'RETURN_TO_STATION';
  unit.goalReason = retreatMode ? 'Tactical retreat to precinct' : 'Returning to precinct bay';
  unit.avoidanceSteer *= 0.4;
  unit.stuckTimer = 0;
  unit.reverseTimer = 0;
  unit.stallCount = 0;
  unit.reverseElapsed = 0;
  unit.reverseProgressTimer = 0;
  unit.postReverseTimer = 0;

  const approachDist = 4.2;
  const approachSpot = new THREE.Vector3(
    returnSpot.parkPos[0] + Math.sin(returnSpot.parkYaw) * approachDist,
    apronSurfaceY,
    returnSpot.parkPos[2] + Math.cos(returnSpot.parkYaw) * approachDist,
  );
  const parkSpot = new THREE.Vector3(...returnSpot.parkPos);

  if (unit.pos.x <= apronThresholdX + 1.0) {
    // Already inside the precinct apron: pull directly to bay without looping back onto street roads
    const wps: THREE.Vector3[] = [];
    if (unit.pos.distanceToSquared(approachSpot) > 5.5) {
      wps.push(approachSpot);
    }
    wps.push(parkSpot);
    unit.waypoints = wps;
    unit.waypointIndex = 0;
    unit.routeNodeIds = [];
    return;
  }

  const laneIdx = unit.laneIndex ?? ((unit.bayIndex ?? 0) % 2);
  const apronEntrySpot = new THREE.Vector3(
    exitRoadX - laneOffset,
    roadSurfaceY,
    returnSpot.parkPos[2],
  );
  const apronEntryEdge = roadGraph.findNearestRoadEntryPoint(
    apronEntrySpot.x,
    apronEntrySpot.z,
    staticBvh,
    roadSurfaceY,
  );
  const segRoute = roadGraph.planSegmentTargetRoute({
    startX: unit.pos.x,
    startZ: unit.pos.z,
    startYaw: unit.yaw,
    nodeAId: apronEntryEdge.segmentNodeA,
    nodeBId: apronEntryEdge.segmentNodeB,
    finalSpot: apronEntrySpot,
    aggressive: retreatMode,
    laneIndex: laneIdx,
    staticBvh,
    hintY: unit.pos.y,
  });

  unit.routeNodeIds = segRoute.routeNodeIds;
  const wps: THREE.Vector3[] = [];
  if (unit.pos.distanceToSquared(segRoute.entry.point) > 7.5 * 7.5) {
    wps.push(segRoute.entry.point);
  }
  wps.push(...segRoute.waypoints);
  wps.push(new THREE.Vector3(apronExitX, apronSurfaceY, returnSpot.parkPos[2]));
  wps.push(approachSpot);
  wps.push(parkSpot);
  pruneLeadingWaypoints(unit.pos, unit.yaw, wps, staticBvh);
  pruneBacktrackSpikes(wps, staticBvh);
  unit.waypoints = wps;
  unit.waypointIndex = 0;
}

export function dispatchNearestUnit(
  crime: ActiveCrime,
  units: PoliceUnit[],
  officersById: Map<string, OfficerActor>,
  roadGraph: TownRoadGraph,
  config: EngineConfigAsset,
  drivingMode: DrivingMode,
  audio: JsonAudioSynth | null,
  isBackup = false,
  allowHeavy = false,
  specificUnitId?: string,
  staticBvh?: StaticObstacleBVH,
  map?: CustomMapAsset,
): boolean {
  const surface = map ?? config.world;
  const laneOffset = roadGraph.laneOffset;
  const { primary, secondary } = roadGraph.findStationExitNodeIds();
  const primaryNode = roadGraph.getNodeById(primary);
  const secondaryNode = roadGraph.getNodeById(secondary);
  const exitRoadX = primaryNode?.x ?? config.world.roadCoords[1] ?? -75;
  const [apronExitX] = roadGraph.stationExitPoint;
  const primaryApron = roadGraph.stationZones[0];
  const apronThresholdX = primaryApron
    ? primaryApron.cx + primaryApron.width * 0.5 + 1
    : config.world.apronBounds.maxX + 1;
  const apronSurfaceY = surface.surfaceHeights.apron;
  const roadSurfaceY = roadGraph.roadSurfaceY;

  const reqClass: 0 | 1 = allowHeavy ? 1 : 0;
  const isAvailableForDispatch = (u: PoliceUnit): boolean =>
    u.vehicleClass === reqClass &&
    !u.immobilized &&
    (u.status === UnitStatus.AtStation ||
      (u.status === UnitStatus.Returning && (u.bayApproachTimer ?? 0) <= 0)) &&
    u.id !== crime.assignedUnitId &&
    u.targetCrimeId !== crime.id;

  const mountedAvailable = units.filter(isAvailableForDispatch);
  const footRoamAvailable = units.filter(
    (u) =>
      u.vehicleClass === reqClass &&
      u.freeRoam &&
      u.status === UnitStatus.Engaging &&
      !u.targetCrimeId &&
      u.id !== crime.assignedUnitId,
  );
  const available = mountedAvailable.length > 0 ? mountedAvailable : footRoamAvailable;
  if (available.length === 0) return false;

  const doorSpec = map ? getPrecinctDoorPos(map, config) : { x: apronThresholdX - 18, y: apronSurfaceY, z: -38 };
  const unitDispatchCostSq = (u: PoliceUnit): number => {
    const crew = resolveUnitOfficers(u, officersById);
    const hasInPrecinctCrew = !u.mounted && crew.some((o) => o.hp > 0 && o.locationState === 'in_precinct');
    if (hasInPrecinctCrew) {
      const dDoor = Math.hypot(u.pos.x - doorSpec.x, u.pos.z - doorSpec.z);
      const dCrime = Math.hypot(u.pos.x - crime.pos.x, u.pos.z - crime.pos.z);
      const total = dDoor * 3.5 + dCrime;
      return total * total;
    }
    return u.pos.distanceToSquared(crime.pos);
  };

  let best = specificUnitId
    ? available.find((u) => u.id === specificUnitId) ?? available[0]
    : available[0];
  let bestDist = unitDispatchCostSq(best);
  if (!specificUnitId || best.id !== specificUnitId) {
    for (const u of available) {
      const d = unitDispatchCostSq(u);
      if (d < bestDist) {
        bestDist = d;
        best = u;
      }
    }
  }

  // If dispatched station unit has crew inside precinct, pick closest unoccupied class-compatible vehicle to precinctDoors
  const bestCrew = resolveUnitOfficers(best, officersById);
  if (
    !specificUnitId &&
    best.status === UnitStatus.AtStation &&
    !best.mounted &&
    bestCrew.some((o) => o.hp > 0 && o.locationState === 'in_precinct')
  ) {
    let closestStationVeh = best;
    let minDoorSq =
      (best.pos.x - doorSpec.x) ** 2 + (best.pos.z - doorSpec.z) ** 2;
    for (const candidate of units) {
      if (candidate.id === best.id) continue;
      if (
        candidate.status !== UnitStatus.AtStation ||
        candidate.mounted ||
        candidate.immobilized ||
        candidate.targetCrimeId ||
        candidate.vehicleClass !== best.vehicleClass ||
        !candidate.seats.every((s) => isSeatEmpty(s))
      ) {
        continue;
      }
      const otherCrew = resolveUnitOfficers(candidate, officersById);
      if (
        !bestCrew.every((o) => canOfficerOperateVehicle(o, candidate)) ||
        !otherCrew.every((o) => canOfficerOperateVehicle(o, best))
      ) {
        continue;
      }
      const candDoorSq =
        (candidate.pos.x - doorSpec.x) ** 2 + (candidate.pos.z - doorSpec.z) ** 2;
      if (candDoorSq < minDoorSq) {
        minDoorSq = candDoorSq;
        closestStationVeh = candidate;
      }
    }
    if (closestStationVeh !== best) {
      const otherCrew = resolveUnitOfficers(closestStationVeh, officersById);
      best.officerRefs = otherCrew.map((o) => o.id);
      closestStationVeh.officerRefs = bestCrew.map((o) => o.id);
      for (const o of bestCrew) {
        o.unitId = closestStationVeh.id;
        o.targetUnitId = closestStationVeh.id;
        o.rig.root.userData.unitId = closestStationVeh.id;
      }
      for (const o of otherCrew) {
        o.unitId = best.id;
        o.targetUnitId = best.id;
        o.rig.root.userData.unitId = best.id;
      }
      best = closestStationVeh;
    }
  }

  const alreadyAssignedCount = units.filter(
    (u) => u.targetCrimeId === crime.id && u.status !== UnitStatus.Retreating,
  ).length;

  best.targetCrimeId = crime.id;
  best.assignedCaseNumber = crime.caseNumber;
  best.assignedRole = allowHeavy ? 'tactical' : isBackup ? 'backup' : 'primary';
  best.pursuitRole = 'direct';
  best.patrolTimer = 0;
  best.patrolTargetNodeId = null;
  if (!isBackup || !crime.assignedUnitId) {
    crime.assignedUnitId = best.id;
  }
  if (!crime.assignedUnitIds.includes(best.id)) {
    crime.assignedUnitIds.push(best.id);
  }

  const crewAfterAssign = resolveUnitOfficers(best, officersById);
  const anyLivingInPrecinct = crewAfterAssign.some(
    (o) => o.hp > 0 && (o.locationState === 'in_precinct' || o.locationState === 'entering_precinct'),
  );
  if (anyLivingInPrecinct && !best.mounted) {
    // Exit precinct doors and sprint to closest assigned vehicle
    crewAfterAssign.forEach((o, sIdx) => {
      if (o.hp <= 0) return;
      if (o.locationState === 'in_precinct' || o.locationState === 'entering_precinct') {
        const wasHidden = o.locationState === 'in_precinct';
        o.locationState = 'exiting_precinct';
        o.boardingState = 'dismounted';
        o.mountPhase = 'walk';
        o.boardTimer = 0;
        if (wasHidden) {
          o.pos.set(
            doorSpec.x + 0.4 + sIdx * 0.45,
            apronSurfaceY,
            doorSpec.z + (sIdx % 2 === 0 ? -0.45 : 0.45),
          );
        }
        o.yaw = Math.atan2(best.pos.x - o.pos.x, best.pos.z - o.pos.z);
        o.rig.root.position.copy(o.pos);
        o.rig.root.visible = true;
        resetOfficerPose(o, o.yaw);
      }
    });
    best.freeRoam = false;
    best.status = UnitStatus.Mounting;
    best.activeGoal = 'MOUNT_CREW';
    best.goalReason = `Crew exiting precinct to ${best.callsign} (Case #${crime.caseNumber})`;
    best.mountTimer = 0;
    best.lightsActive = false;
    best.sirensActive = false;
    playBoundAudioEvent(audio, config, 'dispatch_chirp');
    simEventLog.info(
      'dispatch',
      `${best.callsign} crew scrambling from precinct to Case #${crime.caseNumber}`,
      `${crime.type} • ${crime.district} • Urgency ${crime.urgency}`,
    );
    return true;
  }

  if (!best.mounted) {
    if (!crime.inVehiclePursuit && best.pos.distanceToSquared(crime.pos) < 42 * 42) {
      best.freeRoam = false;
      best.status = UnitStatus.Engaging;
      best.activeGoal = 'ENGAGE_ON_FOOT';
      best.goalReason = `Engaging Case #${crime.caseNumber} on foot`;
      playBoundAudioEvent(audio, config, 'dispatch_chirp');
      return true;
    }
    if (best.immobilized) return false;
    best.freeRoam = false;
    best.status = UnitStatus.Mounting;
    best.activeGoal = 'MOUNT_CREW';
    best.goalReason = `Crew mounting ${best.callsign} for Case #${crime.caseNumber}`;
    best.mountTimer = 0;
    best.lightsActive = true;
    playBoundAudioEvent(audio, config, 'dispatch_chirp');
    return true;
  }

  const urgencyNorm = THREE.MathUtils.clamp(crime.urgency / 100, 0, 1);
  const isAggro =
    drivingMode === DrivingMode.Aggressive || urgencyNorm >= 0.65 || best.isHeavyUnit;

  best.lightsActive = true;
  best.manualHoldMounted = false;
  best.sirensActive = urgencyNorm >= 0.42 || drivingMode === DrivingMode.Aggressive;
  best.status = crime.inVehiclePursuit ? UnitStatus.Pursuing : UnitStatus.Responding;
  best.activeGoal = crime.inVehiclePursuit ? 'PURSUE_VEHICLE' : 'RESPOND_TO_CALL';
  best.goalReason = crime.inVehiclePursuit
    ? `Pursuing suspect vehicle (Case #${crime.caseNumber})`
    : `Responding Code ${best.sirensActive ? '3' : '2'} to Case #${crime.caseNumber}`;
  best.repathTimer = 0.65;
  best.avoidanceSteer *= 0.4;
  best.stuckTimer = 0;
  best.reverseTimer = 0;
  best.stallCount = 0;

  const bays = map?.stationBays?.length ? map.stationBays : config.vehicles.stationBays;
  const bay = best.bayIndex !== null ? bays[best.bayIndex] : undefined;
  const wps: THREE.Vector3[] = [];
  const laneIdx = best.laneIndex ?? ((best.bayIndex ?? 0) % 2);
  let routeNodeIds: number[] = [];
  const knownSpot = crime.hasLineOfSight
    ? crime.inVehiclePursuit
      ? crime.vehiclePos
      : crime.roadPullOverPos
    : crime.everSpotted
    ? crime.predictedPos
    : crime.reportedPos;
  const targetNodeId =
    crime.inVehiclePursuit && crime.hasLineOfSight
      ? crime.vehicleNextNodeId
      : crime.inVehiclePursuit
      ? roadGraph.findNearestNode(knownSpot.x, knownSpot.z, knownSpot.y).id
      : crime.nearestNodeId;

  let shiftDist = 0;
  if ((isBackup || allowHeavy || alreadyAssignedCount > 0) && !crime.inVehiclePursuit) {
    const side = alreadyAssignedCount % 2 === 1 ? 1 : -1;
    const rank = Math.min(3, Math.ceil(Math.max(1, alreadyAssignedCount) * 0.5));
    shiftDist = (allowHeavy ? -7.2 * rank : 6.8 * rank) * side;
  }
  const safePull = resolveSafeDriveTarget(
    knownSpot,
    crime,
    roadGraph,
    staticBvh,
    best.halfW,
    best.halfL,
    shiftDist,
    crime.roadPullOverYaw,
  );
  const pullSpot = safePull.spot;

  if (best.pos.x < apronThresholdX) {
    const exitZPref = bay ? bay.parkPos[2] : roadGraph.stationExitPoint[1];
    const exitZ = resolveClearApronExitZ(
      best.pos,
      apronExitX,
      exitZPref,
      doorSpec.z,
      staticBvh,
      best.halfW,
    );
    const roadStartPos = new THREE.Vector3(exitRoadX, roadSurfaceY, exitZ);
    const segA =
      crime.inVehiclePursuit && crime.hasLineOfSight && crime.vehicleNodeId !== crime.vehicleNextNodeId
        ? crime.vehicleNodeId
        : safePull.segA;
    const segB =
      crime.inVehiclePursuit && crime.hasLineOfSight && crime.vehicleNodeId !== crime.vehicleNextNodeId
        ? crime.vehicleNextNodeId
        : safePull.segB;
    const segRoute = buildSegmentTargetRoute(
      roadGraph,
      roadStartPos,
      Math.PI * 0.5,
      segA,
      segB,
      pullSpot,
      isAggro,
      laneIdx,
      staticBvh,
    );
    const roadWps = segRoute.waypoints;
    routeNodeIds = segRoute.routeNodeIds;

    const firstRoadWp = roadWps[0];
    const headingSouth = firstRoadWp ? firstRoadWp.z >= exitZ : crime.pos.z >= exitZ;
    const laneExitX = exitRoadX + (headingSouth ? -laneOffset : laneOffset);
    wps.push(new THREE.Vector3(apronExitX, apronSurfaceY, exitZ));
    const laneExitWp = new THREE.Vector3(laneExitX, roadSurfaceY, exitZ);
    wps.push(laneExitWp);

    for (const wp of roadWps) {
      if (wp.distanceToSquared(laneExitWp) < 3.5 * 3.5) continue;
      if (Math.abs(wp.x - exitRoadX) < 6) {
        if (headingSouth && wp.z < exitZ - 2) continue;
        if (!headingSouth && wp.z > exitZ + 2) continue;
      }
      wps.push(wp);
    }
    pruneBacktrackSpikes(wps, staticBvh);
  } else if (
    staticBvh &&
    bestDist < 20 * 20 &&
    best.pos.x > apronThresholdX &&
    staticBvh.sweepCorridor(
      best.pos.x,
      best.pos.z,
      pullSpot.x - best.pos.x,
      pullSpot.z - best.pos.z,
      Math.max(0.1, Math.hypot(pullSpot.x - best.pos.x, pullSpot.z - best.pos.z)),
      best.halfW + 0.65,
      0.35,
    ).clear
  ) {
    // Immediate close-range unobstructed final approach
    wps.push(pullSpot.clone());
  } else {
    const segA =
      crime.inVehiclePursuit && crime.hasLineOfSight && crime.vehicleNodeId !== crime.vehicleNextNodeId
        ? crime.vehicleNodeId
        : safePull.segA;
    const segB =
      crime.inVehiclePursuit && crime.hasLineOfSight && crime.vehicleNodeId !== crime.vehicleNextNodeId
        ? crime.vehicleNextNodeId
        : safePull.segB;
    const segRoute = roadGraph.planSegmentTargetRoute({
      startX: best.pos.x,
      startZ: best.pos.z,
      startYaw: best.yaw,
      nodeAId: segA,
      nodeBId: segB,
      finalSpot: pullSpot,
      aggressive: isAggro,
      laneIndex: laneIdx,
      staticBvh,
      hintY: best.pos.y,
    });
    if (best.pos.distanceToSquared(segRoute.entry.point) > 7.5 * 7.5) {
      wps.push(segRoute.entry.point);
    }
    wps.push(...segRoute.waypoints);
    routeNodeIds = segRoute.routeNodeIds;
    pruneLeadingWaypoints(best.pos, best.yaw, wps, staticBvh);
    pruneBacktrackSpikes(wps, staticBvh);
  }

  best.waypoints = wps;
  best.waypointIndex = 0;
  best.routeNodeIds = routeNodeIds;

  playBoundAudioEvent(audio, config, 'dispatch_chirp');
  simEventLog.info(
    'dispatch',
    `${best.callsign} (${best.assignedRole ?? 'primary'}) dispatched to Case #${crime.caseNumber}`,
    `${crime.type} • ${crime.district} • Urgency ${crime.urgency}`,
  );
  return true;
}

export function dismountUnit(
  unit: PoliceUnit,
  officersById: Map<string, OfficerActor>,
  cowardiceLevel: number,
  staticBvh: StaticObstacleBVH,
  config: EngineConfigAsset,
  rng: () => number,
  freeRoam = false,
  map?: CustomMapAsset,
  hierarchy?: SceneWorldHierarchy,
): void {
  const crew = resolveUnitOfficers(unit, officersById);
  const anyCrewNotDismounted = crew.some(
    (o) => o.hp > 0 && o.boardingState !== 'dismounted' && o.locationState !== 'in_precinct',
  );
  if (!unit.mounted && !anyCrewNotDismounted) return;
  const surface = map ?? config.world;
  unit.mounted = false;
  unit.manualHoldMounted = false;
  unit.freeRoam = freeRoam;
  unit.dismountTimer = 0;
  unit.mountTimer = 0;
  unit.dismountCooldown = 2.2;
  unit.holdTimer = 0;
  unit.speed = 0;
  unit.dyn.vx = 0;
  unit.dyn.vz = 0;
  unit.dyn.omega = 0;
  if (freeRoam && !unit.targetCrimeId) {
    unit.lightsActive = false;
    unit.sirensActive = false;
  } else {
    unit.lightsActive = true;
    unit.sirensActive = rng() < config.simulation.sirenKeepOnAtSceneChance;
  }

  const rightX = Math.cos(unit.yaw);
  const rightZ = -Math.sin(unit.yaw);
  const fwdX = Math.sin(unit.yaw);
  const fwdZ = Math.cos(unit.yaw);

  crew.forEach((off, idx) => {
    // Do not revive or eject already dead officers into combat stride
    if (off.hp <= 0) return;

    const seat = off.occupiedSeatIndex !== null ? unit.seats[off.occupiedSeatIndex] : unit.seats[idx];
    if (seat) {
      if (seat.occupantOfficerId === off.id) seat.occupantOfficerId = null;
      seat.doorOpenTimer = 1.1;
      seatOffsetToWorld(unit, seat.exitOffset, off.pos);
    } else {
      const sideSign = idx % 2 === 0 ? 1 : -1;
      off.pos.set(
        unit.pos.x + rightX * (0.95 * sideSign) + fwdX * 0.25,
        0,
        unit.pos.z + rightZ * (0.95 * sideSign) + fwdZ * 0.25,
      );
    }
    staticBvh.resolveCircle(off.pos, 0.45);
    off.pos.y = getSurfaceHeight(off.pos.x, off.pos.z, surface);

    if (hierarchy) {
      hierarchy.addEntity(off.rig.root);
    } else if (off.rig.root.parent === unit.rig.root) {
      unit.rig.root.parent?.add(off.rig.root);
    }

    off.occupiedUnitId = null;
    off.occupiedSeatIndex = null;
    off.boardingState = 'dismounted';
    off.locationState = 'field';
    off.yaw = idx % 2 === 0 ? unit.yaw + Math.PI * 0.45 : unit.yaw - Math.PI * 0.45;
    if (off.armor <= 0) off.armor = off.maxArmor;
    off.ammo = config.weapons[off.weaponKind].magSize;
    off.reloadTimer = 0;
    off.ragdoll.active = false;
    off.roamTarget = null;
    off.roamTimer = 0;
    off.roamPauseTimer = 0;
    off.mountPhase = 'walk';
    off.boardTimer = 0;
    off.walkBoardTimer = 0;

    const fearScale = off.isHeavy ? 0.18 : 1.0;
    off.morale = freeRoam
      ? Math.max(off.morale, 85)
      : Math.max(55, Math.min(off.morale, 100 - cowardiceLevel * 30 * fearScale - rng() * 10 * fearScale));
    stepOfficerMoraleAndCowardice(off, 0, 0);
    resetOfficerPose(off, off.yaw);
    off.rig.root.position.copy(off.pos);
    off.rig.root.visible = true;
    off.fireCooldown = 0.2 + idx * 0.14;
  });

  unit.status = UnitStatus.Dismounting;
  unit.activeGoal = freeRoam ? 'MANUAL_FOOT_PATROL' : 'ENGAGE_ON_FOOT';
  unit.goalReason = freeRoam ? 'Dismounting for foot patrol' : 'Dismounting at scene';
}

export interface PoliceUnitUpdateContext {
  units: PoliceUnit[];
  officersById: Map<string, OfficerActor>;
  crimes: ActiveCrime[];
  assailants: AssailantActor[];
  assailantsById: Map<string, AssailantActor>;
  pedestrians: PedestrianActor[];
  persistentWrecks?: PersistentWreck[];
  persistentCorpses?: PersistentCorpse[];
  allVehicles: AvoidanceVehicleProxy[];
  nailMats?: NailMatActor[];
  roadGraph: TownRoadGraph;
  staticBvh: StaticObstacleBVH;
  footNav?: FootNavGrid | null;
  config: EngineConfigAsset;
  map?: CustomMapAsset;
  lightbars?: Record<string, LightbarAssetDef>;
  combat: CombatSystem;
  vfx: SimVfxManager;
  audio: JsonAudioSynth | null;
  lightbarMode: LightbarMode;
  drivingMode: DrivingMode;
  weather: WeatherCondition;
  cowardiceLevel: number;
  simTime: number;
  rng: () => number;
  onPrisonerBooked?: (suspect: AssailantActor, unit: PoliceUnit) => void;
}

export function buildAllVehicleProxies(
  units: PoliceUnit[],
  civilianCars: CivilianVehicle[],
  crimes: ActiveCrime[],
  assailantsById: Map<string, AssailantActor>,
): AvoidanceVehicleProxy[] {
  const proxies: AvoidanceVehicleProxy[] = [];
  for (const u of units) {
    // Include parked/station vehicles so crookedly parked cars create real avoidance obstacles
    proxies.push({
      id: u.id,
      x: u.pos.x,
      z: u.pos.z,
      yaw: u.yaw,
      speed: u.status === UnitStatus.AtStation ? 0 : Math.max(0, u.speed),
      halfW: u.halfW,
      halfL: u.halfL,
    });
  }
  for (const c of civilianCars) {
    proxies.push({
      id: c.id,
      x: c.pos.x,
      z: c.pos.z,
      yaw: c.yaw,
      speed: Math.max(0, c.speed),
      halfW: 0.92,
      halfL: 2.24,
    });
  }
  for (const cr of crimes) {
    const primarySuspect = resolveCrimePrimaryAssailant(cr, assailantsById);
    if (cr.inVehiclePursuit && primarySuspect?.alive && cr.vehicleRig) {
      proxies.push({
        id: `getaway-${cr.id}`,
        x: cr.vehiclePos.x,
        z: cr.vehiclePos.z,
        yaw: cr.vehicleYaw,
        speed: Math.max(0, cr.vehicleSpeed),
        halfW: 0.92,
        halfL: 2.24,
      });
    }
  }
  return proxies;
}

interface PoliceGoalEvalContext {
  unit: PoliceUnit;
  crew: OfficerActor[];
  livingCrew: OfficerActor[];
  crime: ActiveCrime | undefined;
  primarySuspect: AssailantActor | undefined;
  suspectAlive: boolean;
  anyActiveThreat: boolean;
  anyFleeing: boolean;
  allDead: boolean;
  anyUnseatedLiving: boolean;
  anyExitingPrecinct: boolean;
  anyEnteringPrecinct: boolean;
  anyInPrecinctLiving: boolean;
  allLivingInPrecinct: boolean;
  arrivedAtBay: boolean;
  onApron: boolean;
  hasSeatedPrisoner: boolean;
  hasCuffedPrisoner: boolean;
  hasDriverOrCandidate: boolean;
  shouldSearchArea: boolean;
  shouldInvestigateScene: boolean;
}

interface PoliceGoalSpec {
  id: string;
  defaultPriority: number;
  predicate: (ctx: PoliceGoalEvalContext, params: Record<string, number>) => boolean;
  resolve: (
    ctx: PoliceGoalEvalContext,
    params: Record<string, number>,
  ) => { goal: PoliceUnitGoalId; reason: string };
}

const POLICE_GOAL_SPECS: PoliceGoalSpec[] = [
  {
    id: 'AWAIT_TOW',
    defaultPriority: 100,
    predicate: (ctx) => ctx.unit.immobilized || ctx.allDead,
    resolve: (ctx) => {
      if (ctx.unit.immobilized && !ctx.unit.mounted && ctx.anyFleeing && !ctx.hasCuffedPrisoner) {
        return {
          goal: 'RETREAT_TO_STATION',
          reason: 'Vehicle disabled — fleeing officers retreating to precinct on foot',
        };
      }
      if (
        ctx.unit.immobilized &&
        !ctx.unit.mounted &&
        ctx.crime &&
        ctx.suspectAlive &&
        !ctx.crime.inVehiclePursuit &&
        ctx.crew.some((o) => o.hp > 0 && o.cowardiceState !== 'fleeing')
      ) {
        return {
          goal: 'ENGAGE_ON_FOOT',
          reason: `Vehicle disabled — engaging Case #${ctx.crime.caseNumber} on foot`,
        };
      }
      return {
        goal: 'IMMOBILIZED_HOLD',
        reason: ctx.allDead
          ? 'Crew incapacitated — unit out of service'
          : 'Vehicle disabled / awaiting recovery',
      };
    },
  },
  {
    id: 'RETREAT_TO_PRECINCT',
    defaultPriority: 90,
    predicate: (ctx) =>
      !ctx.hasCuffedPrisoner &&
      (((ctx.anyFleeing || Boolean(ctx.unit.retreatingToStation)) &&
        ctx.unit.status !== UnitStatus.AtStation) ||
        (ctx.unit.status === UnitStatus.Retreating &&
          ctx.livingCrew.some((o) => o.cowardiceState === 'fleeing' || o.morale < 58))),
    resolve: (ctx) =>
      !ctx.unit.mounted || ctx.anyUnseatedLiving
        ? {
            goal: 'MOUNT_CREW',
            reason: 'Squad retreating — waiting for officers to board',
          }
        : {
            goal: 'RETREAT_TO_STATION',
            reason: 'Squad morale broken — retreating to station',
          },
  },
  {
    id: 'DEPLOY_NAIL_MAT',
    defaultPriority: 85,
    predicate: (ctx) =>
      ctx.unit.pursuitRole === 'nail_mat' &&
      Boolean(ctx.crime && ctx.suspectAlive && ctx.crime.inVehiclePursuit) &&
      ctx.unit.status === UnitStatus.DeployingSpikes,
    resolve: (ctx) => ({
      goal: 'DEPLOY_SPIKES',
      reason: `Staging spike strip ahead of Case #${ctx.crime!.caseNumber}`,
    }),
  },
  {
    id: 'ESCORT_PRISONER',
    defaultPriority: 84,
    predicate: (ctx) => ctx.hasCuffedPrisoner && (!ctx.anyActiveThreat || ctx.onApron),
    resolve: () => ({
      goal: 'ESCORT_PRISONER',
      reason: 'Escorting handcuffed suspect to cruiser / precinct',
    }),
  },
  {
    id: 'TRANSPORT_PRISONER',
    defaultPriority: 82,
    predicate: (ctx) => ctx.hasSeatedPrisoner,
    resolve: (ctx) =>
      !ctx.unit.mounted || ctx.anyUnseatedLiving
        ? {
            goal: 'MOUNT_CREW',
            reason: 'Prisoner secured in rear — mounting cruiser for transport',
          }
        : {
            goal: 'TRANSPORT_PRISONER',
            reason: ctx.arrivedAtBay
              ? 'At precinct — booking prisoner inside'
              : 'Transporting prisoner in rear compartment to precinct',
          },
  },
  {
    id: 'DISMOUNT_COMBAT',
    defaultPriority: 75,
    predicate: (ctx, params) => {
      if (!ctx.crime || !ctx.suspectAlive || ctx.crime.inVehiclePursuit) return false;
      if (ctx.shouldSearchArea) return false;
      const dismountDist = params.dismountDist ?? 22.0;
      const targetRef =
        ctx.crime.hasLineOfSight && ctx.primarySuspect
          ? ctx.primarySuspect.pos
          : ctx.crime.everSpotted
          ? ctx.crime.predictedPos
          : ctx.crime.reportedPos;
      if (
        !ctx.unit.mounted &&
        !ctx.anyExitingPrecinct &&
        ctx.unit.status !== UnitStatus.Mounting &&
        !ctx.anyInPrecinctLiving
      ) {
        if (!ctx.unit.immobilized) {
          const dSq = ctx.unit.pos.distanceToSquared(targetRef);
          if ((!ctx.crime.hasLineOfSight && dSq > 54 * 54) || dSq > 68 * 68) {
            return false;
          }
        }
        return true;
      }
      return (
        ctx.unit.mounted &&
        (ctx.unit.status === UnitStatus.Pursuing || ctx.unit.status === UnitStatus.Responding) &&
        Boolean(ctx.primarySuspect) &&
        ctx.unit.pos.distanceToSquared(targetRef) < dismountDist * dismountDist
      );
    },
    resolve: (ctx) => ({
      goal:
        ctx.primarySuspect &&
        (ctx.primarySuspect.custodyState === 'surrendering' ||
          ctx.primarySuspect.arsenal === 'unarmed' ||
          ((ctx.primarySuspect.arsenal === 'knife' || ctx.primarySuspect.arsenal === 'bat') &&
            ctx.primarySuspect.hp < 52))
          ? 'ARREST_SUSPECT'
          : 'ENGAGE_ON_FOOT',
      reason:
        ctx.primarySuspect?.custodyState === 'surrendering' ||
        ctx.primarySuspect?.arsenal === 'unarmed'
          ? `Moving to arrest suspect (Case #${ctx.crime!.caseNumber})`
          : ctx.unit.status === UnitStatus.Pursuing
          ? `Suspect bailed out — dismounting (Case #${ctx.crime!.caseNumber})`
          : `Engaging suspect on foot (Case #${ctx.crime!.caseNumber})`,
    }),
  },
  {
    id: 'PURSUE_INTERCEPT',
    defaultPriority: 70,
    predicate: (ctx) => Boolean(ctx.crime && ctx.suspectAlive && ctx.crime.inVehiclePursuit),
    resolve: (ctx) =>
      !ctx.unit.mounted || ctx.anyUnseatedLiving
        ? {
            goal: 'MOUNT_CREW',
            reason: ctx.anyExitingPrecinct
              ? `Waiting for crew from precinct (Case #${ctx.crime!.caseNumber})`
              : `Mounting crew for pursuit (Case #${ctx.crime!.caseNumber})`,
          }
        : {
            goal: 'PURSUE_VEHICLE',
            reason: `Intercepting getaway vehicle (Case #${ctx.crime!.caseNumber})`,
          },
  },
  {
    id: 'RESPOND_TO_CALL',
    defaultPriority: 65,
    predicate: (ctx) => Boolean(ctx.crime && ctx.suspectAlive && !ctx.shouldSearchArea),
    resolve: (ctx) =>
      !ctx.unit.mounted || ctx.anyUnseatedLiving
        ? {
            goal: 'MOUNT_CREW',
            reason: ctx.anyExitingPrecinct
              ? `Waiting for crew from precinct (Case #${ctx.crime!.caseNumber})`
              : `Mounting crew to respond (Case #${ctx.crime!.caseNumber})`,
          }
        : {
            goal: 'RESPOND_TO_CALL',
            reason: `Responding to Case #${ctx.crime!.caseNumber}`,
          },
  },
  {
    id: 'SEARCH_AREA',
    defaultPriority: 60,
    predicate: (ctx) => ctx.shouldSearchArea,
    resolve: (ctx) => ({
      goal: 'SEARCH_AREA',
      reason: `Searching last known area on foot (Case #${ctx.crime!.caseNumber})`,
    }),
  },
  {
    id: 'INVESTIGATE_SCENE',
    defaultPriority: 55,
    predicate: (ctx) =>
      ctx.shouldInvestigateScene &&
      !ctx.anyActiveThreat &&
      !ctx.hasCuffedPrisoner &&
      !ctx.hasSeatedPrisoner &&
      ctx.unit.status !== UnitStatus.AtStation &&
      ctx.unit.status !== UnitStatus.Mounting,
    resolve: () => ({
      goal: 'INVESTIGATE_SCENE',
      reason: 'Sweeping & investigating cleared incident scene',
    }),
  },
  {
    id: 'BOARD_CRUISER',
    defaultPriority: 50,
    predicate: (ctx) =>
      ctx.hasDriverOrCandidate &&
      !ctx.unit.immobilized &&
      (!ctx.unit.mounted || ctx.anyUnseatedLiving) &&
      (ctx.unit.status === UnitStatus.Mounting ||
        ((ctx.unit.dismountCooldown ?? 0) <= 0 &&
          (ctx.unit.sceneSecureTimer ?? 0) <= 0 &&
          (ctx.unit.patrolPauseTimer ?? 0) <= 0)) &&
      !ctx.unit.freeRoam &&
      ctx.unit.status !== UnitStatus.AtStation &&
      !ctx.anyEnteringPrecinct &&
      !ctx.allLivingInPrecinct,
    resolve: () => ({
      goal: 'MOUNT_CREW',
      reason: 'Scene clear — remounting cruiser',
    }),
  },
  {
    id: 'MANUAL_FOOT_PATROL',
    defaultPriority: 40,
    predicate: (ctx) =>
      !ctx.unit.mounted &&
      (ctx.unit.freeRoam || (ctx.unit.sceneSecureTimer ?? 0) > 0 || (ctx.unit.patrolPauseTimer ?? 0) > 0) &&
      ctx.unit.status !== UnitStatus.AtStation &&
      ctx.unit.status !== UnitStatus.Mounting &&
      !ctx.anyEnteringPrecinct,
    resolve: (ctx) => ({
      goal: 'MANUAL_FOOT_PATROL',
      reason:
        (ctx.unit.sceneSecureTimer ?? 0) > 0
          ? 'Securing scene & checking civilians on foot'
          : (ctx.unit.patrolPauseTimer ?? 0) > 0
          ? 'Neighborhood foot patrol'
          : 'On foot patrol near cruiser',
    }),
  },
  {
    id: 'PATROL_STREETS',
    defaultPriority: 25,
    predicate: (ctx) =>
      !ctx.unit.isHeavyUnit &&
      ctx.unit.vehicleClass === 0 &&
      (ctx.unit.patrolTimer ?? 0) > 0 &&
      ctx.unit.status !== UnitStatus.AtStation,
    resolve: (ctx) =>
      !ctx.unit.mounted || ctx.anyUnseatedLiving
        ? {
            goal: 'MOUNT_CREW',
            reason: ctx.anyExitingPrecinct
              ? 'Crew exiting precinct for city patrol'
              : 'Mounting cruiser for city patrol',
          }
        : {
            goal: 'PATROL_STREETS',
            reason: 'On routine precinct sector patrol',
          },
  },
  {
    id: 'RETURN_TO_PRECINCT',
    defaultPriority: 20,
    predicate: (ctx) =>
      ctx.unit.status !== UnitStatus.AtStation &&
      !ctx.arrivedAtBay &&
      !ctx.anyEnteringPrecinct &&
      !ctx.allLivingInPrecinct,
    resolve: (ctx) =>
      !ctx.unit.mounted || ctx.anyUnseatedLiving
        ? {
            goal: 'MOUNT_CREW',
            reason: 'Remounting before return to precinct',
          }
        : {
            goal: 'RETURN_TO_STATION',
            reason: 'Code 4 — returning to precinct bay',
          },
  },
  {
    id: 'PARKED_STANDBY',
    defaultPriority: 10,
    predicate: () => true,
    resolve: (ctx) => ({
      goal: 'STATION_STANDBY',
      reason: ctx.anyEnteringPrecinct
        ? 'Parked at bay — crew walking into precinct'
        : 'Parked & on standby at precinct',
    }),
  },
];

const POLICE_GOAL_MAP = new Map(POLICE_GOAL_SPECS.map((s) => [s.id, s]));

/**
 * Priority-ordered Predicate-Based Goal Evaluator for police units, driven by asset-pack `aiGoals.police`.
 */
function evaluateUnitGoal(
  unit: PoliceUnit,
  crew: OfficerActor[],
  officersById: Map<string, OfficerActor>,
  crime: ActiveCrime | undefined,
  primarySuspect: AssailantActor | undefined,
  bayParkPos: [number, number, number] | undefined,
  allUnits: PoliceUnit[],
  assailants: AssailantActor[],
  persistentWrecks: PersistentWreck[],
  persistentCorpses: PersistentCorpse[],
  apronThresholdX: number,
  config: EngineConfigAsset,
): { goal: PoliceUnitGoalId; reason: string } {
  const suspectAlive = Boolean(
    primarySuspect?.alive &&
      (primarySuspect.custodyState === 'free' || primarySuspect.custodyState === 'surrendering'),
  );
  const livingCrew = crew.filter((o) => o.hp > 0);
  const crewIds = new Set(crew.map((o) => o.id));
  const allDead = crew.length > 0 && livingCrew.length === 0;
  const anyFleeing = livingCrew.some((o) => o.cowardiceState === 'fleeing');
  const emptyOfficerSeats = unit.seats.filter(
    (s) => s.capabilities.allowOfficer && isSeatEmpty(s),
  ).length;
  const unseatedFieldLiving = livingCrew.filter(
    (o) =>
      o.locationState !== 'in_precinct' &&
      o.locationState !== 'entering_precinct' &&
      o.boardingState !== 'seated',
  );
  const unitHasDriver = hasActiveDriver(unit, officersById);
  // Only require mounting if there is an available seat (or driver seat still needs filling)
  const anyUnseatedLiving =
    unseatedFieldLiving.length > 0 && (emptyOfficerSeats > 0 || !unitHasDriver);
  const anyExitingPrecinct = livingCrew.some((o) => o.locationState === 'exiting_precinct');
  const anyEnteringPrecinct = livingCrew.some((o) => o.locationState === 'entering_precinct');
  const anyInPrecinctLiving = livingCrew.some((o) => o.locationState === 'in_precinct');
  const allLivingInPrecinct =
    livingCrew.length > 0 && livingCrew.every((o) => o.locationState === 'in_precinct');

  const hasSeatedPrisoner = unit.seats.some((s) => Boolean(s.occupantSuspectId));
  const hasCuffedPrisoner = assailants.some(
    (a) =>
      a.alive &&
      a.custodyState === 'cuffed' &&
      ((a.escortingOfficerId && crewIds.has(a.escortingOfficerId)) ||
        (a.cuffedByOfficerId && crewIds.has(a.cuffedByOfficerId)) ||
        (crime && a.crimeId === crime.id && !unit.mounted)),
  );
  const anyActiveThreat =
    suspectAlive ||
    assailants.some(
      (a) =>
        a.alive &&
        !a.inVehicle &&
        (a.custodyState === 'free' || a.custodyState === 'surrendering') &&
        livingCrew.some((o) => o.pos.distanceToSquared(a.pos) < 32 * 32),
    );
  const hasDriverOrCandidate = livingCrew.some((o) => o.locationState !== 'in_precinct');

  const targetRef = crime
    ? crime.hasLineOfSight && primarySuspect
      ? primarySuspect.pos
      : crime.everSpotted
      ? crime.predictedPos
      : crime.reportedPos
    : null;
  const targetDistSq = targetRef ? unit.pos.distanceToSquared(targetRef) : Infinity;
  const shouldSearchArea = Boolean(
    crime &&
      suspectAlive &&
      !crime.inVehiclePursuit &&
      !crime.hasLineOfSight &&
      crime.sightLostSec > 2.2 &&
      (unit.searchCooldown ?? 0) <= 0 &&
      targetRef &&
      (unit.mounted
        ? targetDistSq < 24 * 24 && !unit.immobilized
        : targetDistSq < 54 * 54),
  );
  const livingFieldCrew = livingCrew.filter(
    (o) => o.boardingState === 'dismounted' && o.locationState === 'field',
  );
  const shouldInvestigateScene = Boolean(
    unit.investigateScenePos &&
      unit.investigateTimer > 0 &&
      !crime &&
      !unit.mounted &&
      hasVerifiedSceneToInvestigate(
        unit,
        unit.investigateScenePos,
        livingFieldCrew,
        persistentWrecks,
        persistentCorpses,
        assailants,
      ),
  );

  const distToBay = bayParkPos
    ? Math.hypot(unit.pos.x - bayParkPos[0], unit.pos.z - bayParkPos[2])
    : 999;

  // Real bay arrival: either pulled cleanly into assigned bay OR bay is occupied by another parked car and we halted nearby on apron
  const bayOccupiedByOther = Boolean(
    bayParkPos &&
      allUnits.some(
        (other) =>
          other.id !== unit.id &&
          (other.pos.x - bayParkPos[0]) ** 2 + (other.pos.z - bayParkPos[2]) ** 2 < 4.2 * 4.2,
      ),
  );
  const arrivedAtBay =
    unit.status === UnitStatus.AtStation ||
    (distToBay < 3.8 && Math.abs(unit.speed) < 1.6) ||
    (bayOccupiedByOther &&
      distToBay < 13.0 &&
      unit.pos.x <= apronThresholdX + 1.5 &&
      (unit.bayBlockedTimer ?? 0) > 4.2 &&
      Math.abs(unit.speed) < 1.6);

  const evalCtx: PoliceGoalEvalContext = {
    unit,
    crew,
    livingCrew,
    crime,
    primarySuspect,
    suspectAlive,
    anyActiveThreat,
    anyFleeing,
    allDead,
    anyUnseatedLiving,
    anyExitingPrecinct,
    anyEnteringPrecinct,
    anyInPrecinctLiving,
    allLivingInPrecinct,
    arrivedAtBay,
    onApron: unit.pos.x <= apronThresholdX + 2.0,
    hasSeatedPrisoner,
    hasCuffedPrisoner,
    hasDriverOrCandidate,
    shouldSearchArea,
    shouldInvestigateScene,
  };

  const packRules = config.aiGoals?.police ?? [];
  const configuredIds = new Set(packRules.map((r) => r.id));
  const mergedRules =
    packRules.length > 0
      ? [
          ...packRules.filter((r) => r.enabled !== false),
          ...POLICE_GOAL_SPECS.filter((s) => !configuredIds.has(s.id)).map((s) => ({
            id: s.id,
            enabled: true,
            priority: s.defaultPriority,
            params: {} as Record<string, number>,
          })),
        ]
      : POLICE_GOAL_SPECS.map((s) => ({
          id: s.id,
          enabled: true,
          priority: s.defaultPriority,
          params: {} as Record<string, number>,
        }));

  const ruleEntries = mergedRules
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
    .map((r) => ({ id: r.id, params: r.params ?? {} }));

  // Test each enabled rule's predicate in descending priority order; fall through on false
  for (const entry of ruleEntries) {
    const spec = POLICE_GOAL_MAP.get(entry.id);
    if (!spec) continue;
    if (spec.predicate(evalCtx, entry.params)) {
      return spec.resolve(evalCtx, entry.params);
    }
  }

  // Final fallback goal MUST always succeed
  const fallback = POLICE_GOAL_MAP.get('PARKED_STANDBY')!;
  return fallback.resolve(evalCtx, {});
}

function maintainCityPatrols(
  units: PoliceUnit[],
  officersById: Map<string, OfficerActor>,
  doorSpec: { x: number; y: number; z: number },
  apronSurfaceY: number,
  config: EngineConfigAsset,
  simTime: number,
  defaultPatrolSec: number,
  maxPatrolCars: number,
): void {
  if (simTime < 0.8 || maxPatrolCars <= 0) return;

  // Never patrol tactical/SWAT units; only count non-SWAT class-0 cruisers on patrol
  const regularUnits = units.filter((u) => u.vehicleClass === 0 && !u.isHeavyUnit);
  if (regularUnits.length < 2) return;

  const maxAllowed = Math.min(maxPatrolCars, Math.max(1, regularUnits.length - 1));
  let activePatrols = 0;
  let scramblingPatrol = false;

  for (const u of regularUnits) {
    if (!u.targetCrimeId && (u.patrolTimer ?? 0) > 0 && u.status !== UnitStatus.AtStation) {
      activePatrols++;
      if (!u.mounted) scramblingPatrol = true;
    }
  }

  if (activePatrols >= maxAllowed || scramblingPatrol) return;

  // Pick a compatible AtStation regular cruiser whose living crew are resting in_precinct
  const candidates = regularUnits
    .filter((u) => {
      if (u.status !== UnitStatus.AtStation || u.mounted || u.immobilized || u.targetCrimeId) {
        return false;
      }
      if (!u.seats.every((s) => isSeatEmpty(s))) return false;
      const crew = resolveUnitOfficers(u, officersById);
      return (
        crew.length > 0 &&
        crew.every(
          (o) =>
            o.hp > 0 &&
            o.locationState === 'in_precinct' &&
            canOfficerOperateVehicle(o, u),
        )
      );
    })
    .sort(
      (a, b) =>
        (a.pos.x - doorSpec.x) ** 2 +
        (a.pos.z - doorSpec.z) ** 2 -
        ((b.pos.x - doorSpec.x) ** 2 + (b.pos.z - doorSpec.z) ** 2),
    );

  const pick = candidates[0];
  if (!pick) return;

  const crew = resolveUnitOfficers(pick, officersById);
  crew.forEach((o, sIdx) => {
    if (o.hp <= 0) return;
    o.locationState = 'exiting_precinct';
    o.boardingState = 'dismounted';
    o.mountPhase = 'walk';
    o.boardTimer = 0;
    o.pos.set(
      doorSpec.x + 0.4 + sIdx * 0.45,
      apronSurfaceY,
      doorSpec.z + (sIdx % 2 === 0 ? -0.45 : 0.45),
    );
    o.yaw = Math.atan2(pick.pos.x - o.pos.x, pick.pos.z - o.pos.z);
    o.rig.root.position.copy(o.pos);
    o.rig.root.visible = true;
    resetOfficerPose(o, o.yaw);
  });

  pick.freeRoam = false;
  pick.status = UnitStatus.Mounting;
  pick.activeGoal = 'MOUNT_CREW';
  pick.goalReason = 'Crew exiting precinct for routine city patrol';
  pick.mountTimer = 0;
  pick.patrolTimer = defaultPatrolSec;
  pick.patrolTargetNodeId = null;
  pick.lightsActive = false;
  pick.sirensActive = false;
}

function beginMounting(unit: PoliceUnit, crew: OfficerActor[], preserveRetreat = false): void {
  const isRetreat = preserveRetreat || unit.retreatingToStation || unit.status === UnitStatus.Retreating;
  const alreadyMounting =
    unit.status === UnitStatus.Mounting ||
    (unit.status === UnitStatus.Retreating && !unit.mounted);
  if (isRetreat) unit.retreatingToStation = true;
  if (alreadyMounting) {
    if (isRetreat) unit.status = UnitStatus.Retreating;
    return;
  }
  unit.holdTimer = 0;
  unit.mountTimer = 0;
  unit.freeRoam = false;
  crew.forEach((o) => {
    if (o.hp <= 0 || o.boardingState === 'seated') return;
    o.mountPhase = 'walk';
    o.boardTimer = 0;
    o.walkBoardTimer = 0;
    o.footNav.path = [];
    o.footNav.stuckTimer = 0;
    o.footNav.repathTimer = 0;
  });
  unit.status = isRetreat ? UnitStatus.Retreating : UnitStatus.Mounting;
}

function resolveAccessibleDoorWorld(
  unit: PoliceUnit,
  seat: VehicleSeatState | undefined,
  sideSign: number,
  offPos: THREE.Vector3,
  staticBvh: StaticObstacleBVH,
  allVehicles: AvoidanceVehicleProxy[],
  surfaceSource: CustomMapAsset | WorldConfig,
): THREE.Vector3 {
  const minSide = unit.halfW + 0.62;
  const sideZ = seat ? seat.enterOffset.z : 0.25;
  const prefX = seat
    ? Math.sign(seat.enterOffset.x || sideSign) * Math.max(Math.abs(seat.enterOffset.x), minSide)
    : minSide * sideSign;

  const candidates: THREE.Vector3[] = [
    new THREE.Vector3(prefX, 0, sideZ),
    new THREE.Vector3(-prefX, 0, sideZ),
    new THREE.Vector3(0.5 * sideSign, 0, -(unit.halfL + 0.92)),
    new THREE.Vector3(-0.5 * sideSign, 0, -(unit.halfL + 0.92)),
    new THREE.Vector3(0.55 * sideSign, 0, unit.halfL + 0.92),
  ];

  const probe = new THREE.Vector3();
  let best = seatOffsetToWorld(unit, candidates[0], new THREE.Vector3());
  let bestScore = Infinity;

  for (let i = 0; i < candidates.length; i++) {
    const offset = candidates[i];
    seatOffsetToWorld(unit, offset, probe);
    const ox = probe.x;
    const oz = probe.z;
    staticBvh.resolveCircle(probe, 0.48);
    const staticShift = Math.hypot(probe.x - ox, probe.z - oz);

    let vehicleOverlap = 0;
    for (let vIdx = 0; vIdx < allVehicles.length; vIdx++) {
      const v = allVehicles[vIdx];
      if (v.id === unit.id) continue;
      const obb = computeVehicleOBB(v.x, v.z, v.yaw, v.halfW + 0.5, v.halfL + 0.5);
      const dx = probe.x - v.x;
      const dz = probe.z - v.z;
      const lx = dx * obb.rx + dz * obb.rz;
      const lz = dx * obb.fx + dz * obb.fz;
      const penX = obb.halfW - Math.abs(lx);
      const penZ = obb.halfL - Math.abs(lz);
      if (penX > 0 && penZ > 0) {
        vehicleOverlap += Math.min(penX, penZ) * 8.0 + 3.0;
      }
    }

    const distToOff = Math.hypot(probe.x - offPos.x, probe.z - offPos.z);
    // Prefer designated door when unobstructed, otherwise switch cleanly to clear flank/rear
    const orderPenalty = i === 0 ? 0 : i === 1 ? 1.4 : 2.8 + i * 0.4;
    const score = staticShift * 12.0 + vehicleOverlap + orderPenalty + distToOff * 0.08;
    probe.y = getSurfaceHeight(probe.x, probe.z, surfaceSource);

    if (staticShift < 0.15 && vehicleOverlap === 0 && i === 0) {
      return probe.clone();
    }
    if (score < bestScore) {
      bestScore = score;
      best = probe.clone();
    }
  }
  return best;
}

function stepOfficerFootMove(
  off: OfficerActor,
  goalX: number,
  goalZ: number,
  targetSpeed: number,
  staticBvh: StaticObstacleBVH,
  footNav: FootNavGrid | null | undefined,
  allVehicles: AvoidanceVehicleProxy[],
  humanProxies: FootSteeringHumanProxy[],
  surfaceSource: CustomMapAsset | WorldConfig,
  dt: number,
  opts: {
    roadCostScale?: number;
    ignoreVehicleId?: string | null;
    ignoreSolidVehicleId?: string | null;
    ignorePartnerId?: string | null;
    animMode?: HumanoidAnimMode;
    upperMode?: HumanoidAnimMode | null;
    upperWeight?: number;
  } = {},
): number {
  const fn = off.footNav;
  fn.repathTimer = Math.max(0, fn.repathTimer - dt);
  const distToFinal = Math.hypot(goalX - off.pos.x, goalZ - off.pos.z);
  const goalMoved = Math.hypot(fn.goalX - goalX, fn.goalZ - goalZ) > (distToFinal < 8 ? 0.9 : 2.0);
  const movedDist = off.pos.distanceTo(fn.lastPos);
  if (targetSpeed > 0.2 && movedDist < 0.14 * Math.max(0.016, dt)) {
    fn.stuckTimer += dt;
  } else {
    fn.stuckTimer = Math.max(0, fn.stuckTimer - dt * 1.5);
  }
  fn.lastPos.copy(off.pos);

  const directClear =
    distToFinal < 6.0 &&
    staticBvh.raycastSegment(off.pos.x, off.pos.z, goalX, goalZ).clear;

  if (directClear) {
    fn.path = [];
    fn.idx = 0;
  } else if (
    footNav &&
    (fn.path.length === 0 || fn.idx >= fn.path.length || goalMoved || fn.repathTimer <= 0 || fn.stuckTimer > 1.15)
  ) {
    fn.goalX = goalX;
    fn.goalZ = goalZ;
    fn.path = footNav.findPath(off.pos.x, off.pos.z, goalX, goalZ, staticBvh, {
      roadCostScale: opts.roadCostScale ?? 0.7,
      maxExpansions: 8000,
    });
    fn.idx = 0;
    fn.repathTimer = fn.stuckTimer > 1.15 ? 0.45 : 1.5;
    if (fn.stuckTimer > 1.15) {
      fn.avoidSign = fn.avoidSign === 1 ? -1 : 1;
      fn.stuckTimer = 0;
    }
  }

  let tx = goalX;
  let tz = goalZ;
  while (fn.idx < fn.path.length) {
    const wp = fn.path[fn.idx];
    const wpDist = Math.hypot(wp.x - off.pos.x, wp.z - off.pos.z);
    const reachDist = fn.idx === fn.path.length - 1 ? 0.95 : 1.05;
    if (wpDist < reachDist) {
      fn.idx++;
      continue;
    }
    tx = wp.x;
    tz = wp.z;
    break;
  }

  const dx = tx - off.pos.x;
  const dz = tz - off.pos.z;
  const stepDist = Math.hypot(dx, dz);

  let dirX = stepDist > 0.04 ? dx / stepDist : 0;
  let dirZ = stepDist > 0.04 ? dz / stepDist : 0;
  let speed = targetSpeed;

  if (off.anim.recoverBlend > 0.25) {
    speed *= 0.2;
  }

  if (speed > 0.05 && (dirX !== 0 || dirZ !== 0)) {
    const steer = computeFootSteeringAndAvoidance({
      selfId: off.id,
      pos: off.pos,
      desiredDirX: dirX,
      desiredDirZ: dirZ,
      speed,
      radius: 0.44,
      lookahead: Math.max(1.8, speed * 0.55),
      staticBvh,
      vehicles: allVehicles,
      humans: humanProxies,
      ignoreVehicleId: opts.ignoreVehicleId,
      ignorePartnerId: opts.ignorePartnerId,
      prevSideSign: fn.avoidSign,
    });
    dirX = steer.dirX;
    dirZ = steer.dirZ;
    speed *= steer.speedScale;
    fn.avoidSign = steer.chosenSideSign;
  }

  const targetVx = speed > 0.05 ? dirX * speed : 0;
  const targetVz = speed > 0.05 ? dirZ * speed : 0;
  off.velX = THREE.MathUtils.damp(off.velX, targetVx, 11.0, dt);
  off.velZ = THREE.MathUtils.damp(off.velZ, targetVz, 11.0, dt);

  const actualSpd = Math.hypot(off.velX, off.velZ);
  if (actualSpd > 0.06) {
    const targetYaw = Math.atan2(off.velX, off.velZ);
    const yawDiff = normalizeAngle(targetYaw - off.yaw);
    const maxStep = 8.4 * dt;
    off.yaw = normalizeAngle(off.yaw + THREE.MathUtils.clamp(yawDiff, -maxStep, maxStep));
    off.pos.x += off.velX * dt;
    off.pos.z += off.velZ * dt;
    resolveHumanoidWithVehiclesAndEnv(
      off.pos,
      0.44,
      staticBvh,
      allVehicles,
      opts.ignoreSolidVehicleId,
    );
    off.pos.y = getSurfaceHeight(off.pos.x, off.pos.z, surfaceSource);
    off.walkPhase += dt * (actualSpd * 3.8);

    const pose: HumanoidAnimMode =
      off.anim.recoverBlend > 0.25
        ? 'ragdoll_recover'
        : opts.animMode ?? (actualSpd > 5.0 ? 'sprint' : actualSpd > 3.2 ? 'run' : 'walk');
    stepHumanoidAnim(off.rig, off.anim, pose, {
      phase: off.walkPhase,
      upperMode: opts.upperMode ?? null,
      upperWeight: opts.upperWeight,
      dt,
    });
  } else {
    off.velX = 0;
    off.velZ = 0;
    resolveHumanoidWithVehiclesAndEnv(
      off.pos,
      0.44,
      staticBvh,
      allVehicles,
      opts.ignoreSolidVehicleId,
    );
    off.pos.y = getSurfaceHeight(off.pos.x, off.pos.z, surfaceSource);
    stepHumanoidAnim(off.rig, off.anim, opts.animMode ?? 'idle', {
      upperMode: opts.upperMode ?? null,
      upperWeight: opts.upperWeight,
      dt,
    });
  }

  off.rig.root.position.copy(off.pos);
  if (off.anim.recoverBlend <= 0) {
    off.rig.root.rotation.set(0, off.yaw, 0);
  } else {
    off.rig.root.rotation.y = off.yaw;
  }
  off.rig.root.visible = true;
  return distToFinal;
}

function updateOfficerSideQuestsAndPatrol(
  off: OfficerActor,
  idx: number,
  unit: PoliceUnit,
  pedestrians: PedestrianActor[],
  pedsById: Map<string, PedestrianActor>,
  persistentWrecks: PersistentWreck[],
  allVehicles: AvoidanceVehicleProxy[],
  humanProxies: FootSteeringHumanProxy[],
  staticBvh: StaticObstacleBVH,
  footNav: FootNavGrid | null | undefined,
  surfaceSource: CustomMapAsset | WorldConfig,
  rng: () => number,
  dt: number,
): void {
  if (off.hp <= 0) return;
  if (off.ragdoll.active) {
    stepRagdollPhysics(off.ragdoll, off.pos, off.rig, staticBvh, surfaceSource, dt);
    off.ragdoll.recoverTimer -= dt;
    if (off.ragdoll.recoverTimer <= 0) {
      const prevPitch = off.rig.root.rotation.x || Math.PI * 0.44;
      off.ragdoll.active = false;
      off.hp = Math.max(off.hp, 35);
      off.pos.y = getSurfaceHeight(off.pos.x, off.pos.z, surfaceSource);
      off.rig.root.position.copy(off.pos);
      off.rig.root.rotation.set(prevPitch, off.yaw, 0);
      beginRagdollRecoveryAnim(off.anim, prevPitch);
      stepHumanoidAnim(off.rig, off.anim, 'ragdoll_recover', { dt });
    }
    return;
  }

  if (off.rig.muzzleFlash) off.rig.muzzleFlash.visible = false;
  if (off.sideQuest.cooldown > 0) {
    off.sideQuest.cooldown = Math.max(0, off.sideQuest.cooldown - dt);
  }
  if (off.sideQuest.kind !== 'none') {
    off.sideQuest.timer -= dt;
    if (off.sideQuest.timer <= 0) {
      off.sideQuest.kind = 'none';
      off.sideQuest.targetEntityId = null;
      off.sideQuest.arrived = false;
      off.sideQuest.cooldown = 3.5 + rng() * 4.5;
      off.sideQuest.label = '';
    }
  }

  // Assign an emergent police side quest if idle / foot_beat
  if (off.sideQuest.kind === 'none' && off.sideQuest.cooldown <= 0) {
    // Priority 1: Aid injured pedestrian nearby
    let hurtPed: PedestrianActor | null = null;
    let hurtSq = 28 * 28;
    for (const p of pedestrians) {
      if (p.dead || !p.injured || p.ragdoll.active) continue;
      const dSq = p.pos.distanceToSquared(off.pos);
      if (dSq < hurtSq) {
        hurtSq = dSq;
        hurtPed = p;
      }
    }

    if (hurtPed) {
      off.sideQuest.kind = 'aid_civilian';
      off.sideQuest.targetEntityId = hurtPed.id;
      off.sideQuest.targetPos.copy(hurtPed.pos);
      off.sideQuest.lookPos.copy(hurtPed.pos);
      off.sideQuest.timer = 12.0;
      off.sideQuest.arrived = false;
      off.sideQuest.label = `Aiding ${hurtPed.id}`;
    } else if (persistentWrecks.length > 0) {
      let bestWreck: PersistentWreck | null = null;
      let bestWSq = 30 * 30;
      for (const w of persistentWrecks) {
        const dSq = (w.x - off.pos.x) ** 2 + (w.z - off.pos.z) ** 2;
        if (dSq < bestWSq) {
          bestWSq = dSq;
          bestWreck = w;
        }
      }
      if (bestWreck && off.traits.diligence >= 0.35) {
        const dx = off.pos.x - bestWreck.x;
        const dz = off.pos.z - bestWreck.z;
        const d = Math.hypot(dx, dz) || 1;
        const sx = bestWreck.x + (dx / d) * 3.4;
        const sz = bestWreck.z + (dz / d) * 3.4;
        const spot = footNav?.findNearestWalkablePos(sx, sz, 4) ?? new THREE.Vector3(sx, 0, sz);
        off.sideQuest.kind = 'investigate_wreck';
        off.sideQuest.targetEntityId = bestWreck.id;
        off.sideQuest.targetPos.copy(spot);
        off.sideQuest.lookPos.set(bestWreck.x, 0, bestWreck.z);
        off.sideQuest.timer = 9.0;
        off.sideQuest.arrived = false;
        off.sideQuest.label = 'Investigating Wreckage';
      }
    }

    // Priority 3: Interview nearby witness / pedestrian
    if (off.sideQuest.kind === 'none' && off.traits.sociability > 0.35) {
      let witness: PedestrianActor | null = null;
      let witSq = 20 * 20;
      for (const p of pedestrians) {
        if (p.dead || p.injured || p.panicTimer > 0 || p.ragdoll.active) continue;
        const dSq = p.pos.distanceToSquared(off.pos);
        if (dSq < witSq) {
          witSq = dSq;
          witness = p;
        }
      }
      if (witness && rng() < 0.65) {
        off.sideQuest.kind = 'interview_witness';
        off.sideQuest.targetEntityId = witness.id;
        off.sideQuest.targetPos.copy(witness.pos);
        off.sideQuest.lookPos.copy(witness.pos);
        off.sideQuest.timer = 7.5;
        off.sideQuest.arrived = false;
        off.sideQuest.label = `Interviewing ${witness.id}`;
      }
    }

    // Priority 4: Sidewalk foot beat near cruiser
    if (off.sideQuest.kind === 'none') {
      let dest: THREE.Vector3 | null = null;
      let look = unit.pos.clone();
      if (footNav && footNav.pois.length > 0) {
        const localPois = footNav.pois.filter(
          (p) => (p.x - unit.pos.x) ** 2 + (p.z - unit.pos.z) ** 2 < 36 * 36,
        );
        if (localPois.length > 0) {
          const pick = localPois[Math.floor(rng() * localPois.length)];
          dest = new THREE.Vector3(pick.x, 0, pick.z);
          look = new THREE.Vector3(pick.lookX, 0, pick.lookZ);
        }
      }
      if (!dest) {
        const angle = unit.yaw + (idx === 0 ? 0.8 : -0.8) + (rng() - 0.5) * 1.6;
        const rad = 5.5 + rng() * 6.5;
        const tx = unit.pos.x + Math.sin(angle) * rad;
        const tz = unit.pos.z + Math.cos(angle) * rad;
        dest = footNav?.findNearestWalkablePos(tx, tz, 4) ?? new THREE.Vector3(tx, 0, tz);
      }
      off.sideQuest.kind = 'foot_beat';
      off.sideQuest.targetPos.copy(dest);
      off.sideQuest.lookPos.copy(look);
      off.sideQuest.timer = 8.0 + rng() * 4.0;
      off.sideQuest.arrived = false;
      off.sideQuest.label = 'Sidewalk Beat Patrol';
    }
  }

  // Execute active officer side quest
  const sq = off.sideQuest;
  if (sq.kind === 'aid_civilian') {
    off.activeGoal = 'AID_CIVILIAN';
    const victim = sq.targetEntityId ? pedsById.get(sq.targetEntityId) : undefined;
    if (!victim || victim.dead || !victim.injured) {
      sq.kind = 'none';
      return;
    }
    const d = off.pos.distanceTo(victim.pos);
    if (d <= 1.75) {
      sq.arrived = true;
      victim.hp = Math.min(victim.maxHp, victim.hp + 14 * dt);
      victim.velX *= 0.5;
      victim.velZ *= 0.5;
      if (victim.hp >= victim.maxHp * 0.95) {
        victim.injured = false;
        sq.kind = 'none';
        sq.cooldown = 6.0;
      }
      const lookYaw = Math.atan2(victim.pos.x - off.pos.x, victim.pos.z - off.pos.z);
      const yawDiff = normalizeAngle(lookYaw - off.yaw);
      off.yaw = normalizeAngle(off.yaw + THREE.MathUtils.clamp(yawDiff, -6.5 * dt, 6.5 * dt));
      const mode: HumanoidAnimMode = sq.timer > 10.2 ? 'radio_call' : 'treat_injured';
      stepOfficerFootMove(off, off.pos.x, off.pos.z, 0, staticBvh, footNav, allVehicles, humanProxies, surfaceSource, dt, {
        animMode: mode,
        ignorePartnerId: victim.id,
      });
    } else {
      stepOfficerFootMove(
        off,
        victim.pos.x,
        victim.pos.z,
        3.9,
        staticBvh,
        footNav,
        allVehicles,
        humanProxies,
        surfaceSource,
        dt,
        { roadCostScale: 0.7, ignorePartnerId: victim.id },
      );
    }
    return;
  }

  if (sq.kind === 'interview_witness') {
    off.activeGoal = 'INTERVIEW_WITNESS';
    const witness = sq.targetEntityId ? pedsById.get(sq.targetEntityId) : undefined;
    if (!witness || witness.dead || witness.panicTimer > 0) {
      sq.kind = 'none';
      return;
    }
    const d = off.pos.distanceTo(witness.pos);
    if (d <= 2.1) {
      sq.arrived = true;
      const lookYaw = Math.atan2(witness.pos.x - off.pos.x, witness.pos.z - off.pos.z);
      const yawDiff = normalizeAngle(lookYaw - off.yaw);
      off.yaw = normalizeAngle(off.yaw + THREE.MathUtils.clamp(yawDiff, -6.0 * dt, 6.0 * dt));
      const mode: HumanoidAnimMode = Math.floor(sq.timer * 0.8) % 2 === 0 ? 'inspect_notepad' : 'talk_gesture';
      stepOfficerFootMove(off, off.pos.x, off.pos.z, 0, staticBvh, footNav, allVehicles, humanProxies, surfaceSource, dt, {
        animMode: mode,
        ignorePartnerId: witness.id,
      });
    } else {
      stepOfficerFootMove(
        off,
        witness.pos.x,
        witness.pos.z,
        2.5,
        staticBvh,
        footNav,
        allVehicles,
        humanProxies,
        surfaceSource,
        dt,
        { roadCostScale: 0.85, ignorePartnerId: witness.id },
      );
    }
    return;
  }

  if (sq.kind === 'investigate_wreck') {
    off.activeGoal = 'INVESTIGATE_WRECK';
    const d = Math.hypot(sq.targetPos.x - off.pos.x, sq.targetPos.z - off.pos.z);
    if (d <= 1.35 || sq.arrived) {
      sq.arrived = true;
      const lookYaw = Math.atan2(sq.lookPos.x - off.pos.x, sq.lookPos.z - off.pos.z);
      const yawDiff = normalizeAngle(lookYaw - off.yaw);
      off.yaw = normalizeAngle(off.yaw + THREE.MathUtils.clamp(yawDiff, -5.5 * dt, 5.5 * dt));
      const mode: HumanoidAnimMode = sq.timer > 5.0 ? 'examine_ground' : 'inspect_notepad';
      stepOfficerFootMove(off, off.pos.x, off.pos.z, 0, staticBvh, footNav, allVehicles, humanProxies, surfaceSource, dt, {
        animMode: mode,
      });
    } else {
      stepOfficerFootMove(
        off,
        sq.targetPos.x,
        sq.targetPos.z,
        2.45,
        staticBvh,
        footNav,
        allVehicles,
        humanProxies,
        surfaceSource,
        dt,
        { roadCostScale: 0.8 },
      );
    }
    return;
  }

  // Foot beat
  off.activeGoal = 'FOOT_BEAT';
  const d = Math.hypot(sq.targetPos.x - off.pos.x, sq.targetPos.z - off.pos.z);
  if (d <= 1.2 || sq.arrived) {
    sq.arrived = true;
    const lookYaw = Math.atan2(sq.lookPos.x - off.pos.x, sq.lookPos.z - off.pos.z);
    const yawDiff = normalizeAngle(lookYaw - off.yaw);
    off.yaw = normalizeAngle(off.yaw + THREE.MathUtils.clamp(yawDiff, -4.5 * dt, 4.5 * dt));
    const mode: HumanoidAnimMode = sq.timer < 2.2 ? 'radio_call' : 'idle_look';
    stepOfficerFootMove(off, off.pos.x, off.pos.z, 0, staticBvh, footNav, allVehicles, humanProxies, surfaceSource, dt, {
      animMode: mode,
    });
  } else {
    stepOfficerFootMove(
      off,
      sq.targetPos.x,
      sq.targetPos.z,
      2.15,
      staticBvh,
      footNav,
      allVehicles,
      humanProxies,
      surfaceSource,
      dt,
      { roadCostScale: 0.95 },
    );
  }
}

export function updatePoliceUnits(ctx: PoliceUnitUpdateContext, dt: number): void {
  const {
    units,
    officersById,
    crimes,
    assailants,
    assailantsById,
    pedestrians,
    persistentWrecks = [],
    persistentCorpses = [],
    allVehicles,
    roadGraph,
    staticBvh,
    footNav = null,
    config,
    map,
    lightbars,
    combat,
    vfx,
    audio,
    lightbarMode,
    drivingMode,
    weather,
    cowardiceLevel,
    simTime,
    rng,
    onPrisonerBooked,
  } = ctx;

  const world = map ?? config.world;
  const bays = map?.stationBays?.length ? map.stationBays : config.vehicles.stationBays;
  const primaryApron = roadGraph.stationZones[0];
  const apronThresholdX = primaryApron
    ? primaryApron.cx + primaryApron.width * 0.5 + 1
    : config.world.apronBounds.maxX + 1;
  const isAggro = drivingMode === DrivingMode.Aggressive;
  const gripScale = weather === WeatherCondition.Rain ? 0.68 : 1.0;
  const haloBoost =
    weather === WeatherCondition.Rain || weather === WeatherCondition.HeavyFog ? 1.35 : 1.0;
  const globalLbAsset = lightbars?.[lightbarModeToAssetId(lightbarMode)];
  const doorSpec = map ? getPrecinctDoorPos(map, config) : { x: apronThresholdX - 18, y: world.surfaceHeights.apron, z: -38 };
  const patrolGoalDef = config.aiGoals?.police?.find((g) => g.id === 'PATROL_STREETS');
  const patrolEnabled = patrolGoalDef ? patrolGoalDef.enabled !== false : true;
  const defaultPatrolSec = patrolGoalDef?.params?.patrolDuration ?? 36.0;
  const defaultPatrolSpeed = patrolGoalDef?.params?.cruiseSpeed ?? 10.5;
  const maxPatrolRadius = patrolGoalDef?.params?.maxRadiusFromPrecinct ?? 125.0;
  const maxPatrolCars = Math.round(patrolGoalDef?.params?.maxPatrolCars ?? 2);
  const sceneSecureSec = patrolGoalDef?.params?.sceneSecureSec ?? 5.5;
  const footBeatChance = patrolGoalDef?.params?.footBeatChance ?? 0.045;

  const pedsById = new Map<string, PedestrianActor>();
  const humanProxies: FootSteeringHumanProxy[] = [];
  for (const p of pedestrians) {
    pedsById.set(p.id, p);
    if (!p.dead) humanProxies.push({ id: p.id, x: p.pos.x, z: p.pos.z });
  }
  for (const u of units) {
    for (const oid of u.officerRefs) {
      const o = officersById.get(oid);
      if (o && o.hp > 0 && o.boardingState === 'dismounted' && o.locationState !== 'in_precinct') {
        humanProxies.push({ id: o.id, x: o.pos.x, z: o.pos.z });
      }
    }
  }

  if (patrolEnabled) {
    maintainCityPatrols(
      units,
      officersById,
      doorSpec,
      world.surfaceHeights.apron,
      config,
      simTime,
      defaultPatrolSec,
      maxPatrolCars,
    );
  }

  for (const unit of units) {
    if (unit.goalHoldTimer > 0) unit.goalHoldTimer = Math.max(0, unit.goalHoldTimer - dt);
    if ((unit.targetCommitTimer ?? 0) > 0) {
      unit.targetCommitTimer = Math.max(0, (unit.targetCommitTimer ?? 0) - dt);
    }
    if ((unit.mountCooldown ?? 0) > 0) unit.mountCooldown = Math.max(0, (unit.mountCooldown ?? 0) - dt);
    if ((unit.dismountCooldown ?? 0) > 0) unit.dismountCooldown = Math.max(0, (unit.dismountCooldown ?? 0) - dt);
    if ((unit.searchCooldown ?? 0) > 0) unit.searchCooldown = Math.max(0, (unit.searchCooldown ?? 0) - dt);
    if ((unit.sceneSecureTimer ?? 0) > 0) {
      unit.sceneSecureTimer = Math.max(0, (unit.sceneSecureTimer ?? 0) - dt);
    }
    if ((unit.investigateTimer ?? 0) > 0) {
      unit.investigateTimer = Math.max(0, unit.investigateTimer - dt);
      if (unit.investigateTimer <= 0) {
        clearInvestigateScene(unit);
        unit.sceneSecureTimer = 0;
      }
    }
    if ((unit.patrolPauseTimer ?? 0) > 0) {
      unit.patrolPauseTimer = Math.max(0, (unit.patrolPauseTimer ?? 0) - dt);
      if (unit.patrolPauseTimer <= 0 && !unit.targetCrimeId) {
        unit.freeRoam = false;
      }
    }

    unit.debugAvoidTargets = undefined;
    unit.debugAvoidDest = null;
    unit.debugLookaheadPos = null;
    unit.debugLosActive = false;

    const crew = resolveUnitOfficers(unit, officersById);

    // Ensure living officers shift into driver seat if driver was KIA/ejected
    if (unit.mounted || unit.seats.some((s) => s.occupantOfficerId)) {
      ensureDriverSeatOccupied(unit, officersById);
    }

    // Recover squad morale smoothly while seated, entering precinct, or returning back to duty
    for (const off of crew) {
      if (off.hp <= 0) continue;
      if (off.locationState === 'in_precinct') {
        off.morale = 100;
        off.cowardiceState = 'steady';
        off.underFireTimer = 0;
      } else if (off.locationState === 'entering_precinct') {
        stepOfficerMoraleAndCowardice(off, 14.0, dt);
      } else if (off.boardingState === 'seated') {
        stepOfficerMoraleAndCowardice(
          off,
          unit.status === UnitStatus.Retreating || unit.retreatingToStation ? 10.5 : 7.0,
          dt,
        );
      }
    }

    const livingCrew = crew.filter((o) => o.hp > 0);
    if (
      (unit.status === UnitStatus.Retreating || unit.retreatingToStation) &&
      livingCrew.length > 0 &&
      unit.mounted &&
      !livingCrew.some((o) => o.cowardiceState === 'fleeing' || o.morale < 58)
    ) {
      unit.retreatingToStation = false;
      unit.status = UnitStatus.Returning;
      unit.lightsActive = false;
      unit.sirensActive = false;
      unit.goalReason = 'Morale stabilized — returning to patrol/standby';
    }

    const unitLbAsset = lightbars?.[unit.lightbarId] ?? globalLbAsset;
    if (!unit.lightbarUserOverride) {
      let autoStage: LightbarStage = 'off';
      if (unit.status === UnitStatus.AtStation) {
        autoStage = 'off';
      } else if (unit.activeGoal === 'IMMOBILIZED_HOLD') {
        autoStage = 'rear_amber';
      } else if (unit.activeGoal === 'DEPLOY_SPIKES') {
        autoStage = 'rear_amber';
      } else if (
        unit.activeGoal === 'INVESTIGATE_SCENE' ||
        unit.activeGoal === 'ARREST_SUSPECT'
      ) {
        autoStage = 'scene_flood';
      } else if (
        unit.activeGoal === 'PURSUE_VEHICLE' ||
        unit.activeGoal === 'RETREAT_TO_STATION'
      ) {
        autoStage = 'code3';
      } else if (unit.activeGoal === 'RESPOND_TO_CALL') {
        autoStage = unit.sirensActive ? 'code3' : 'code2';
      } else if (
        unit.activeGoal === 'ENGAGE_ON_FOOT' ||
        unit.activeGoal === 'SEARCH_AREA' ||
        unit.activeGoal === 'ESCORT_PRISONER' ||
        unit.activeGoal === 'TRANSPORT_PRISONER'
      ) {
        autoStage = 'code2';
      } else if (unit.activeGoal === 'PATROL_STREETS') {
        autoStage = unitLbAsset?.hasCruiseLights === false ? 'off' : 'cruise';
      } else {
        autoStage = unit.lightsActive ? 'code2' : 'off';
      }
      unit.lightbarStage = autoStage;
      unit.takedownsOn = autoStage === 'scene_flood';
      unit.alleyOn = unit.activeGoal === 'INVESTIGATE_SCENE' || unit.activeGoal === 'SEARCH_AREA';
      unit.advisorOn =
        autoStage === 'rear_amber' || autoStage === 'code3' || autoStage === 'scene_flood';
    }

    if (unit.mounted && !canUnitOperateSiren(unit, officersById)) {
      unit.sirensActive = false;
    }

    updateLightbarVisuals(
      unit.rig,
      lightbarMode,
      unit.lightsActive,
      simTime,
      haloBoost,
      unit.lightPhaseOffset,
      unit.lightRateMult,
      unitLbAsset,
      {
        stage: unit.lightbarStage,
        takedownsOn: unit.takedownsOn,
        alleyOn: unit.alleyOn,
        advisorOn: unit.advisorOn,
      },
    );

    if (unit.damageSmokeTimer > 0 || unit.immobilized) {
      if (unit.damageSmokeTimer > 0) unit.damageSmokeTimer -= dt;
      unit.smokeAccum += dt;
      if (unit.smokeAccum >= 0.14) {
        unit.smokeAccum = 0;
        const hoodX = unit.pos.x + Math.sin(unit.yaw) * 1.7;
        const hoodZ = unit.pos.z + Math.cos(unit.yaw) * 1.7;
        vfx.spawnSmokePuff(hoodX, 1.05, hoodZ, 0.85, 0.42, 0.7, 2.2);
      }
    }

    const returnSpot = resolveStationReturnSpot(
      unit,
      units,
      bays,
      doorSpec,
      roadGraph,
      config,
      staticBvh,
      map,
    );
    const bayParkPos = returnSpot.parkPos;
    let crime = unit.targetCrimeId
      ? crimes.find((c) => c.id === unit.targetCrimeId)
      : undefined;
    let primarySuspect = crime ? resolveCrimePrimaryAssailant(crime, assailantsById) : undefined;
    if (crime?.hasLineOfSight) {
      unit.debugLosActive = true;
      unit.searchTimer = 0;
      unit.searchWaypoints = [];
      unit.searchIdx = 0;
      unit.searchCooldown = 0;
      unit.pursuitCanvassNodeId = null;
    }
    const crimeStillHasActiveThreat = Boolean(
      primarySuspect?.alive &&
        (primarySuspect.custodyState === 'free' || primarySuspect.custodyState === 'surrendering'),
    );

    // Clear crime combat assignment when threat ends; trigger post-incident scene investigation ONLY if verified scene nearby
    if (crime && !crimeStillHasActiveThreat) {
      if (crime.assignedUnitId === unit.id) {
        crime.assignedUnitId = null;
      }
      const wasDismounted = !unit.mounted;
      const clearedPos = crime.pos.clone();
      unit.targetCrimeId = null;
      unit.assignedCaseNumber = null;
      unit.assignedRole = null;
      clearRouteCommitState(unit);
      crime = undefined;
      primarySuspect = undefined;
      const fieldCrewNow = crew.filter(
        (o) => o.hp > 0 && o.boardingState === 'dismounted' && o.locationState === 'field',
      );
      if (wasDismounted && !unit.immobilized && fieldCrewNow.length > 0) {
        const hasPrisonerNow =
          unit.seats.some((s) => Boolean(s.occupantSuspectId)) ||
          assailants.some(
            (a) =>
              a.alive &&
              a.custodyState === 'cuffed' &&
              ((a.escortingOfficerId && unit.officerRefs.includes(a.escortingOfficerId)) ||
                (a.cuffedByOfficerId && unit.officerRefs.includes(a.cuffedByOfficerId))),
          );
        const sceneValid =
          !hasPrisonerNow &&
          hasVerifiedSceneToInvestigate(
            unit,
            clearedPos,
            fieldCrewNow,
            persistentWrecks,
            persistentCorpses,
            assailants,
          );
        if (sceneValid) {
          unit.sceneSecureTimer = Math.min(sceneSecureSec, 5.5);
          unit.investigateScenePos = clearedPos.clone();
          unit.investigateTimer = 8.0;
          unit.investigateIdx = 0;
          unit.investigateStopDwell = 0;
          unit.investigateStallTimer = 0;
          const wps: THREE.Vector3[] = [];
          for (let k = 0; k < 3; k++) {
            const ang = k * 2.1 + unit.yaw;
            const rad = 2.4 + k * 1.25;
            const wx = clearedPos.x + Math.cos(ang) * rad;
            const wz = clearedPos.z + Math.sin(ang) * rad;
            const walkPos = footNav?.findNearestWalkablePos(wx, wz, 5) ?? new THREE.Vector3(wx, 0, wz);
            wps.push(walkPos);
          }
          unit.investigateWaypoints = wps;
        } else {
          clearInvestigateScene(unit);
          unit.sceneSecureTimer = 0;
        }
      }
      const activePatrolCount = units.filter(
        (u) =>
          u.id !== unit.id &&
          u.vehicleClass === 0 &&
          !u.isHeavyUnit &&
          !u.targetCrimeId &&
          (u.patrolTimer ?? 0) > 0 &&
          u.status !== UnitStatus.AtStation,
      ).length;
      if (
        patrolEnabled &&
        !unit.isHeavyUnit &&
        unit.vehicleClass === 0 &&
        unit.pos.x > apronThresholdX &&
        activePatrolCount < maxPatrolCars &&
        (unit.patrolTimer ?? 0) <= 0
      ) {
        unit.patrolTimer = defaultPatrolSec;
        unit.patrolTargetNodeId = null;
      } else {
        unit.patrolTimer = 0;
      }
    }

    // Clear stale investigation state whenever no verified scene exists or unit has mounted/immobile
    if (unit.investigateScenePos) {
      const livingFieldNow = crew.filter(
        (o) => o.hp > 0 && o.boardingState === 'dismounted' && o.locationState === 'field',
      );
      if (
        crime ||
        unit.mounted ||
        unit.immobilized ||
        !hasVerifiedSceneToInvestigate(
          unit,
          unit.investigateScenePos,
          livingFieldNow,
          persistentWrecks,
          persistentCorpses,
          assailants,
        )
      ) {
        clearInvestigateScene(unit);
        if (!unit.freeRoam) unit.sceneSecureTimer = 0;
      }
    }

    // Dead crew outside vehicles settle cleanly to dead_flat
    for (const off of crew) {
      if (off.hp <= 0 && off.boardingState !== 'seated' && off.locationState !== 'in_precinct') {
        if (off.ragdoll.active) {
          stepRagdollPhysics(off.ragdoll, off.pos, off.rig, staticBvh, world, dt);
        } else {
          off.pos.y = getSurfaceHeight(off.pos.x, off.pos.z, world) + 0.16;
          off.rig.root.position.copy(off.pos);
          off.rig.root.rotation.set(Math.PI * 0.5, off.yaw, 0);
          stepHumanoidAnim(off.rig, off.anim, 'dead_flat', { snap: true, dt });
        }
      }
    }

    // Evaluate highest-priority goal cleanly every frame with low-urgency hysteresis
    const prevGoal = unit.activeGoal;
    let evalResult = evaluateUnitGoal(
      unit,
      crew,
      officersById,
      crime,
      primarySuspect,
      bayParkPos,
      units,
      assailants,
      persistentWrecks,
      persistentCorpses,
      apronThresholdX,
      config,
    );
    const isEmergencyGoal = (g: PoliceUnitGoalId): boolean =>
      g === 'IMMOBILIZED_HOLD' ||
      g === 'RETREAT_TO_STATION' ||
      g === 'ESCORT_PRISONER' ||
      g === 'TRANSPORT_PRISONER' ||
      g === 'PURSUE_VEHICLE';
    if (
      evalResult.goal !== prevGoal &&
      unit.goalHoldTimer > 0 &&
      !isEmergencyGoal(evalResult.goal) &&
      !(crime?.hasLineOfSight && (evalResult.goal === 'ENGAGE_ON_FOOT' || evalResult.goal === 'ARREST_SUSPECT')) &&
      (((prevGoal === 'PATROL_STREETS' || prevGoal === 'RETURN_TO_STATION') &&
        (evalResult.goal === 'PATROL_STREETS' || evalResult.goal === 'RETURN_TO_STATION')) ||
        (prevGoal === 'SEARCH_AREA' && (evalResult.goal === 'RESPOND_TO_CALL' || evalResult.goal === 'ENGAGE_ON_FOOT')) ||
        ((prevGoal === 'ENGAGE_ON_FOOT' || prevGoal === 'ARREST_SUSPECT') &&
          (evalResult.goal === 'MOUNT_CREW' || evalResult.goal === 'RESPOND_TO_CALL')))
    ) {
      evalResult = { goal: prevGoal, reason: unit.goalReason };
    }
    if (evalResult.goal !== prevGoal) {
      unit.goalHoldTimer = 1.4;
      unit.stalledGoalTimer = 0;

      // Clear transient states from departed goals so goals never stay wedged
      if (prevGoal === 'INVESTIGATE_SCENE') {
        clearInvestigateScene(unit);
        if (!unit.freeRoam) unit.sceneSecureTimer = 0;
      }
      if (prevGoal === 'SEARCH_AREA') {
        clearAreaSearch(unit);
      }
      if (prevGoal === 'MOUNT_CREW') {
        unit.mountTimer = 0;
        for (const off of crew) {
          off.walkBoardTimer = 0;
          off.boardTimer = 0;
          if (off.boardingState === 'entering') {
            off.boardingState = 'dismounted';
            off.mountPhase = 'walk';
          }
        }
      }
      if (evalResult.goal === 'STATION_STANDBY') {
        clearInvestigateScene(unit);
        clearAreaSearch(unit);
        clearRouteCommitState(unit);
        unit.sceneSecureTimer = 0;
        unit.patrolPauseTimer = 0;
      }
    } else if (
      (evalResult.goal === 'MOUNT_CREW' && unit.mountTimer > 4.5) ||
      (Math.abs(unit.speed) < 0.45 &&
        (evalResult.goal === 'RESPOND_TO_CALL' ||
          evalResult.goal === 'PURSUE_VEHICLE' ||
          evalResult.goal === 'PATROL_STREETS' ||
          evalResult.goal === 'RETURN_TO_STATION' ||
          evalResult.goal === 'RETREAT_TO_STATION' ||
          evalResult.goal === 'TRANSPORT_PRISONER'))
    ) {
      unit.stalledGoalTimer = (unit.stalledGoalTimer ?? 0) + dt;
    } else {
      unit.stalledGoalTimer = 0;
    }
    const { goal, reason } = evalResult;
    unit.activeGoal = goal;
    unit.goalReason = reason;

    const syncMountedSeats = () => {
      for (const seat of unit.seats) {
        if (seat.occupantOfficerId) {
          const occupant = officersById.get(seat.occupantOfficerId);
          if (occupant && occupant.boardingState === 'seated') {
            applyOfficerSeatedPose(occupant, unit, seat, dt);
          }
        }
        if (seat.occupantSuspectId) {
          const pris = assailantsById.get(seat.occupantSuspectId);
          if (pris && pris.alive && pris.custodyState === 'in_cruiser') {
            applyPrisonerSeatedPose(pris, unit, seat, dt);
          } else {
            seat.occupantSuspectId = null;
          }
        }
      }
      updateVehicleHinges(unit, dt);
    };

    // --- Goal 1: IMMOBILIZED_HOLD ---
    if (goal === 'IMMOBILIZED_HOLD') {
      const yawState = { yaw: unit.yaw, speed: unit.speed };
      stepVehicleDynamics(
        unit.pos,
        yawState,
        unit.dyn,
        unit.rig.bodyGroup,
        {
          targetSpeed: 0,
          desiredYaw: unit.yaw,
          maxAccel: 0,
          maxBrake: 12.0,
          maxSteerRate: 0.4,
          lateralGrip: 8.5,
          mass: unit.mass,
        },
        dt,
      );
      unit.yaw = yawState.yaw;
      unit.speed = yawState.speed;
      unit.rig.bodyGroup.rotation.z = THREE.MathUtils.damp(
        unit.rig.bodyGroup.rotation.z,
        unit.immobilizeTilt,
        6,
        dt,
      );
      unit.pos.y = THREE.MathUtils.damp(
        unit.pos.y,
        getSurfaceHeight(unit.pos.x, unit.pos.z, world, unit.pos.y),
        12,
        dt,
      );

      if (unit.mounted && unit.speed < 1.3 && crime && primarySuspect?.alive) {
        dismountUnit(unit, officersById, cowardiceLevel, staticBvh, config, rng, false, map);
      } else {
        for (const off of crew) {
          if (off.boardingState !== 'dismounted' || !off.rig.root.visible) continue;
          if (off.ragdoll.active) {
            stepRagdollPhysics(off.ragdoll, off.pos, off.rig, staticBvh, world, dt);
          }
        }
      }
      unit.rig.root.position.copy(unit.pos);
      unit.rig.root.rotation.y = unit.yaw;
      syncMountedSeats();
      continue;
    }

    // --- Goal 3: DEPLOY_SPIKES (while dismounted or positioning) ---
    if (goal === 'DEPLOY_SPIKES' && !unit.mounted) {
      unit.speed = 0;
      unit.dyn.vx = 0;
      unit.dyn.vz = 0;
      unit.rig.bodyGroup.rotation.x = THREE.MathUtils.damp(unit.rig.bodyGroup.rotation.x, 0, 8, dt);
      unit.rig.bodyGroup.rotation.z = THREE.MathUtils.damp(unit.rig.bodyGroup.rotation.z, 0, 8, dt);
      for (const off of crew) {
        if (off.boardingState === 'dismounted' && off.ragdoll.active) {
          stepRagdollPhysics(off.ragdoll, off.pos, off.rig, staticBvh, world, dt);
        }
      }
      unit.rig.root.position.copy(unit.pos);
      unit.rig.root.rotation.y = unit.yaw;
      syncMountedSeats();
      continue;
    }

    // --- Immobilized / Dismounted Foot Retreat to Precinct ---
    if (goal === 'RETREAT_TO_STATION' && (!unit.mounted || unit.immobilized)) {
      const yawState = { yaw: unit.yaw, speed: unit.speed };
      const brakedSpd = stepVehicleDynamics(
        unit.pos,
        yawState,
        unit.dyn,
        unit.rig.bodyGroup,
        {
          targetSpeed: 0,
          desiredYaw: unit.yaw,
          maxAccel: 0,
          maxBrake: 12.0,
          maxSteerRate: 0.4,
          lateralGrip: 8.5,
          mass: unit.mass,
        },
        dt,
      );
      unit.yaw = yawState.yaw;
      unit.speed = brakedSpd;

      crew.forEach((off, idx) => {
        if (off.hp <= 0 || off.locationState === 'in_precinct') return;
        if (off.boardingState !== 'dismounted' || off.occupiedUnitId !== null) {
          ejectOfficerFromSeat(off, unit, staticBvh, world);
        }
        if (off.ragdoll.active) {
          stepRagdollPhysics(off.ragdoll, off.pos, off.rig, staticBvh, world, dt);
          off.ragdoll.recoverTimer -= dt * 1.4;
          if (off.ragdoll.recoverTimer <= 0) {
            off.ragdoll.active = false;
            off.hp = Math.max(off.hp, 35);
          } else {
            return;
          }
        }
        stepOfficerMoraleAndCowardice(off, 1.5, dt);
        off.activeGoal = 'RETREAT_TO_STATION';
        const targetX = doorSpec.x + 0.35;
        const targetZ = doorSpec.z + (idx % 2 === 0 ? -0.35 : 0.35);
        const dist = Math.hypot(targetX - off.pos.x, targetZ - off.pos.z);
        if (dist < 1.85) {
          off.locationState = 'in_precinct';
          off.rig.root.visible = false;
          off.hp = off.maxHp;
          off.armor = off.maxArmor;
          off.ammo = config.weapons[off.weaponKind].magSize;
          off.morale = 100;
          off.cowardiceState = 'steady';
          off.underFireTimer = 0;
          off.velX = 0;
          off.velZ = 0;
          off.footNav.path = [];
          return;
        }
        stepOfficerFootMove(
          off,
          targetX,
          targetZ,
          5.6,
          staticBvh,
          footNav,
          allVehicles,
          humanProxies,
          world,
          dt,
          {
            roadCostScale: 0.75,
            ignoreVehicleId: off.pos.distanceToSquared(unit.pos) < 5.0 ? unit.id : null,
            animMode: 'sprint',
          },
        );
      });

      unit.rig.root.position.copy(unit.pos);
      unit.rig.root.rotation.y = unit.yaw;
      syncMountedSeats();
      continue;
    }

    // --- Goal 4/Emergent Foot Goals: ENGAGE_ON_FOOT | ARREST_SUSPECT | ESCORT_PRISONER | SEARCH_AREA | INVESTIGATE_SCENE | MANUAL_FOOT_PATROL ---
    if (
      goal === 'ENGAGE_ON_FOOT' ||
      goal === 'ARREST_SUSPECT' ||
      goal === 'ESCORT_PRISONER' ||
      goal === 'SEARCH_AREA' ||
      goal === 'INVESTIGATE_SCENE' ||
      goal === 'MANUAL_FOOT_PATROL'
    ) {
      const anyCrewStillInVehicle = crew.some(
        (o) => o.hp > 0 && o.boardingState !== 'dismounted' && o.locationState !== 'in_precinct',
      );
      if (unit.mounted || anyCrewStillInVehicle) {
        dismountUnit(
          unit,
          officersById,
          cowardiceLevel,
          staticBvh,
          config,
          rng,
          goal === 'MANUAL_FOOT_PATROL',
          map,
        );
      }

      if (unit.status === UnitStatus.Dismounting) {
        unit.speed = 0;
        unit.dyn.vx = 0;
        unit.dyn.vz = 0;
        unit.dismountTimer += dt;
        const p = THREE.MathUtils.clamp(unit.dismountTimer / 0.72, 0, 1);
        const ease = p * p * (3 - 2 * p);

        const targetTilt = Math.sin(p * Math.PI) * 0.038;
        unit.rig.bodyGroup.rotation.z = THREE.MathUtils.damp(
          unit.rig.bodyGroup.rotation.z,
          targetTilt,
          10,
          dt,
        );

        crew.forEach((off, idx) => {
          if (off.hp <= 0 || off.locationState === 'in_precinct') return;
          const seat = unit.seats[idx];
          const sideSign = idx % 2 === 0 ? 1 : -1;
          if (seat) {
            seat.doorOpenTimer = Math.max(seat.doorOpenTimer, 0.35);
            const fromW = seatOffsetToWorld(unit, seat.localOffset, new THREE.Vector3());
            const toW = seatOffsetToWorld(unit, seat.exitOffset, new THREE.Vector3());
            off.pos.lerpVectors(fromW, toW, ease);
          } else {
            const rightX = Math.cos(unit.yaw);
            const rightZ = -Math.sin(unit.yaw);
            const fwdX = Math.sin(unit.yaw);
            const fwdZ = Math.cos(unit.yaw);
            const lat = THREE.MathUtils.lerp(0.92, 1.56, ease) * sideSign;
            const fwd = THREE.MathUtils.lerp(0.25, 0.35, ease);
            off.pos.set(
              unit.pos.x + rightX * lat + fwdX * fwd,
              0,
              unit.pos.z + rightZ * lat + fwdZ * fwd,
            );
          }
          staticBvh.resolveCircle(off.pos, 0.45);
          off.pos.y = getSurfaceHeight(off.pos.x, off.pos.z, world);

          off.yaw =
            unit.yaw + sideSign * THREE.MathUtils.lerp(Math.PI * 0.48, 0.25, ease);
          off.walkPhase += dt * 9.5;
          stepHumanoidAnim(off.rig, off.anim, 'dismounting', {
            phase: off.walkPhase,
            torsoScaleY: getSeatedTorsoScaleY(unit.vehicleKind),
            hipY: Math.max(0.44, (seat?.localOffset.y ?? 0.62) - 0.06),
            dt,
          });
          off.rig.root.position.copy(off.pos);
          off.rig.root.rotation.set(0, off.yaw, 0);
        });

        if (p >= 1) {
          unit.status = UnitStatus.Engaging;
        }
        unit.rig.root.position.copy(unit.pos);
        unit.rig.root.rotation.y = unit.yaw;
        syncMountedSeats();
        continue;
      }

      unit.status = UnitStatus.Engaging;
      unit.speed = 0;
      unit.dyn.vx = 0;
      unit.dyn.vz = 0;
      unit.rig.bodyGroup.rotation.x = THREE.MathUtils.damp(unit.rig.bodyGroup.rotation.x, 0, 8, dt);
      unit.rig.bodyGroup.rotation.z = THREE.MathUtils.damp(unit.rig.bodyGroup.rotation.z, 0, 8, dt);

      // --- Escort Prisoner Goal ---
      if (goal === 'ESCORT_PRISONER') {
        const crewIds = new Set(crew.map((o) => o.id));
        const prisoner = assailants.find(
          (a) =>
            a.alive &&
            a.custodyState === 'cuffed' &&
            ((a.escortingOfficerId && crewIds.has(a.escortingOfficerId)) ||
              (a.cuffedByOfficerId && crewIds.has(a.cuffedByOfficerId)) ||
              (crime && a.crimeId === crime.id)),
        );
        const escort =
          (prisoner?.escortingOfficerId ? officersById.get(prisoner.escortingOfficerId) : undefined) ??
          livingCrew.find((o) => o.boardingState === 'dismounted' && !o.ragdoll.active);

        if (prisoner && escort) {
          prisoner.escortingOfficerId = escort.id;
          escort.escortingSuspectId = prisoner.id;
          escort.activeGoal = 'ESCORT_PRISONER';

          const prisonerSeat = !unit.immobilized ? findBestPrisonerSeat(unit) : undefined;
          const distToStationDoor = Math.hypot(doorSpec.x - escort.pos.x, doorSpec.z - escort.pos.z);
          const walkToStation = distToStationDoor < 44 || unit.immobilized || !prisonerSeat;
          const destWorld = walkToStation
            ? new THREE.Vector3(doorSpec.x + 0.4, doorSpec.y, doorSpec.z)
            : resolveAccessibleDoorWorld(
                unit,
                prisonerSeat,
                prisonerSeat && prisonerSeat.localOffset.x >= 0 ? 1 : -1,
                escort.pos,
                staticBvh,
                allVehicles,
                world,
              );

          const dDest = stepOfficerFootMove(
            escort,
            destWorld.x,
            destWorld.z,
            2.45,
            staticBvh,
            footNav,
            allVehicles,
            humanProxies,
            world,
            dt,
            {
              roadCostScale: 0.75,
              ignoreVehicleId: !walkToStation ? unit.id : null,
              ignoreSolidVehicleId: !walkToStation && escort.pos.distanceTo(destWorld) < 2.5 ? unit.id : null,
              ignorePartnerId: prisoner.id,
              animMode: 'walk',
            },
          );

          // Prisoner follows 1.15m behind escort officer
          const trailX = escort.pos.x - Math.sin(escort.yaw) * 1.15;
          const trailZ = escort.pos.z - Math.cos(escort.yaw) * 1.15;
          const pDx = trailX - prisoner.pos.x;
          const pDz = trailZ - prisoner.pos.z;
          const pDist = Math.hypot(pDx, pDz);
          if (pDist > 0.15) {
            const pSpd = Math.min(2.6, pDist * 4.0);
            prisoner.pos.x += (pDx / pDist) * pSpd * dt;
            prisoner.pos.z += (pDz / pDist) * pSpd * dt;
            staticBvh.resolveCircle(prisoner.pos, 0.42);
            prisoner.pos.y = getSurfaceHeight(prisoner.pos.x, prisoner.pos.z, world);
            prisoner.yaw = Math.atan2(escort.pos.x - prisoner.pos.x, escort.pos.z - prisoner.pos.z);
            prisoner.walkPhase += dt * pSpd * 3.8;
            stepHumanoidAnim(prisoner.rig, prisoner.anim, 'cuffed_walk', {
              phase: prisoner.walkPhase,
              dt,
            });
          } else {
            stepHumanoidAnim(prisoner.rig, prisoner.anim, 'cuffed_idle', { dt });
          }
          prisoner.rig.root.position.copy(prisoner.pos);
          prisoner.rig.root.rotation.set(0, prisoner.yaw, 0);

          if (dDest < (walkToStation ? 2.2 : 1.95)) {
            if (walkToStation) {
              prisoner.custodyState = 'booked';
              prisoner.escortingOfficerId = null;
              prisoner.rig.root.visible = false;
              escort.escortingSuspectId = null;
              unit.targetCrimeId = null;
              unit.assignedCaseNumber = null;
              onPrisonerBooked?.(prisoner, unit);
              simEventLog.info('dispatch', `${unit.callsign} booked prisoner at precinct`, prisoner.wantedReason);
            } else if (assignPrisonerToUnitSeat(prisoner, unit)) {
              escort.escortingSuspectId = null;
              simEventLog.info('dispatch', `${unit.callsign} secured suspect in rear compartment`, prisoner.wantedReason);
            }
          }
        }
        // Keep partner officer guarding nearby while escort works
        for (const off of crew) {
          if (off.hp <= 0 || off.boardingState !== 'dismounted' || off === escort) continue;
          stepOfficerFootMove(off, off.pos.x, off.pos.z, 0, staticBvh, footNav, allVehicles, humanProxies, world, dt, {
            animMode: 'idle_look',
          });
        }
        unit.rig.root.position.copy(unit.pos);
        unit.rig.root.rotation.y = unit.yaw;
        syncMountedSeats();
        continue;
      }

      // --- On-Foot Area Search Goal ---
      if (goal === 'SEARCH_AREA' && crime) {
        unit.searchTimer = (unit.searchTimer ?? 0) + dt;
        const searchCenter = crime.everSpotted ? crime.predictedPos : crime.reportedPos;
        if (unit.searchWaypoints.length === 0) {
          const wps: THREE.Vector3[] = [];
          for (let k = 0; k < 4; k++) {
            const ang = k * (Math.PI * 0.5) + unit.yaw;
            const sx = searchCenter.x + Math.cos(ang) * (6 + k * 2.5);
            const sz = searchCenter.z + Math.sin(ang) * (6 + k * 2.5);
            wps.push(footNav?.findNearestWalkablePos(sx, sz, 6) ?? new THREE.Vector3(sx, 0, sz));
          }
          unit.searchWaypoints = wps;
          unit.searchIdx = 0;
        }
        const wp = unit.searchWaypoints[unit.searchIdx % unit.searchWaypoints.length] ?? searchCenter;
        crew.forEach((off, idx) => {
          if (off.hp <= 0 || off.boardingState !== 'dismounted') return;
          off.activeGoal = 'SEARCH_AREA';
          const ox = wp.x + (idx % 2 === 0 ? 1.8 : -1.8);
          const oz = wp.z + (idx % 2 === 0 ? -1.4 : 1.4);
          const dWp = stepOfficerFootMove(off, ox, oz, 2.75, staticBvh, footNav, allVehicles, humanProxies, world, dt, {
            roadCostScale: 0.7,
            animMode: 'walk',
            upperMode: 'search_scan',
            upperWeight: 0.85,
          });
          if (idx === 0 && dWp < 1.65) {
            unit.searchIdx = (unit.searchIdx + 1) % unit.searchWaypoints.length;
          }
        });
        if (unit.searchTimer >= 15.0) {
          unit.searchTimer = 0;
          unit.searchWaypoints = [];
          unit.searchIdx = 0;
          unit.searchCooldown = 9.0;
        }
        unit.rig.root.position.copy(unit.pos);
        unit.rig.root.rotation.y = unit.yaw;
        syncMountedSeats();
        continue;
      }

      // --- Post-Incident Scene Investigation Goal ---
      if (goal === 'INVESTIGATE_SCENE' && unit.investigateScenePos) {
        const wps =
          unit.investigateWaypoints.length > 0
            ? unit.investigateWaypoints
            : [unit.investigateScenePos];
        const safeIdx = Math.min(unit.investigateIdx, wps.length - 1);
        const wp = wps[safeIdx] ?? unit.investigateScenePos;
        const activeDismounted = crew.filter(
          (o) => o.hp > 0 && o.boardingState === 'dismounted' && o.locationState === 'field',
        );
        if (activeDismounted.length === 0) {
          clearInvestigateScene(unit);
          unit.sceneSecureTimer = 0;
        } else {
          let leadAtStop = false;
          let leadBlocked = true;
          activeDismounted.forEach((off, idx) => {
            off.activeGoal = 'INVESTIGATE_SCENE';
            if (off.rig.muzzleFlash) off.rig.muzzleFlash.visible = false;
            const ox = wp.x + (idx % 2 === 0 ? 1.25 : -1.25);
            const oz = wp.z + (idx % 2 === 0 ? -0.9 : 0.9);
            const dWp = Math.hypot(ox - off.pos.x, oz - off.pos.z);
            if (dWp < 1.6) {
              if (idx === 0) {
                leadAtStop = true;
                leadBlocked = false;
              }
              const clip: HumanoidAnimMode =
                idx % 2 === 0
                  ? (unit.investigateStopDwell ?? 0) < 0.95
                    ? 'examine_ground'
                    : 'investigate_sweep'
                  : 'inspect_notepad';
              stepOfficerFootMove(off, off.pos.x, off.pos.z, 0, staticBvh, footNav, allVehicles, humanProxies, world, dt, {
                animMode: clip,
              });
            } else {
              if (idx === 0) {
                const spdSq = off.velX * off.velX + off.velZ * off.velZ;
                leadBlocked = spdSq < 0.12 && off.footNav.stuckTimer > 1.0;
              }
              stepOfficerFootMove(off, ox, oz, 2.35, staticBvh, footNav, allVehicles, humanProxies, world, dt, {
                roadCostScale: 0.8,
                animMode: 'walk',
                upperMode: 'investigate_sweep',
                upperWeight: 0.65,
              });
            }
          });

          if (leadAtStop) {
            unit.investigateStopDwell = (unit.investigateStopDwell ?? 0) + dt;
            unit.investigateStallTimer = 0;
          } else if (leadBlocked) {
            unit.investigateStallTimer = (unit.investigateStallTimer ?? 0) + dt;
          }

          if (
            (unit.investigateStopDwell ?? 0) >= 1.9 ||
            (unit.investigateStallTimer ?? 0) >= 3.2
          ) {
            unit.investigateStopDwell = 0;
            unit.investigateStallTimer = 0;
            unit.investigateIdx += 1;
            if (unit.investigateIdx >= wps.length) {
              // All investigation stops inspected cleanly -> complete & clear goal
              clearInvestigateScene(unit);
              unit.sceneSecureTimer = 0;
            }
          }
        }
        unit.rig.root.position.copy(unit.pos);
        unit.rig.root.rotation.y = unit.yaw;
        syncMountedSeats();
        continue;
      }

      if (goal === 'MANUAL_FOOT_PATROL' && crew[0]) {
        const nearbyFoot = crimes.find((c) => {
          const p = resolveCrimePrimaryAssailant(c, assailantsById);
          if (!p?.alive || c.inVehiclePursuit) return false;
          if (p.custodyState !== 'free' && p.custodyState !== 'surrendering') return false;
          const spot = c.hasLineOfSight
            ? p.pos
            : c.everSpotted
            ? c.predictedPos
            : c.reportedPos;
          return spot.distanceToSquared(crew[0].pos) < 48 * 48;
        });
        if (nearbyFoot) {
          unit.targetCrimeId = nearbyFoot.id;
          unit.assignedCaseNumber = nearbyFoot.caseNumber;
          unit.patrolPauseTimer = 0;
          unit.sceneSecureTimer = 0;
          if (!nearbyFoot.assignedUnitId) nearbyFoot.assignedUnitId = unit.id;
          crime = nearbyFoot;
          primarySuspect = resolveCrimePrimaryAssailant(nearbyFoot, assailantsById);
        }
      }

      // Engage crime suspect or nearest standalone foot assailant if within range and LoS
      let combatTarget =
        crime &&
        primarySuspect?.alive &&
        (primarySuspect.custodyState === 'free' || primarySuspect.custodyState === 'surrendering') &&
        !crime.inVehiclePursuit
          ? primarySuspect
          : undefined;
      if (!combatTarget && crew[0]) {
        combatTarget = assailants.find(
          (a) =>
            a.alive &&
            (a.custodyState === 'free' || a.custodyState === 'surrendering') &&
            !a.inVehicle &&
            a.crimeId === null &&
            a.pos.distanceToSquared(crew[0].pos) < 40 * 40 &&
            staticBvh.raycastSegment(crew[0].pos.x, crew[0].pos.z, a.pos.x, a.pos.z).clear,
        );
      }

      if (combatTarget) {
        const knownTargetPos =
          crime && !crime.hasLineOfSight
            ? crime.everSpotted
              ? crime.predictedPos
              : crime.reportedPos
            : undefined;
        let activeCombatants = 0;
        let fleeingCount = 0;
        crew.forEach((off, idx) => {
          if (off.boardingState !== 'dismounted') return;
          combat.updateOfficerCombat(
            off,
            idx,
            combatTarget!,
            unit.pos,
            cowardiceLevel,
            staticBvh,
            pedestrians,
            audio,
            dt,
            knownTargetPos,
            footNav,
            allVehicles,
            (arrested) => {
              simEventLog.info(
                'dispatch',
                `${unit.callsign} handcuffed suspect (${arrested.wantedReason})`,
                `Wanted ★${arrested.wantedLevel}`,
              );
            },
          );
          if (off.hp > 0 && off.cowardiceState !== 'fleeing') activeCombatants++;
          if (off.hp > 0 && off.cowardiceState === 'fleeing') fleeingCount++;
        });
        if (activeCombatants === 0 || (crew.length > 0 && fleeingCount >= crew.length)) {
          if (crime && crime.assignedUnitId === unit.id) {
            crime.assignedUnitId = null;
          }
          unit.targetCrimeId = null;
          unit.assignedCaseNumber = null;
          unit.assignedRole = null;
          unit.retreatingToStation = fleeingCount > 0;
          crew.forEach((o) => {
            o.assignedCrimeId = null;
          });
          beginMounting(unit, crew, fleeingCount > 0);
        }
      } else {
        crew.forEach((off, idx) => {
          if (off.boardingState === 'dismounted') {
            if (off.hp > 0) stepOfficerMoraleAndCowardice(off, 6.5, dt);
            updateOfficerSideQuestsAndPatrol(
              off,
              idx,
              unit,
              pedestrians,
              pedsById,
              persistentWrecks,
              allVehicles,
              humanProxies,
              staticBvh,
              footNav,
              world,
              rng,
              dt,
            );
          }
        });
      }

      unit.rig.root.position.copy(unit.pos);
      unit.rig.root.rotation.y = unit.yaw;
      syncMountedSeats();
      continue;
    }

    // --- Goal 2 / Goal 8: MOUNT_CREW ---
    if (goal === 'MOUNT_CREW') {
      clearInvestigateScene(unit);
      if (!unit.freeRoam) unit.sceneSecureTimer = 0;

      const isPanicRetreat =
        Boolean(unit.retreatingToStation) ||
        unit.status === UnitStatus.Retreating ||
        crew.some((o) => o.hp > 0 && o.cowardiceState === 'fleeing');
      if (
        prevGoal !== 'MOUNT_CREW' ||
        (unit.status !== UnitStatus.Mounting && unit.status !== UnitStatus.Retreating)
      ) {
        beginMounting(unit, crew, isPanicRetreat);
      } else if (isPanicRetreat) {
        unit.retreatingToStation = true;
        unit.status = UnitStatus.Retreating;
      }
      unit.speed = 0;
      unit.dyn.vx = 0;
      unit.dyn.vz = 0;
      unit.mountTimer += dt;
      let allBack = true;
      let boardingRollPulse = 0;

      const claimedSeatSlots = new Set<number>();
      for (const s of unit.seats) {
        if (s.occupantOfficerId || s.occupantSuspectId) claimedSeatSlots.add(s.slotIndex);
      }

      crew.forEach((off, idx) => {
        if (off.hp <= 0 || off.locationState === 'in_precinct' || off.locationState === 'entering_precinct') return;
        if (off.boardingState === 'seated') return;
        if (off.locationState === 'exiting_precinct' || off.mountPhase === 'walk') {
          stepOfficerMoraleAndCowardice(off, isPanicRetreat ? 1.0 : 5.5, dt);
        }

        if (off.ragdoll.active) {
          stepRagdollPhysics(off.ragdoll, off.pos, off.rig, staticBvh, world, dt);
          off.ragdoll.recoverTimer -= dt * (unit.mountTimer > 1.8 ? 2.2 : 1.15);
          if (off.ragdoll.recoverTimer <= 0 || unit.mountTimer > 8.5) {
            const prevPitch = off.rig.root.rotation.x || Math.PI * 0.44;
            off.ragdoll.active = false;
            off.hp = Math.max(off.hp, 40);
            off.velX = 0;
            off.velZ = 0;
            off.pos.y = getSurfaceHeight(off.pos.x, off.pos.z, world);
            off.rig.root.position.copy(off.pos);
            off.rig.root.rotation.set(prevPitch, off.yaw, 0);
            beginRagdollRecoveryAnim(off.anim, prevPitch);
            stepHumanoidAnim(off.rig, off.anim, 'ragdoll_recover', { dt });
          } else {
            allBack = false;
            return;
          }
        }

        let targetSeat =
          off.targetSeatIndex !== null
            ? unit.seats.find(
                (s) =>
                  s.slotIndex === off.targetSeatIndex &&
                  s.capabilities.allowOfficer &&
                  isSeatEmpty(s) &&
                  !claimedSeatSlots.has(s.slotIndex),
              )
            : undefined;
        if (!targetSeat) {
          targetSeat =
            unit.seats.find(
              (s) =>
                s.capabilities.canDrive &&
                s.capabilities.allowOfficer &&
                isSeatEmpty(s) &&
                !claimedSeatSlots.has(s.slotIndex),
            ) ??
            unit.seats.find(
              (s) =>
                s.capabilities.allowOfficer &&
                isSeatEmpty(s) &&
                !claimedSeatSlots.has(s.slotIndex),
            );
        }

        // If all officer seats are already occupied/claimed by other crew, do not hang MOUNT_CREW on excess crew
        if (!targetSeat) {
          off.mountPhase = 'walk';
          off.boardTimer = 0;
          off.walkBoardTimer = 0;
          off.boardingState = 'dismounted';
          const nearDoor = Math.hypot(off.pos.x - doorSpec.x, off.pos.z - doorSpec.z) < 34;
          if (nearDoor) {
            off.locationState = 'entering_precinct';
          }
          return;
        }

        claimedSeatSlots.add(targetSeat.slotIndex);
        off.targetSeatIndex = targetSeat.slotIndex;
        const seat = targetSeat;
        const sideSign = seat.localOffset.x >= 0 ? 1 : -1;
        const doorWorld = resolveAccessibleDoorWorld(
          unit,
          seat,
          sideSign,
          off.pos,
          staticBvh,
          allVehicles,
          world,
        );

        // Hard anti-softlock failsafe: if boarding drags past 13.5s, directly seat reachable crew so cruisers never deadlock
        if (unit.mountTimer > 13.5) {
          off.ammo = config.weapons[off.weaponKind].magSize;
          off.reloadTimer = 0;
          off.roamTarget = null;
          off.locationState = 'field';
          off.walkBoardTimer = 0;
          off.boardTimer = 0;
          off.velX = 0;
          off.velZ = 0;
          assignOfficerToUnitSeat(off, unit, seat.slotIndex);
          return;
        }

        if (off.mountPhase === 'boarding') {
          allBack = false;
          off.boardingState = 'entering';
          seat.doorOpenTimer = Math.max(seat.doorOpenTimer, 0.55);
          off.boardTimer += dt;
          const b = THREE.MathUtils.clamp(off.boardTimer / 0.42, 0, 1);
          const cabinPos = seatOffsetToWorld(unit, seat.localOffset, new THREE.Vector3());

          off.pos.x = THREE.MathUtils.lerp(off.pos.x, cabinPos.x, Math.min(1, dt * 8.5));
          off.pos.z = THREE.MathUtils.lerp(off.pos.z, cabinPos.z, Math.min(1, dt * 8.5));
          off.pos.y = getSurfaceHeight(off.pos.x, off.pos.z, world);
          off.yaw = unit.yaw;
          stepHumanoidAnim(off.rig, off.anim, 'boarding', {
            phase: off.walkPhase,
            torsoScaleY: getSeatedTorsoScaleY(unit.vehicleKind),
            hipY: Math.max(0.44, seat.localOffset.y - 0.06),
            dt,
          });
          off.rig.root.position.copy(off.pos);
          off.rig.root.rotation.set(0, off.yaw, 0);

          boardingRollPulse += Math.sin(b * Math.PI) * 0.03 * sideSign;

          if (b >= 1 || off.boardTimer > 1.6) {
            off.ammo = config.weapons[off.weaponKind].magSize;
            off.reloadTimer = 0;
            off.roamTarget = null;
            off.locationState = 'field';
            off.walkBoardTimer = 0;
            off.boardTimer = 0;
            off.velX = 0;
            off.velZ = 0;
            if (!assignOfficerToUnitSeat(off, unit, seat.slotIndex)) {
              off.mountPhase = 'walk';
              off.boardingState = 'dismounted';
            }
          }
          return;
        }

        off.walkBoardTimer = (off.walkBoardTimer ?? 0) + dt;
        const distToDoor = Math.hypot(doorWorld.x - off.pos.x, doorWorld.z - off.pos.z);
        const mountStalled =
          off.walkBoardTimer > 8.5 ||
          (unit.mountTimer > 11.0 && off.locationState !== 'exiting_precinct') ||
          unit.mountTimer > 13.0 ||
          (unit.stalledGoalTimer ?? 0) > 7.5;
        const enterRadius = off.walkBoardTimer > 4.5 || unit.mountTimer > 8.0 ? 2.4 : 1.25;
        const approach = computeDoorApproachTarget(
          off.pos,
          doorWorld,
          unit.pos,
          unit.yaw,
          unit.halfW,
          unit.halfL,
        );
        const partnerOff = crew.find((c) => c.id !== off.id);

        if (off.rig.muzzleFlash) off.rig.muzzleFlash.visible = false;

        if (distToDoor > enterRadius && !mountStalled) {
          allBack = false;
          const isUrgent = Boolean(crime) || isPanicRetreat || off.locationState === 'exiting_precinct';
          const spd = isUrgent ? 6.2 : 4.6;
          const ignoreDoorCars =
            approach.ignoreTargetVehicle || off.walkBoardTimer > 4.5 || unit.mountTimer > 8.0;
          stepOfficerFootMove(
            off,
            approach.targetX,
            approach.targetZ,
            spd,
            staticBvh,
            footNav,
            allVehicles,
            humanProxies,
            world,
            dt,
            {
              roadCostScale: 0.6,
              ignoreVehicleId: ignoreDoorCars ? unit.id : null,
              ignoreSolidVehicleId: distToDoor < 1.6 || ignoreDoorCars ? unit.id : null,
              ignorePartnerId: distToDoor < 3.5 && partnerOff ? partnerOff.id : null,
              animMode: isUrgent ? 'sprint' : 'run',
            },
          );
        } else {
          allBack = false;
          if (mountStalled && distToDoor > 4.5) {
            off.pos.set(doorWorld.x, getSurfaceHeight(doorWorld.x, doorWorld.z, world), doorWorld.z);
            off.rig.root.position.copy(off.pos);
          }
          off.mountPhase = 'boarding';
          off.boardTimer = 0;
          off.walkBoardTimer = 0;
          off.velX = 0;
          off.velZ = 0;
          seat.doorOpenTimer = 0.75;
        }
      });

      if (!allBack) {
        unit.mounted = false;
      }

      unit.rig.bodyGroup.rotation.z = THREE.MathUtils.damp(
        unit.rig.bodyGroup.rotation.z,
        boardingRollPulse,
        10,
        dt,
      );

      if (allBack) {
        unit.mounted = true;
        unit.freeRoam = false;
        unit.mountTimer = 0;
        unit.stalledGoalTimer = 0;
        unit.mountCooldown = 1.8;
        crew.forEach((off) => {
          if (off.hp <= 0 || off.locationState === 'in_precinct' || off.locationState === 'entering_precinct') return;
          off.ragdoll.active = false;
          off.ammo = config.weapons[off.weaponKind].magSize;
          off.reloadTimer = 0;
          off.roamTarget = null;
          off.locationState = 'field';
          off.walkBoardTimer = 0;
          off.boardTimer = 0;
          if (off.boardingState !== 'seated') {
            assignOfficerToUnitSeat(off, unit, off.targetSeatIndex ?? undefined);
          }
        });
        ensureDriverSeatOccupied(unit, officersById);

        if (isPanicRetreat) {
          routeUnitToStation(unit, true, roadGraph, config, staticBvh, map, units);
        } else if (unit.seats.some((s) => Boolean(s.occupantSuspectId))) {
          routeUnitToStation(unit, false, roadGraph, config, staticBvh, map, units);
          unit.status = UnitStatus.Returning;
          unit.activeGoal = 'TRANSPORT_PRISONER';
        } else if (crime && primarySuspect?.alive) {
          unit.status = crime.inVehiclePursuit ? UnitStatus.Pursuing : UnitStatus.Responding;
          unit.lightsActive = true;
          unit.sirensActive = crime.inVehiclePursuit || crime.urgency >= 42;
          unit.waypoints = [];
          unit.waypointIndex = 0;
          unit.repathTimer = 0;
        } else {
          unit.targetCrimeId = null;
          unit.assignedCaseNumber = null;
          unit.assignedRole = null;
          unit.pursuitRole = 'direct';

          const eligibleCrime = unit.isHeavyUnit
            ? crimes.find(
                (c) =>
                  Boolean(resolveCrimePrimaryAssailant(c, assailantsById)?.alive) &&
                  !c.assignedUnitId &&
                  (c.urgency >= 65 || c.inVehiclePursuit),
              )
            : crimes.find(
                (c) =>
                  Boolean(resolveCrimePrimaryAssailant(c, assailantsById)?.alive) &&
                  !c.assignedUnitId,
              );

          unit.status = UnitStatus.Returning;
          let reassigned = false;
          if (eligibleCrime) {
            reassigned = dispatchNearestUnit(
              eligibleCrime,
              units,
              officersById,
              roadGraph,
              config,
              drivingMode,
              audio,
              false,
              unit.isHeavyUnit,
              unit.id,
              staticBvh,
              map,
            );
          }
          if (!reassigned) {
            const alreadyNearBay = bayParkPos
              ? Math.hypot(unit.pos.x - bayParkPos[0], unit.pos.z - bayParkPos[2]) < 5.5
              : false;
            if (
              patrolEnabled &&
              !unit.isHeavyUnit &&
              unit.vehicleClass === 0 &&
              (unit.patrolTimer ?? 0) > 0
            ) {
              unit.status = UnitStatus.Returning;
              unit.lightsActive = false;
              unit.sirensActive = false;
              unit.waypoints = [];
              unit.waypointIndex = 0;
            } else if (alreadyNearBay) {
              if (
                patrolEnabled &&
                !unit.isHeavyUnit &&
                unit.vehicleClass === 0 &&
                !unit.manualHoldMounted
              ) {
                unit.patrolTimer = 65;
                unit.status = UnitStatus.Returning;
                unit.lightsActive = false;
                unit.sirensActive = false;
                unit.waypoints = [];
                unit.waypointIndex = 0;
              } else {
                unit.patrolTimer = 0;
                unit.manualHoldMounted = true;
                unit.status = UnitStatus.AtStation;
                unit.mounted = true;
                unit.lightsActive = false;
                unit.sirensActive = false;
              }
            } else {
              unit.patrolTimer = 0;
              routeUnitToStation(unit, false, roadGraph, config, staticBvh, map, units);
            }
          }
        }
      }

      unit.rig.root.position.copy(unit.pos);
      unit.rig.root.rotation.y = unit.yaw;
      syncMountedSeats();
      continue;
    }

    // --- Goal 10: STATION_STANDBY ---
    if (goal === 'STATION_STANDBY') {
      // Natural free parking: preserve current parked position & angle without snapping!
      unit.status = UnitStatus.AtStation;
      unit.speed = 0;
      unit.dyn.vx = 0;
      unit.dyn.vz = 0;
      unit.dyn.omega = 0;
      unit.lightsActive = false;
      unit.sirensActive = false;
      unit.patrolTimer = 0;
      unit.patrolTargetNodeId = null;
      unit.bayApproachTimer = 0;
      unit.bayBlockedTimer = 0;
      unit.waypoints = [];
      unit.waypointIndex = 0;

      // Guarantee living crew disembark vehicle & walk into precinctDoors on arrival
      // unless crew was explicitly mounted/held ready in vehicle at bay
      if (!unit.manualHoldMounted && (unit.mountCooldown ?? 0) <= 0) {
        crew.forEach((off) => {
          if (off.hp <= 0) return;
          if (off.boardingState !== 'dismounted' || off.occupiedUnitId !== null) {
            ejectOfficerFromSeat(off, unit, staticBvh, world);
            off.locationState = 'entering_precinct';
            off.mountPhase = 'walk';
            off.boardTimer = 0;
            off.footNav.path = [];
          }
        });
        unit.mounted = false;
      } else {
        unit.mounted = crew.some((o) => o.boardingState === 'seated');
      }

      // Route dismounted entering_precinct crew around parked cruisers cleanly into precinctDoors
      crew.forEach((off, idx) => {
        if (off.hp <= 0 || off.boardingState !== 'dismounted') return;
        if (off.locationState === 'in_precinct') {
          off.rig.root.visible = false;
          return;
        }
        if (off.locationState === 'field' || off.locationState === 'exiting_precinct') {
          off.locationState = 'entering_precinct';
          off.boardTimer = 0;
          off.footNav.path = [];
        }
        if (off.locationState === 'entering_precinct') {
          off.boardTimer += dt;
          const targetX = doorSpec.x + 0.35;
          const targetZ = doorSpec.z + (idx % 2 === 0 ? -0.35 : 0.35);
          const dist = Math.hypot(targetX - off.pos.x, targetZ - off.pos.z);
          if (dist < 1.45 || off.boardTimer > 11.0) {
            off.locationState = 'in_precinct';
            off.rig.root.visible = false;
            off.hp = off.maxHp;
            off.armor = off.maxArmor;
            off.ammo = config.weapons[off.weaponKind].magSize;
            off.morale = 100;
            off.cowardiceState = 'steady';
            off.underFireTimer = 0;
            off.ragdoll.active = false;
            off.mountPhase = 'walk';
            off.boardTimer = 0;
            off.walkBoardTimer = 0;
            off.velX = 0;
            off.velZ = 0;
            off.footNav.path = [];
            return;
          }
          stepOfficerFootMove(
            off,
            targetX,
            targetZ,
            2.65,
            staticBvh,
            footNav,
            allVehicles,
            humanProxies,
            world,
            dt,
            {
              roadCostScale: 0.9,
              ignoreVehicleId: off.pos.distanceToSquared(unit.pos) < 3.2 ? unit.id : null,
              animMode: 'walk',
            },
          );
        }
      });

      unit.rig.root.position.copy(unit.pos);
      unit.rig.root.rotation.y = unit.yaw;
      syncMountedSeats();
      continue;
    }

    // --- Driving Goals: RETREAT_TO_STATION | TRANSPORT_PRISONER | PURSUE_VEHICLE | RESPOND_TO_CALL | PATROL_STREETS | RETURN_TO_STATION | DEPLOY_SPIKES (mounted) ---
    if (!hasActiveDriver(unit, officersById)) {
      ensureDriverSeatOccupied(unit, officersById);
    }
    const unitHasDriver = hasActiveDriver(unit, officersById);
    if (!unitHasDriver) {
      const distToDoorNoDriver = Math.hypot(unit.pos.x - doorSpec.x, unit.pos.z - doorSpec.z);
      const distToBayNoDriver = Math.hypot(unit.pos.x - bayParkPos[0], unit.pos.z - bayParkPos[2]);
      if (
        goal === 'TRANSPORT_PRISONER' &&
        unit.pos.x <= apronThresholdX + 1.5 &&
        (distToDoorNoDriver < 12.0 || distToBayNoDriver < 5.0)
      ) {
        const escortOff = livingCrew[0];
        if (escortOff) {
          if (
            escortOff.locationState === 'in_precinct' ||
            escortOff.locationState === 'entering_precinct'
          ) {
            escortOff.locationState = 'field';
            escortOff.boardingState = 'dismounted';
            escortOff.pos.set(doorSpec.x + 0.55, doorSpec.y, doorSpec.z);
            escortOff.rig.root.position.copy(escortOff.pos);
            escortOff.rig.root.visible = true;
          }
          for (const seat of unit.seats) {
            if (!seat.occupantSuspectId) continue;
            const pris = assailantsById.get(seat.occupantSuspectId);
            if (pris && pris.alive) {
              ejectPrisonerFromSeat(pris, unit, staticBvh, world);
              pris.escortingOfficerId = escortOff.id;
              escortOff.escortingSuspectId = pris.id;
            } else {
              seat.occupantSuspectId = null;
            }
          }
          unit.mounted = false;
          unit.status = UnitStatus.Engaging;
          unit.activeGoal = 'ESCORT_PRISONER';
          unit.goalReason = 'Precinct officer unloading prisoner for booking';
        }
      }
      const yawState = { yaw: unit.yaw, speed: unit.speed };
      const brakedSpd = stepVehicleDynamics(
        unit.pos,
        yawState,
        unit.dyn,
        unit.rig.bodyGroup,
        {
          targetSpeed: 0,
          desiredYaw: unit.yaw,
          maxAccel: 0,
          maxBrake: 12.0,
          maxSteerRate: 0.4,
          lateralGrip: 8.5,
          mass: unit.mass,
        },
        dt,
      );
      unit.yaw = yawState.yaw;
      unit.speed = brakedSpd;
      unit.rig.root.position.copy(unit.pos);
      unit.rig.root.rotation.y = unit.yaw;
      syncMountedSeats();
      continue;
    }

    if (goal === 'RETREAT_TO_STATION' && unit.status !== UnitStatus.Retreating) {
      unit.bayApproachTimer = 0;
      unit.bayBlockedTimer = 0;
      routeUnitToStation(unit, true, roadGraph, config, staticBvh, map, units);
      simEventLog.warn('dispatch', `${unit.callsign} retreating to station`, reason);
    } else if (
      goal === 'TRANSPORT_PRISONER' &&
      (unit.status !== UnitStatus.Returning || prevGoal !== 'TRANSPORT_PRISONER')
    ) {
      unit.bayApproachTimer = 0;
      unit.bayBlockedTimer = 0;
      routeUnitToStation(unit, false, roadGraph, config, staticBvh, map, units);
      unit.lightsActive = true;
      unit.sirensActive = false;
      unit.activeGoal = 'TRANSPORT_PRISONER';
      unit.goalReason = 'Transporting prisoner in rear compartment to precinct';
    } else if (
      goal === 'RETURN_TO_STATION' &&
      (unit.status !== UnitStatus.Returning || prevGoal !== 'RETURN_TO_STATION')
    ) {
      unit.bayApproachTimer = 0;
      unit.bayBlockedTimer = 0;
      routeUnitToStation(unit, false, roadGraph, config, staticBvh, map, units);
    } else if (goal === 'PURSUE_VEHICLE') {
      unit.status = UnitStatus.Pursuing;
    } else if (goal === 'RESPOND_TO_CALL' && unit.status !== UnitStatus.Responding) {
      unit.status = UnitStatus.Responding;
      unit.repathTimer = 0;
    } else if (goal === 'PATROL_STREETS') {
      unit.status = UnitStatus.Returning;
      unit.lightsActive = false;
      unit.sirensActive = false;
      unit.patrolTimer = Math.max(0, (unit.patrolTimer ?? defaultPatrolSec) - dt);
      // Spontaneous curb pull-over for neighborhood foot beat near calm sidewalks
      if (
        unit.pos.x > apronThresholdX + 12 &&
        (unit.patrolTimer ?? 0) > 12 &&
        Math.abs(unit.speed) < 11.5 &&
        unit.goalHoldTimer <= 0 &&
        rng() < footBeatChance * dt &&
        crimes.length === 0
      ) {
        unit.patrolPauseTimer = 10.5 + rng() * 5.0;
        dismountUnit(unit, officersById, cowardiceLevel, staticBvh, config, rng, true, map);
        unit.activeGoal = 'MANUAL_FOOT_PATROL';
        unit.goalReason = 'Curb stop — walking neighborhood beat';
        unit.rig.root.position.copy(unit.pos);
        unit.rig.root.rotation.y = unit.yaw;
        syncMountedSeats();
        continue;
      }
      if (
        (unit.waypointIndex >= unit.waypoints.length || unit.waypoints.length === 0) &&
        roadGraph.nodes.length > 0
      ) {
        const [patrolApronExitX] = roadGraph.stationExitPoint;
        const onApron = unit.pos.x <= apronThresholdX;
        const patrolExitZ = onApron
          ? resolveClearApronExitZ(unit.pos, patrolApronExitX, bayParkPos[2], doorSpec.z, staticBvh, unit.halfW)
          : bayParkPos[2];
        const planX = onApron ? patrolApronExitX + 4 : unit.pos.x;
        const planZ = onApron ? patrolExitZ : unit.pos.z;
        const planYaw = onApron ? Math.PI * 0.5 : unit.yaw;
        const planY = onApron ? world.surfaceHeights.road : unit.pos.y;
        const entry = roadGraph.findNearestRoadEntryPoint(planX, planZ, staticBvh, planY);
        const fwdX = Math.sin(planYaw);
        const fwdZ = Math.cos(planYaw);
        const nearbyRadiusNodes = roadGraph.nodes.filter(
          (n) =>
            n.id !== entry.nearestNode.id &&
            n.id !== unit.patrolTargetNodeId &&
            Math.hypot(n.x - doorSpec.x, n.z - doorSpec.z) <= maxPatrolRadius &&
            Math.hypot(n.x - unit.pos.x, n.z - unit.pos.z) > 28,
        );
        const allDistNodes =
          nearbyRadiusNodes.length > 0
            ? nearbyRadiusNodes
            : roadGraph.nodes.filter(
                (n) =>
                  n.id !== entry.nearestNode.id &&
                  Math.hypot(n.x - unit.pos.x, n.z - unit.pos.z) > 28,
              );
        const aheadCandidates = allDistNodes.filter((n) => {
          const dx = n.x - planX;
          const dz = n.z - planZ;
          const d = Math.hypot(dx, dz) || 1;
          return (dx * fwdX + dz * fwdZ) / d > 0.1;
        });
        const candidates = aheadCandidates.length > 0 ? aheadCandidates : allDistNodes;
        const pick =
          candidates.length > 0
            ? candidates[Math.floor(rng() * candidates.length)]
            : roadGraph.nodes[Math.floor(rng() * roadGraph.nodes.length)];
        if (pick) {
          unit.patrolTargetNodeId = pick.id;
          const opt = roadGraph.findOptimalNodePath(planX, planZ, planYaw, pick.id, staticBvh, planY);
          unit.routeNodeIds = opt.nodePath.map((n) => n.id);
          const wps: THREE.Vector3[] = [];
          if (onApron) {
            wps.push(
              new THREE.Vector3(patrolApronExitX, world.surfaceHeights.apron, patrolExitZ),
            );
          } else if (unit.pos.distanceToSquared(opt.entry.point) > 7.5 * 7.5) {
            wps.push(opt.entry.point);
          }
          const planStart = new THREE.Vector3(planX, planY, planZ);
          wps.push(
            ...roadGraph.buildLaneWaypoints(
              opt.nodePath,
              undefined,
              false,
              unit.laneIndex ?? ((unit.bayIndex ?? 0) % 2),
              planStart,
            ),
          );
          pruneLeadingWaypoints(unit.pos, unit.yaw, wps, staticBvh);
          pruneBacktrackSpikes(wps, staticBvh);
          unit.waypoints = wps;
          unit.waypointIndex = 0;
        }
      }
    }

    const isPursuit = goal === 'PURSUE_VEHICLE';
    const isSpikeIntercept = goal === 'DEPLOY_SPIKES';
    const isRetreat = goal === 'RETREAT_TO_STATION';
    const isPatrol = goal === 'PATROL_STREETS';

    const rawUrgency = crime ? crime.urgency / 100 : isRetreat ? 0.75 : isPatrol ? 0.25 : 0.42;
    const urgencyNorm = THREE.MathUtils.clamp(
      isAggro && crime ? Math.max(rawUrgency, 0.78) + 0.14 : rawUrgency,
      0.24,
      1.0,
    );
    const recklessness = THREE.MathUtils.clamp(
      isPursuit || isAggro ? Math.max(0.75, urgencyNorm) : isPatrol ? 0 : (urgencyNorm - 0.34) / 0.66,
      0,
      1,
    );

    if (crime && (goal === 'RESPOND_TO_CALL' || goal === 'PURSUE_VEHICLE')) {
      unit.lightsActive = true;
      unit.sirensActive =
        urgencyNorm >= 0.42 || isAggro || unit.impatience >= 0.48;
    }

    unit.laneChangeCooldown = Math.max(0, (unit.laneChangeCooldown ?? 0) - dt);

    const lastCallWp = unit.waypoints[unit.waypoints.length - 1];
    const callTargetRef = crime
      ? crime.hasLineOfSight
        ? crime.inVehiclePursuit
          ? crime.vehiclePos
          : crime.roadPullOverPos
        : crime.everSpotted
        ? crime.predictedPos
        : crime.reportedPos
      : null;
    const callTargetShifted = Boolean(
      goal === 'RESPOND_TO_CALL' &&
        callTargetRef &&
        lastCallWp &&
        lastCallWp.distanceToSquared(callTargetRef) > 10 * 10,
    );
    if (
      (isPursuit ||
        (goal === 'RESPOND_TO_CALL' &&
          (unit.waypointIndex >= unit.waypoints.length ||
            unit.stallCount > 0 ||
            callTargetShifted))) &&
      crime &&
      primarySuspect?.alive
    ) {
      unit.repathTimer -= dt;
      const routeExhausted = unit.waypointIndex >= unit.waypoints.length || unit.waypoints.length === 0;
      const hasStalled = unit.stallCount > 0;
      if (unit.repathTimer <= 0 || routeExhausted || hasStalled) {
        const rawTargetPos = crime.hasLineOfSight
          ? crime.inVehiclePursuit
            ? crime.vehiclePos
            : crime.roadPullOverPos
          : crime.everSpotted
          ? crime.predictedPos
          : crime.reportedPos;
        const unitRoleIdx = crime.assignedUnitIds.indexOf(unit.id);
        const respondShift =
          !crime.inVehiclePursuit && unitRoleIdx > 0
            ? (unitRoleIdx % 2 === 1 ? 1 : -1) * Math.min(3, Math.ceil(unitRoleIdx * 0.5)) * 6.8
            : 0;
        const safeTarget = resolveSafeDriveTarget(
          rawTargetPos,
          crime,
          roadGraph,
          staticBvh,
          unit.halfW,
          unit.halfL,
          respondShift,
          crime.roadPullOverYaw,
        );
        const targetPos = safeTarget.spot;
        const dSq = unit.pos.distanceToSquared(targetPos);
        const distNow = Math.sqrt(dSq);
        unit.repathTimer = isPursuit ? (dSq < 24 * 24 ? 0.55 : 0.85) : 1.45;
        const unitLaneIdx = unit.laneIndex ?? ((unit.bayIndex ?? 0) % 2);
        const lostSightInPursuit =
          isPursuit &&
          crime.inVehiclePursuit &&
          !crime.hasLineOfSight &&
          unit.pos.x > apronThresholdX &&
          (unit.pursuitCanvassNodeId !== null && unit.pursuitCanvassNodeId !== undefined ||
            dSq < 18 * 18 ||
            routeExhausted);

        if (lostSightInPursuit) {
          const needNewCanvass =
            routeExhausted ||
            unit.stallCount > 0 ||
            unit.pursuitCanvassNodeId == null;
          if (needNewCanvass) {
            const canvass = pickPursuitCanvassTarget(
              unit,
              crime,
              roadGraph,
              staticBvh,
              unitLaneIdx,
              recklessness > 0.35,
              rng,
            );
            if (canvass) {
              unit.pursuitCanvassNodeId = canvass.targetNodeId;
              unit.waypoints = canvass.waypoints;
              unit.waypointIndex = 0;
              unit.routeNodeIds = canvass.routeNodeIds;
              unit.plannedStops = [canvass.waypoints[canvass.waypoints.length - 1]?.clone()].filter(
                (v): v is THREE.Vector3 => Boolean(v),
              );
              unit.lastDetourMode = 'direct';
              unit.targetCommitTimer = 1.6;
              unit.repathTimer = 1.5;
            }
          } else {
            unit.repathTimer = 1.0;
          }
        } else {
          if (crime.hasLineOfSight) {
            unit.pursuitCanvassNodeId = null;
          }

          // Respect target-commit timeout while rolling cleanly on an active road route so targets do not thrash
          const fwdXNow = Math.sin(unit.yaw);
          const fwdZNow = Math.cos(unit.yaw);
          const toTargetDot =
            distNow > 1.5
              ? ((targetPos.x - unit.pos.x) * fwdXNow + (targetPos.z - unit.pos.z) * fwdZNow) / distNow
              : 1;
          const commitLocked =
            (unit.targetCommitTimer ?? 0) > 0 &&
            !routeExhausted &&
            !hasStalled &&
            unit.reverseTimer <= 0 &&
            Math.abs(unit.speed) > 3.5 &&
            !(dSq < 22 * 22 && toTargetDot > 0.45 && crime.hasLineOfSight);

          if (commitLocked) {
            // Smoothly adjust trailing point only if target remains on the committed street corridor
            const lastWp = unit.waypoints[unit.waypoints.length - 1];
            if (lastWp && lastWp.distanceToSquared(targetPos) < 12 * 12) {
              lastWp.copy(targetPos);
            }
            unit.repathTimer = 0.55;
          } else if (
            crime.inVehiclePursuit &&
            crime.hasLineOfSight &&
            dSq < 18 * 18 &&
            toTargetDot > 0.68 &&
            unit.stallCount === 0 &&
            unit.pos.x > apronThresholdX &&
            staticBvh.sweepCorridor(
              unit.pos.x,
              unit.pos.z,
              crime.vehiclePos.x - unit.pos.x,
              crime.vehiclePos.z - unit.pos.z,
              Math.max(0.1, distNow),
              unit.halfW + 0.65,
              0.35,
            ).clear
          ) {
            let leadDist = distNow < 6.5 ? 0 : Math.min(5.0, distNow * 0.22);
            if (leadDist > 0.2) {
              const cFwdX = Math.sin(crime.vehicleYaw);
              const cFwdZ = Math.cos(crime.vehicleYaw);
              const leadSweep = staticBvh.sweepCorridor(
                crime.vehiclePos.x,
                crime.vehiclePos.z,
                cFwdX,
                cFwdZ,
                leadDist + unit.halfL,
                unit.halfW + 0.5,
                0.35,
              );
              if (!leadSweep.clear) {
                leadDist = Math.max(0, leadSweep.t * (leadDist + unit.halfL) - unit.halfL);
              }
            }
            const leadX = crime.vehiclePos.x + Math.sin(crime.vehicleYaw) * leadDist;
            const leadZ = crime.vehiclePos.z + Math.cos(crime.vehicleYaw) * leadDist;
            const leadDirectClear =
              leadDist < 0.2 ||
              staticBvh.sweepCorridor(
                unit.pos.x,
                unit.pos.z,
                leadX - unit.pos.x,
                leadZ - unit.pos.z,
                Math.max(0.1, Math.hypot(leadX - unit.pos.x, leadZ - unit.pos.z)),
                unit.halfW + 0.55,
                0.35,
              ).clear;
            const finalChasePt = leadDirectClear
              ? new THREE.Vector3(leadX, crime.vehiclePos.y, leadZ)
              : crime.vehiclePos.clone();
            unit.waypoints = [finalChasePt.clone()];
            unit.waypointIndex = 0;
            unit.routeNodeIds = [];
            unit.committedTargetPos = finalChasePt;
            unit.plannedStops = [finalChasePt.clone()];
            unit.lastDetourMode = 'direct';
          } else if (
            dSq < 16 * 16 &&
            (toTargetDot > 0.68 || Math.abs(unit.speed) <= 2.4) &&
            unit.stallCount === 0 &&
            unit.pos.x > apronThresholdX &&
            staticBvh.sweepCorridor(
              unit.pos.x,
              unit.pos.z,
              targetPos.x - unit.pos.x,
              targetPos.z - unit.pos.z,
              Math.max(0.1, distNow),
              unit.halfW + 0.65,
              0.35,
            ).clear
          ) {
            // Close-range unobstructed final approach (only if target is ahead or speed is low)
            unit.waypoints = [targetPos.clone()];
            unit.waypointIndex = 0;
            unit.routeNodeIds = [];
            unit.committedTargetPos = targetPos.clone();
            unit.plannedStops = [targetPos.clone()];
            unit.lastDetourMode = 'direct';
          } else {
            // Road-network & path-ahead detour manipulation
            const prefixWps: THREE.Vector3[] = [];
            const [apronExitX] = roadGraph.stationExitPoint;
            const onApronRepath = unit.pos.x <= apronThresholdX - 2;
            const exitZ = onApronRepath
              ? resolveClearApronExitZ(unit.pos, apronExitX, bayParkPos[2], doorSpec.z, staticBvh, unit.halfW)
              : bayParkPos[2];
            if (onApronRepath) {
              prefixWps.push(
                new THREE.Vector3(apronExitX, world.surfaceHeights.apron, exitZ),
              );
            }
            const segA =
              crime.inVehiclePursuit && crime.hasLineOfSight && crime.vehicleNodeId !== crime.vehicleNextNodeId
                ? crime.vehicleNodeId
                : safeTarget.segA;
            const segB =
              crime.inVehiclePursuit && crime.hasLineOfSight && crime.vehicleNodeId !== crime.vehicleNextNodeId
                ? crime.vehicleNextNodeId
                : safeTarget.segB;

            let roadWps: THREE.Vector3[] = [];
            let newRouteNodeIds: number[] = [];
            let detourStops: THREE.Vector3[] = [targetPos.clone()];
            let detourMode: 'direct' | 'splice_ahead' | 'full_repath' = 'full_repath';

            if (onApronRepath) {
              const segRoute = roadGraph.planSegmentTargetRoute({
                startX: apronExitX + 4,
                startZ: exitZ,
                startYaw: Math.PI * 0.5,
                nodeAId: segA,
                nodeBId: segB,
                finalSpot: targetPos,
                aggressive: recklessness > 0.35,
                laneIndex: unitLaneIdx,
                staticBvh,
                hintY: world.surfaceHeights.road,
              });
              roadWps = segRoute.waypoints;
              newRouteNodeIds = segRoute.routeNodeIds;
            } else {
              const detourRoute = roadGraph.planForwardDetourRoute({
                pos: unit.pos,
                yaw: unit.yaw,
                speed: unit.speed,
                currentWaypoints: unit.waypoints,
                waypointIndex: unit.waypointIndex,
                currentRouteNodeIds: unit.routeNodeIds ?? [],
                nodeAId: segA,
                nodeBId: segB,
                finalSpot: targetPos,
                aggressive: recklessness > 0.35,
                laneIndex: unitLaneIdx,
                staticBvh,
                hintY: unit.pos.y,
                stallCount: unit.stallCount,
              });
              if (
                detourRoute.mode !== 'splice_ahead' &&
                unit.pos.distanceToSquared(detourRoute.entry.point) > 7.5 * 7.5
              ) {
                prefixWps.push(detourRoute.entry.point);
              }
              roadWps = detourRoute.waypoints;
              newRouteNodeIds = detourRoute.routeNodeIds;
              detourStops = detourRoute.stops;
              detourMode = detourRoute.mode;
            }

            let safeEndUpdate = false;
            if (
              unit.stallCount === 0 &&
              unit.reverseTimer <= 0 &&
              (unit.postReverseTimer ?? 0) <= 0 &&
              unit.waypoints.length >= 2 &&
              unit.waypointIndex < unit.waypoints.length &&
              areNodePathsEqual(unit.routeNodeIds, newRouteNodeIds) &&
              unit.waypoints[unit.waypoints.length - 1].distanceToSquared(targetPos) < 9 * 9
            ) {
              const curLast = unit.waypoints[unit.waypoints.length - 1];
              let prevRef = unit.waypoints[unit.waypoints.length - 2];
              if (
                prevRef.distanceToSquared(curLast) < 1.5 * 1.5 &&
                unit.waypoints.length >= 3
              ) {
                prevRef = unit.waypoints[unit.waypoints.length - 3];
              }
              const segAx = curLast.x - prevRef.x;
              const segAz = curLast.z - prevRef.z;
              const nextAx = targetPos.x - prevRef.x;
              const nextAz = targetPos.z - prevRef.z;
              const segAlen = Math.hypot(segAx, segAz);
              const nextAlen = Math.hypot(nextAx, nextAz);
              if (
                segAlen >= 1.5 &&
                nextAlen >= 1.5 &&
                (segAx * nextAx + segAz * nextAz) / (segAlen * nextAlen) > 0.35
              ) {
                safeEndUpdate = true;
              }
            }
            if (safeEndUpdate) {
              unit.waypoints[unit.waypoints.length - 1].copy(targetPos);
              unit.committedTargetPos = targetPos.clone();
            } else {
              const wps = [...prefixWps, ...roadWps];
              pruneLeadingWaypoints(unit.pos, unit.yaw, wps, staticBvh);
              pruneBacktrackSpikes(wps, staticBvh);
              while (wps.length >= 2) {
                const w0 = wps[0];
                const w1 = wps[1];
                const l0 = Math.hypot(w0.x - unit.pos.x, w0.z - unit.pos.z);
                const l1 = Math.hypot(w1.x - unit.pos.x, w1.z - unit.pos.z);
                const clr0 = l0 < 0.25 || staticBvh.sweepCorridor(unit.pos.x, unit.pos.z, (w0.x - unit.pos.x) / l0, (w0.z - unit.pos.z) / l0, l0, unit.halfW + 0.2, 0.3).clear;
                const clr1 = l1 < 0.25 || staticBvh.sweepCorridor(unit.pos.x, unit.pos.z, (w1.x - unit.pos.x) / l1, (w1.z - unit.pos.z) / l1, l1, unit.halfW + 0.2, 0.3).clear;
                if (!clr0 && clr1) {
                  wps.shift();
                } else {
                  break;
                }
              }
              unit.waypoints = wps;
              unit.waypointIndex = 0;
              unit.routeNodeIds = newRouteNodeIds;
              unit.committedTargetPos = targetPos.clone();
              unit.committedTargetSegA = segA;
              unit.committedTargetSegB = segB;
              unit.plannedStops = detourStops;
              unit.lastDetourMode = detourMode;
              if (detourMode === 'splice_ahead') {
                unit.targetCommitTimer = 2.8;
                unit.repathTimer = Math.max(unit.repathTimer, 1.65);
              } else if (!unit.targetCommitTimer || unit.targetCommitTimer <= 0) {
                unit.targetCommitTimer = 1.6;
              }
            }
          }
        }
      }
    }

    const chassis = config.vehicles.chassis[unit.vehicleKind] ?? config.vehicles.chassis['sedan'];
    const urgencyCruise = isPatrol
      ? defaultPatrolSpeed
      : THREE.MathUtils.lerp(11.5, 24.6, urgencyNorm);
    const baseCruise = (isRetreat ? 17.5 : urgencyCruise) * chassis.chassisScale;
    const maxCruise =
      isPursuit || isSpikeIntercept
        ? Math.max(baseCruise, THREE.MathUtils.lerp(19.0, 25.8, urgencyNorm) * chassis.chassisScale)
        : baseCruise;
    const maxAccel =
      THREE.MathUtils.lerp(
        5.8,
        11.8,
        Math.max(urgencyNorm, isPursuit || isSpikeIntercept ? 0.78 : 0),
      ) * chassis.chassisScale;
    const maxBrake = 12.6;
    const maxSteerRate =
      THREE.MathUtils.lerp(
        1.85,
        2.85,
        Math.max(urgencyNorm, isPursuit || isSpikeIntercept ? 0.74 : 0),
      ) * chassis.maxSteerScale;

    const finishStationArrival = () => {
      // Natural free parking: preserve current parked pos, yaw, body tilt & part damage
      unit.speed = 0;
      unit.dyn.vx = 0;
      unit.dyn.vz = 0;
      unit.dyn.omega = 0;
      unit.lateralOffset = 0;
      unit.avoidanceSteer = 0;
      unit.stuckTimer = 0;
      unit.impatience = 0;
      unit.reverseTimer = 0;
      unit.stallCount = 0;
      unit.reverseElapsed = 0;
      unit.reverseProgressTimer = 0;
      unit.postReverseTimer = 0;
      unit.bayApproachTimer = 0;
      unit.retreatingToStation = false;
      unit.assignedCaseNumber = null;
      unit.assignedRole = null;
      unit.pursuitRole = 'direct';
      unit.lightsActive = false;
      unit.sirensActive = false;
      unit.freeRoam = false;
      unit.mountTimer = 0;
      unit.dismountTimer = 0;

      // Unload any seated prisoner cleanly at station apron so an officer escorts them inside to booking
      let unloadedPrisoner = false;
      for (const seat of unit.seats) {
        if (!seat.occupantSuspectId) continue;
        const pris = assailantsById.get(seat.occupantSuspectId);
        if (pris && pris.alive) {
          ejectPrisonerFromSeat(pris, unit, staticBvh, world);
          const escortOff = livingCrew[0];
          if (escortOff) {
            if (escortOff.occupiedUnitId === unit.id) {
              ejectOfficerFromSeat(escortOff, unit, staticBvh, world);
            }
            pris.escortingOfficerId = escortOff.id;
            escortOff.escortingSuspectId = pris.id;
            unit.mounted = false;
            unloadedPrisoner = true;
          }
        } else {
          seat.occupantSuspectId = null;
        }
      }
      if (unloadedPrisoner) {
        unit.retreatingToStation = false;
        for (const off of crew) {
          if (off.hp > 0) {
            off.morale = 100;
            off.cowardiceState = 'steady';
          }
        }
        unit.status = UnitStatus.Engaging;
        unit.activeGoal = 'ESCORT_PRISONER';
        unit.goalReason = 'Unloading prisoner at precinct apron for booking';
        return;
      }

      unit.status = UnitStatus.AtStation;
      unit.activeGoal = 'STATION_STANDBY';
      unit.goalReason = 'Parked at precinct bay — crew entering station';

      // Eject living crew at real parked doors and send them inside precinctDoors
      let anyLiving = false;
      crew.forEach((off, idx) => {
        if (off.hp <= 0) return;
        anyLiving = true;
        if (off.occupiedUnitId === unit.id && off.occupiedSeatIndex !== null) {
          const seat = unit.seats.find((s) => s.slotIndex === off.occupiedSeatIndex) ?? unit.seats[off.occupiedSeatIndex];
          if (seat) {
            if (seat.occupantOfficerId === off.id) seat.occupantOfficerId = null;
            seat.doorOpenTimer = 1.1;
            seatOffsetToWorld(unit, seat.exitOffset, off.pos);
          } else {
            off.pos.set(unit.pos.x + (idx % 2 === 0 ? 1.35 : -1.35), unit.pos.y, unit.pos.z);
          }
          staticBvh.resolveCircle(off.pos, 0.45);
          off.pos.y = getSurfaceHeight(off.pos.x, off.pos.z, world);
          unit.rig.root.parent?.add(off.rig.root);
          off.occupiedUnitId = null;
          off.occupiedSeatIndex = null;
          off.boardingState = 'dismounted';
          off.rig.root.visible = true;
        }
        off.locationState = 'entering_precinct';
        off.mountPhase = 'walk';
        off.boardTimer = 0;
        off.ragdoll.active = false;
        resetOfficerPose(off, off.yaw);
        off.rig.root.position.copy(off.pos);
      });
      if (anyLiving) {
        unit.mounted = false;
      }
    };

    const distToBay = Math.hypot(unit.pos.x - bayParkPos[0], unit.pos.z - bayParkPos[2]);
    const isReturningGoal =
      goal === 'RETURN_TO_STATION' ||
      goal === 'RETREAT_TO_STATION' ||
      goal === 'TRANSPORT_PRISONER';
    const bayOccupied = Boolean(
      units.some(
        (other) =>
          other.id !== unit.id &&
          (other.pos.x - bayParkPos[0]) ** 2 + (other.pos.z - bayParkPos[2]) ** 2 < 4.2 * 4.2,
      ),
    );
    if (isReturningGoal && bayOccupied && distToBay < 13.0 && unit.pos.x <= apronThresholdX + 1.5 && Math.abs(unit.speed) < 1.8) {
      unit.bayBlockedTimer = (unit.bayBlockedTimer ?? 0) + dt;
    } else {
      unit.bayBlockedTimer = 0;
    }

    if (isReturningGoal && unit.pos.x <= apronThresholdX + 6.0) {
      unit.bayApproachTimer = (unit.bayApproachTimer ?? 0) + dt;
    } else if (!isReturningGoal) {
      unit.bayApproachTimer = 0;
    }

    const distToDoor = Math.hypot(unit.pos.x - doorSpec.x, unit.pos.z - doorSpec.z);
    const shouldDockAtStation =
      isReturningGoal &&
      ((distToBay < 3.8 && Math.abs(unit.speed) < 1.6 && unit.waypointIndex >= Math.max(0, unit.waypoints.length - 1)) ||
        (goal === 'TRANSPORT_PRISONER' &&
          distToDoor < 10.5 &&
          unit.pos.x <= apronThresholdX + 1.5 &&
          Math.abs(unit.speed) < 2.2) ||
        (bayOccupied && distToBay < 13.0 && unit.pos.x <= apronThresholdX + 1.5 && (unit.bayBlockedTimer ?? 0) > 4.2 && Math.abs(unit.speed) < 1.6) ||
        ((unit.bayApproachTimer ?? 0) > 8.5 && unit.pos.x <= apronThresholdX + 4.0 && Math.abs(unit.speed) < 2.2) ||
        ((unit.stalledGoalTimer ?? 0) > 5.5 && (unit.pos.x <= apronThresholdX + 8.0 || distToBay < 18.0)));

    if (shouldDockAtStation) {
      finishStationArrival();
    } else {
      // Advance reached waypoints inline BEFORE steering & physics so dynamics never freeze on waypoint boundaries
      const fwdXNow = Math.sin(unit.yaw);
      const fwdZNow = Math.cos(unit.yaw);
      while (unit.waypointIndex < unit.waypoints.length) {
        const wpCheck = unit.waypoints[unit.waypointIndex];
        const dxCheck = wpCheck.x - unit.pos.x;
        const dzCheck = wpCheck.z - unit.pos.z;
        const distCheck = Math.hypot(dxCheck, dzCheck);
        const isFinalCheck = unit.waypointIndex === unit.waypoints.length - 1;
        const forwardDotCheck = dxCheck * fwdXNow + dzCheck * fwdZNow;
        const nextWpCheck = !isFinalCheck ? unit.waypoints[unit.waypointIndex + 1] : null;
        const nextWpDistCheck = nextWpCheck
          ? Math.hypot(nextWpCheck.x - unit.pos.x, nextWpCheck.z - unit.pos.z)
          : 0;
        const nextAheadCheck =
          nextWpCheck && nextWpDistCheck > 0.2
            ? ((nextWpCheck.x - unit.pos.x) * fwdXNow + (nextWpCheck.z - unit.pos.z) * fwdZNow) /
              nextWpDistCheck
            : -1;
        const passedBehindCheck =
          nextWpCheck &&
          distCheck < 28 &&
          forwardDotCheck < -0.22 * distCheck &&
          (nextAheadCheck > 0.15 ||
            (nextWpDistCheck > 0.2 &&
              staticBvh.sweepCorridor(
                unit.pos.x,
                unit.pos.z,
                nextWpCheck.x - unit.pos.x,
                nextWpCheck.z - unit.pos.z,
                nextWpDistCheck,
                unit.halfW + 0.45,
              ).clear));
        const missedFinalLoopTarget =
          isFinalCheck &&
          (goal === 'PATROL_STREETS' || (goal === 'PURSUE_VEHICLE' && !crime?.hasLineOfSight)) &&
          distCheck < 16 &&
          forwardDotCheck < -0.35 * distCheck;
        if (
          distCheck < (isFinalCheck ? 3.2 : 5.8) ||
          passedBehindCheck ||
          missedFinalLoopTarget ||
          (nextWpCheck &&
            distCheck < 10.5 &&
            forwardDotCheck < -0.15 * distCheck &&
            nextWpDistCheck > 0.2 &&
            staticBvh.sweepCorridor(
              unit.pos.x,
              unit.pos.z,
              nextWpCheck.x - unit.pos.x,
              nextWpCheck.z - unit.pos.z,
              nextWpDistCheck,
              unit.halfW + 0.45,
            ).clear)
        ) {
          unit.waypointIndex++;
        } else {
          break;
        }
      }

      let switchedOutOfDriving = false;

      if (unit.waypointIndex >= unit.waypoints.length) {
        if (goal === 'RESPOND_TO_CALL') {
          const canPanicBeforeStop =
            !unit.isHeavyUnit && cowardiceLevel > 0.74 && rng() < (cowardiceLevel - 0.65) * 0.75;
          if (canPanicBeforeStop) {
            if (crime && crime.assignedUnitId === unit.id) {
              crime.assignedUnitId = null;
            }
            routeUnitToStation(unit, true, roadGraph, config, staticBvh, map, units);
          } else {
            dismountUnit(unit, officersById, cowardiceLevel, staticBvh, config, rng, false, map);
            switchedOutOfDriving = true;
          }
        } else if (goal === 'PURSUE_VEHICLE' && crime && primarySuspect?.alive) {
          if (!crime.hasLineOfSight && unit.pos.x > apronThresholdX) {
            const canvass = pickPursuitCanvassTarget(
              unit,
              crime,
              roadGraph,
              staticBvh,
              unit.laneIndex ?? ((unit.bayIndex ?? 0) % 2),
              recklessness > 0.35,
              rng,
            );
            if (canvass) {
              unit.pursuitCanvassNodeId = canvass.targetNodeId;
              unit.waypoints = canvass.waypoints;
              unit.waypointIndex = 0;
              unit.routeNodeIds = canvass.routeNodeIds;
              unit.repathTimer = 1.4;
            }
          } else {
            unit.repathTimer = 0;
          }
        } else if (goal === 'PATROL_STREETS' && roadGraph.nodes.length > 0) {
          unit.repathTimer = 0;
        } else if (isReturningGoal) {
          if (distToBay > 4.5 && !bayOccupied) {
            routeUnitToStation(unit, isRetreat, roadGraph, config, staticBvh, map, units);
          } else {
            finishStationArrival();
            switchedOutOfDriving = true;
          }
        }
      }

      if (
        !switchedOutOfDriving &&
        goal === 'RESPOND_TO_CALL' &&
        crime &&
        !crime.inVehiclePursuit &&
        unit.pos.x > apronThresholdX &&
        (unit.stalledGoalTimer ?? 0) > 5.0 &&
        unit.pos.distanceToSquared(crime.pos) < 52 * 52
      ) {
        dismountUnit(unit, officersById, cowardiceLevel, staticBvh, config, rng, false, map);
        switchedOutOfDriving = true;
      }

      if (
        !switchedOutOfDriving &&
        goal !== 'DEPLOY_SPIKES' &&
        (unit.stalledGoalTimer ?? 0) > 10.5 &&
        unit.reverseTimer <= 0 &&
        unit.pos.x > apronThresholdX + 2.0
      ) {
        nudgeVehicleOntoClearRoad(unit, roadGraph, staticBvh, allVehicles, world);
      }

      if (!switchedOutOfDriving) {
        if (unit.waypointIndex < unit.waypoints.length) {
          const wp = unit.waypoints[unit.waypointIndex];
          const dx = wp.x - unit.pos.x;
          const dz = wp.z - unit.pos.z;
          const dist = Math.hypot(dx, dz);
          const isFinalWp = unit.waypointIndex === unit.waypoints.length - 1;
          const fwdX = Math.sin(unit.yaw);
          const fwdZ = Math.cos(unit.yaw);
          const forwardDot = dx * fwdX + dz * fwdZ;

          const lookDist = isFinalWp
            ? Math.max(dist, 6.0)
            : 10.5 + Math.min(11.0, Math.abs(unit.speed) * 0.52);
          const aim = computePurePursuitLookahead(
            unit.pos,
            unit.waypoints,
            unit.waypointIndex,
            lookDist,
          );
          unit.debugLookaheadPos = { x: aim.targetX, z: aim.targetZ };
          const purePursuitYaw = Math.atan2(aim.targetX - unit.pos.x, aim.targetZ - unit.pos.z);
          let baseDesiredYaw = purePursuitYaw;
          let activeLaneCorridor = null;

          // Active directional lane guidance & multi-lane overtaking when on road segments
          const onStreetSegment =
            unit.pos.x > apronThresholdX + 1.0 && (!isReturningGoal || distToBay > 18);
          const activeSeg = onStreetSegment
            ? resolveActiveRoadSegment(unit.pos, unit.yaw, unit.routeNodeIds, roadGraph)
            : null;
          if (activeSeg) {
            const curLane = unit.laneIndex ?? ((unit.bayIndex ?? 0) % 2);
            let segInfo = roadGraph.getEdgeLaneInfo(activeSeg.fromNode.id, activeSeg.toNode.id, curLane);
            const rightXNow = Math.cos(unit.yaw);
            const rightZNow = -Math.sin(unit.yaw);

            if (segInfo.dirLanes >= 2 && (unit.laneChangeCooldown ?? 0) <= 0 && !isFinalWp) {
              const progNow = roadGraph.findDirectedEdgeProgress(
                unit.pos.x,
                unit.pos.z,
                activeSeg.fromNode,
                activeSeg.toNode,
              );
              const roadRightX = -progNow.tz;
              const roadRightZ = progNow.tx;
              let blockedAhead = false;
              for (const other of allVehicles) {
                if (other.id === unit.id) continue;
                const odx = other.x - unit.pos.x;
                const odz = other.z - unit.pos.z;
                const fwdD = odx * fwdX + odz * fwdZ;
                if (fwdD < 2.8 || fwdD > 16.5) continue;
                const latD = Math.abs(odx * rightXNow + odz * rightZNow);
                if (latD < segInfo.laneWidth * 0.62 && other.speed < Math.max(6.0, Math.abs(unit.speed) - 1.0)) {
                  blockedAhead = true;
                  break;
                }
              }
              if (blockedAhead) {
                const candLane = (segInfo.clampedLane + 1) % segInfo.dirLanes;
                const candInfo = roadGraph.getEdgeLaneInfo(
                  activeSeg.fromNode.id,
                  activeSeg.toNode.id,
                  candLane,
                );
                let candClear = true;
                for (const other of allVehicles) {
                  if (other.id === unit.id) continue;
                  const odx = other.x - unit.pos.x;
                  const odz = other.z - unit.pos.z;
                  const fwdD = odx * progNow.tx + odz * progNow.tz;
                  if (fwdD < -8.0 || fwdD > 14.5) continue;
                  const otherLat =
                    (other.x - progNow.projX) * roadRightX +
                    (other.z - progNow.projZ) * roadRightZ;
                  if (Math.abs(otherLat - candInfo.laneOffset) < candInfo.laneWidth * 0.68) {
                    candClear = false;
                    break;
                  }
                }
                if (candClear) {
                  unit.laneIndex = candLane;
                  unit.laneChangeCooldown = 2.4;
                  segInfo = candInfo;
                }
              }
            }

            if (unit.laneLateralPos === undefined) {
              unit.laneLateralPos = segInfo.laneOffset;
            }
            unit.laneLateralPos = THREE.MathUtils.damp(unit.laneLateralPos, segInfo.laneOffset, 5.2, dt);

            const guidance = roadGraph.computeLaneFollowGuidance(
              unit.pos.x,
              unit.pos.z,
              activeSeg.fromNode,
              activeSeg.toNode,
              unit.laneIndex ?? ((unit.bayIndex ?? 0) % 2),
              lookDist,
              unit.laneLateralPos - segInfo.laneOffset,
              urgencyNorm >= 0.48 || isPursuit,
            );
            if (guidance.progressT > 0.08 && guidance.progressT < 0.88) {
              activeLaneCorridor = guidance.corridor;
              if (!isFinalWp) {
                const laneYaw = Math.atan2(guidance.aimX - unit.pos.x, guidance.aimZ - unit.pos.z);
                const yawDelta = normalizeAngle(laneYaw - purePursuitYaw);
                const blendW = THREE.MathUtils.clamp(1 - Math.abs(yawDelta) / 0.55, 0, 1);
                baseDesiredYaw = normalizeAngle(purePursuitYaw + yawDelta * blendW * 0.85);
              }
            }
          }

          // Orbit-breaker: only when slow/circling a parked target (never slam reverse at highway speed!)
          let orbitDismounted = false;
          const wpDesiredYaw = Math.atan2(dx, dz);
          const wpAbsYawDiff = Math.abs(normalizeAngle(wpDesiredYaw - unit.yaw));
          if (
            isFinalWp &&
            Math.abs(unit.speed) < 4.5 &&
            dist < 13.5 &&
            forwardDot < 0.1 * dist &&
            wpAbsYawDiff > 1.48 &&
            unit.reverseTimer <= 0 &&
            (unit.postReverseTimer ?? 0) <= 0
          ) {
            if (goal === 'RESPOND_TO_CALL' && dist < 9.5) {
              dismountUnit(unit, officersById, cowardiceLevel, staticBvh, config, rng, false, map);
              orbitDismounted = true;
            } else {
              const rearOrbitSweep = staticBvh.sweepCorridor(
                unit.pos.x - fwdX * (unit.halfL * 0.4),
                unit.pos.z - fwdZ * (unit.halfL * 0.4),
                -fwdX,
                -fwdZ,
                3.2 + unit.halfL,
                unit.halfW + 0.25,
                0.25,
              );
              if (rearOrbitSweep.clear) {
                const yawSign = (normalizeAngle(wpDesiredYaw - unit.yaw) >= 0 ? 1 : -1) as 1 | -1;
                unit.reverseTimer = 0.85;
                unit.reverseSteerDir = yawSign;
                unit.reverseElapsed = 0;
                unit.reverseAnchorX = unit.pos.x;
                unit.reverseAnchorZ = unit.pos.z;
                unit.reverseProgressTimer = 0;
              }
            }
          }

          if (!orbitDismounted) {
            let cornerSpeedCap = computeUpcomingCornerSpeedCap(
              unit.pos,
              unit.yaw,
              unit.waypoints,
              unit.waypointIndex,
              maxCruise,
              recklessness,
              42,
            );
            if (isFinalWp && !isPursuit && dist < 14) {
              cornerSpeedCap = Math.min(
                cornerSpeedCap,
                maxCruise * THREE.MathUtils.clamp(dist / 14, 0.24, 1.0),
              );
            }

            const absYawDiff = Math.abs(normalizeAngle(baseDesiredYaw - unit.yaw));
            const curTurnFactor =
              absYawDiff > 1.05
                ? 0.28
                : absYawDiff > 0.55
                ? THREE.MathUtils.lerp(0.42, 0.56, recklessness)
                : absYawDiff > 0.25
                ? THREE.MathUtils.lerp(0.68, 0.82, recklessness)
                : 1.0;
            const baseGoalSpeed = Math.min(cornerSpeedCap, maxCruise * curTurnFactor);

            const avoid = computeAvoidanceSteerAndSpeed({
              selfId: unit.id,
              pos: unit.pos,
              yaw: unit.yaw,
              speed: Math.abs(unit.speed),
              selfHalfW: unit.halfW,
              selfHalfL: unit.halfL,
              baseDesiredYaw,
              baseSpeed: baseGoalSpeed,
              prevSteerBias: unit.avoidanceSteer,
              canOvertake: (urgencyNorm >= 0.55 || unit.sirensActive) && !isFinalWp && Math.abs(unit.speed) < 16.5,
              allVehicles,
              pedestrians,
              staticBvh,
              dt,
              recklessness,
              impatience: unit.impatience,
              targetVehicleId: isPursuit && crime ? `getaway-${crime.id}` : undefined,
              postReverseTimer: unit.postReverseTimer,
              postReverseDir: unit.postReverseDir,
              laneCorridor: activeLaneCorridor,
            });
            unit.avoidanceSteer = avoid.nextSteerBias;
            unit.debugAvoidActive =
              avoid.wallBlocked || avoid.vehicleBlocked || Math.abs(avoid.nextSteerBias) > 0.05;
            unit.debugAvoidTargets = avoid.avoidTargets;
            unit.debugAvoidDest = avoid.avoidDest;
            unit.lateralOffset = 0;

            const revState: ImpatienceReverseState = {
              impatience: unit.impatience,
              stuckTimer: unit.stuckTimer,
              reverseTimer: unit.reverseTimer,
              reverseSteerDir: unit.reverseSteerDir,
              stallCount: unit.stallCount,
              reverseElapsed: unit.reverseElapsed,
              reverseAnchorX: unit.reverseAnchorX,
              reverseAnchorZ: unit.reverseAnchorZ,
              reverseProgressTimer: unit.reverseProgressTimer,
              postReverseTimer: unit.postReverseTimer,
              postReverseDir: unit.postReverseDir,
            };
            const revStep = updateImpatienceAndReverse(revState, {
              pos: unit.pos,
              baseGoalSpeed,
              actualSpeed: unit.speed,
              avoid,
              patienceRate: 0.22 + urgencyNorm * 0.4,
              reverseThresholdSec: THREE.MathUtils.lerp(1.8, 1.0, urgencyNorm),
              reverseDurationSec: 1.25,
              dt,
            });
            unit.impatience = revState.impatience;
            unit.stuckTimer = revState.stuckTimer;
            unit.reverseTimer = revState.reverseTimer;
            unit.reverseSteerDir = revState.reverseSteerDir;
            unit.stallCount = revState.stallCount ?? 0;
            unit.reverseElapsed = revState.reverseElapsed;
            unit.reverseAnchorX = revState.reverseAnchorX;
            unit.reverseAnchorZ = revState.reverseAnchorZ;
            unit.reverseProgressTimer = revState.reverseProgressTimer;
            unit.postReverseTimer = revState.postReverseTimer;
            unit.postReverseDir = revState.postReverseDir;

            let revDismounted = false;
            if (revStep.justFinishedReverse) {
              if (crime && primarySuspect?.alive) {
                unit.repathTimer = 0;
                unit.routeNodeIds = [];
                if (
                  goal === 'RESPOND_TO_CALL' &&
                  !crime.inVehiclePursuit &&
                  unit.pos.x > apronThresholdX &&
                  (unit.stallCount >= 2 || unit.pos.distanceToSquared(crime.pos) < 30 * 30)
                ) {
                  if (unit.pos.distanceToSquared(crime.pos) < 44 * 44) {
                    dismountUnit(unit, officersById, cowardiceLevel, staticBvh, config, rng, false, map);
                    revDismounted = true;
                  }
                }
              } else if (goal === 'PATROL_STREETS') {
                unit.waypoints = [];
                unit.waypointIndex = 0;
                unit.routeNodeIds = [];
              } else if (
                goal === 'RETURN_TO_STATION' ||
                goal === 'RETREAT_TO_STATION' ||
                goal === 'TRANSPORT_PRISONER'
              ) {
                routeUnitToStation(unit, goal === 'RETREAT_TO_STATION', roadGraph, config, staticBvh, map, units);
              }
            }

            if (!revDismounted) {
              const yawState = { yaw: unit.yaw, speed: unit.speed };
              const signedSpeed = stepVehicleDynamics(
                unit.pos,
                yawState,
                unit.dyn,
                unit.rig.bodyGroup,
                {
                  targetSpeed: revStep.isReversing ? -4.5 : avoid.speedCap,
                  desiredYaw: avoid.desiredYaw,
                  maxAccel,
                  maxBrake,
                  maxSteerRate,
                  lateralGrip: THREE.MathUtils.lerp(7.0, 5.8, recklessness) * gripScale,
                  mass: unit.mass,
                  wheelbase: getUnitWheelbase(unit.vehicleKind),
                  reverseTurnDir: revStep.isReversing ? unit.reverseSteerDir : 0,
                },
                dt,
              );
              unit.yaw = yawState.yaw;
              unit.speed = signedSpeed;
              unit.pos.y = THREE.MathUtils.damp(
                unit.pos.y,
                getSurfaceHeight(unit.pos.x, unit.pos.z, world, unit.pos.y),
                12,
                dt,
              );

              applyVehicleWheelVisuals(
                unit.rig.wheels,
                unit.rig.frontWheels,
                unit.speed,
                unit.dyn.steerAngle,
                unit.wheelRadius,
                dt,
              );
            }
          }
        } else {
          // Fallback continuous vehicle physics step (never freeze vehicle dynamics when waypoints empty or holding spike deploy)
          const fallbackTargetYaw =
            isPursuit && crime
              ? Math.atan2(crime.predictedPos.x - unit.pos.x, crime.predictedPos.z - unit.pos.z)
              : unit.yaw;
          const fallbackSpeed =
            goal === 'DEPLOY_SPIKES'
              ? 0
              : isPursuit && crime
              ? maxCruise * 0.45
              : isPatrol
              ? defaultPatrolSpeed * 0.5
              : 0;
          const yawState = { yaw: unit.yaw, speed: unit.speed };
          const signedSpeed = stepVehicleDynamics(
            unit.pos,
            yawState,
            unit.dyn,
            unit.rig.bodyGroup,
            {
              targetSpeed: fallbackSpeed,
              desiredYaw: fallbackTargetYaw,
              maxAccel,
              maxBrake,
              maxSteerRate,
              lateralGrip: THREE.MathUtils.lerp(7.0, 5.8, recklessness) * gripScale,
              mass: unit.mass,
              wheelbase: getUnitWheelbase(unit.vehicleKind),
            },
            dt,
          );
          unit.yaw = yawState.yaw;
          unit.speed = signedSpeed;
          unit.pos.y = THREE.MathUtils.damp(
            unit.pos.y,
            getSurfaceHeight(unit.pos.x, unit.pos.z, world, unit.pos.y),
            12,
            dt,
          );
          applyVehicleWheelVisuals(
            unit.rig.wheels,
            unit.rig.frontWheels,
            unit.speed,
            unit.dyn.steerAngle,
            unit.wheelRadius,
            dt,
          );
        }
      }
    }

    unit.rig.root.position.copy(unit.pos);
    unit.rig.root.rotation.y = unit.yaw;
    syncMountedSeats();
  }
}

