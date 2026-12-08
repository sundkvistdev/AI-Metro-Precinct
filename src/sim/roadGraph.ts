import * as THREE from 'three';
import {
  CustomMapAsset,
  EngineConfigAsset,
  MapRoadEdgeDef,
  MapRoadNodeDef,
  MapZoneDef,
  RoadNodePriority,
  RoadNodeType,
} from '../assets/assetTypes';
import { StaticObstacleBVH } from './bvh';

export type WorldConfig = EngineConfigAsset['world'];

function isCustomMap(src: CustomMapAsset | WorldConfig): src is CustomMapAsset {
  return 'roadNetwork' in src;
}

export function smoothstep01(t: number): number {
  const c = THREE.MathUtils.clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

export function sampleEdgeElevation(
  ay: number,
  by: number,
  t: number,
  arcLen = 20,
): { y: number; ty: number } {
  const dy = by - ay;
  if (Math.abs(dy) < 1e-4) {
    return { y: ay, ty: 0 };
  }
  const c = THREE.MathUtils.clamp(t, 0, 1);
  if (Math.abs(dy) > 0.25) {
    const s = c * c * (3 - 2 * c);
    const ds = 6 * c * (1 - c);
    return {
      y: ay + dy * s,
      ty: (dy * ds) / Math.max(1, arcLen),
    };
  }
  return {
    y: ay + dy * c,
    ty: dy / Math.max(1, arcLen),
  };
}

export function sampleEdgeBezier(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  ctrlX: number,
  ctrlZ: number,
  t: number,
): { x: number; z: number; tx: number; tz: number } {
  const mt = 1 - t;
  const x = mt * mt * ax + 2 * mt * t * ctrlX + t * t * bx;
  const z = mt * mt * az + 2 * mt * t * ctrlZ + t * t * bz;
  const dx = 2 * mt * (ctrlX - ax) + 2 * t * (bx - ctrlX);
  const dz = 2 * mt * (ctrlZ - az) + 2 * t * (bz - ctrlZ);
  const len = Math.hypot(dx, dz) || 1;
  return { x, z, tx: dx / len, tz: dz / len };
}

function distToSegmentSq2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): { distSq: number; projX: number; projZ: number; t: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) {
    return { distSq: (px - ax) ** 2 + (pz - az) ** 2, projX: ax, projZ: az, t: 0 };
  }
  const t = THREE.MathUtils.clamp(((px - ax) * dx + (pz - az) * dz) / lenSq, 0, 1);
  const projX = ax + dx * t;
  const projZ = az + dz * t;
  return { distSq: (px - projX) ** 2 + (pz - projZ) ** 2, projX, projZ, t };
}

export function distToEdge2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  ctrlX?: number,
  ctrlZ?: number,
): { distSq: number; projX: number; projZ: number; t: number } {
  if (ctrlX === undefined || ctrlZ === undefined) {
    return distToSegmentSq2D(px, pz, ax, az, bx, bz);
  }
  const steps = 16;
  let bestDistSq = Infinity;
  let bestX = ax;
  let bestZ = az;
  let bestT = 0;
  let prevX = ax;
  let prevZ = az;
  for (let i = 1; i <= steps; i++) {
    const t1 = i / steps;
    const p = sampleEdgeBezier(ax, az, bx, bz, ctrlX, ctrlZ, t1);
    const seg = distToSegmentSq2D(px, pz, prevX, prevZ, p.x, p.z);
    if (seg.distSq < bestDistSq) {
      bestDistSq = seg.distSq;
      bestX = seg.projX;
      bestZ = seg.projZ;
      bestT = ((i - 1) + seg.t) / steps;
    }
    prevX = p.x;
    prevZ = p.z;
  }
  return { distSq: bestDistSq, projX: bestX, projZ: bestZ, t: bestT };
}

function computeBezierArcLength(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  ctrlX: number,
  ctrlZ: number,
): number {
  const steps = 12;
  let len = 0;
  let px = ax;
  let pz = az;
  for (let i = 1; i <= steps; i++) {
    const p = sampleEdgeBezier(ax, az, bx, bz, ctrlX, ctrlZ, i / steps);
    len += Math.hypot(p.x - px, p.z - pz);
    px = p.x;
    pz = p.z;
  }
  return len || 1;
}

function pointInZone(x: number, z: number, zone: MapZoneDef): boolean {
  const dx = x - zone.cx;
  const dz = z - zone.cz;
  const rot = zone.rotationY ?? 0;
  if (Math.abs(rot) > 1e-4) {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const lx = dx * c - dz * s;
    const lz = dx * s + dz * c;
    return Math.abs(lx) <= zone.width * 0.5 && Math.abs(lz) <= zone.depth * 0.5;
  }
  return Math.abs(dx) <= zone.width * 0.5 && Math.abs(dz) <= zone.depth * 0.5;
}

export function getSurfaceHeight(
  x: number,
  z: number,
  source: CustomMapAsset | WorldConfig,
  hintY?: number,
): number {
  if (isCustomMap(source)) {
    const { bounds, surfaceHeights, roadNetwork, zones } = source;
    const baseRoadY = surfaceHeights.road;
    if (Math.abs(x) <= bounds.halfSize + 40 && Math.abs(z) <= bounds.halfSize + 40) {
      const defaultRoadHalf = roadNetwork.roadWidth * 0.5;
      const nodeById = new Map<number, MapRoadNodeDef>();
      const nodeMaxWidth = new Map<number, number>();
      for (let i = 0; i < roadNetwork.nodes.length; i++) {
        nodeById.set(roadNetwork.nodes[i].id, roadNetwork.nodes[i]);
      }
      for (let i = 0; i < roadNetwork.edges.length; i++) {
        const e = roadNetwork.edges[i];
        const w = e.roadWidth ?? roadNetwork.roadWidth;
        nodeMaxWidth.set(e.from, Math.max(nodeMaxWidth.get(e.from) ?? 0, w));
        nodeMaxWidth.set(e.to, Math.max(nodeMaxWidth.get(e.to) ?? 0, w));
      }

      let bestRoadY: number | null = null;
      let bestRoadDiff = Infinity;

      const considerRoadHeight = (candY: number): void => {
        if (hintY === undefined) {
          // Ground entities/props ignore high overpass decks
          if (candY <= baseRoadY + 1.35) {
            if (bestRoadY === null || candY < bestRoadY) {
              bestRoadY = candY;
            }
          }
          return;
        }
        const diff = Math.abs(candY - hintY);
        if (diff < bestRoadDiff) {
          bestRoadDiff = diff;
          bestRoadY = candY;
        }
      };

      for (let i = 0; i < roadNetwork.nodes.length; i++) {
        const n = roadNetwork.nodes[i];
        const nh = (nodeMaxWidth.get(n.id) ?? roadNetwork.roadWidth) * 0.5;
        const dx = x - n.x;
        const dz = z - n.z;
        if (dx * dx + dz * dz <= nh * nh * 1.18) {
          considerRoadHeight(n.y ?? baseRoadY);
        }
      }

      for (let i = 0; i < roadNetwork.edges.length; i++) {
        const e = roadNetwork.edges[i];
        const a = nodeById.get(e.from);
        const b = nodeById.get(e.to);
        if (!a || !b) continue;
        const edgeHalf = (e.roadWidth ?? roadNetwork.roadWidth) * 0.5;
        const proj = distToEdge2D(x, z, a.x, a.z, b.x, b.z, e.ctrlX, e.ctrlZ);
        if (proj.distSq <= edgeHalf * edgeHalf) {
          const ay = a.y ?? baseRoadY;
          const by = b.y ?? baseRoadY;
          const ey = sampleEdgeElevation(ay, by, proj.t).y;
          considerRoadHeight(ey);
        }
      }

      if (roadNetwork.extraStrips) {
        const roadHalfSq = defaultRoadHalf * defaultRoadHalf;
        for (let i = 0; i < roadNetwork.extraStrips.length; i++) {
          const s = roadNetwork.extraStrips[i];
          if (distToSegmentSq2D(x, z, s.x1, s.z1, s.x2, s.z2).distSq <= roadHalfSq) {
            considerRoadHeight(baseRoadY);
          }
        }
      }

      if (bestRoadY !== null) {
        if (hintY === undefined || bestRoadDiff <= 3.2) {
          return bestRoadY;
        }
      }

      // Check priority zones: apron & park override generic sidewalk slabs
      for (let i = 0; i < zones.length; i++) {
        const zDef = zones[i];
        if (zDef.kind === 'apron' && pointInZone(x, z, zDef)) {
          return surfaceHeights.apron;
        }
      }
      for (let i = 0; i < zones.length; i++) {
        const zDef = zones[i];
        if (zDef.kind === 'park' && pointInZone(x, z, zDef)) {
          return surfaceHeights.park;
        }
      }
      for (let i = 0; i < zones.length; i++) {
        const zDef = zones[i];
        if (zDef.kind === 'sidewalk' && pointInZone(x, z, zDef)) {
          return surfaceHeights.sidewalk;
        }
      }

      if (bestRoadY !== null && hintY !== undefined && bestRoadDiff < 4.5) {
        return bestRoadY;
      }
    }
    return surfaceHeights.terrain;
  }

  const {
    roadCoords,
    roadWidth,
    townHalfSize,
    blockCenters,
    apronBounds,
    parkBlock,
    surfaceHeights,
  } = source;
  const blockHalf = (75 - roadWidth) * 0.5;
  const roadHalf = roadWidth * 0.5;

  if (Math.abs(x) <= townHalfSize && Math.abs(z) <= townHalfSize) {
    for (let i = 0; i < roadCoords.length; i++) {
      const c = roadCoords[i];
      if (Math.abs(x - c) <= roadHalf || Math.abs(z - c) <= roadHalf) {
        return surfaceHeights.road;
      }
    }

    if (
      x >= apronBounds.minX &&
      x <= apronBounds.maxX &&
      z >= apronBounds.minZ &&
      z <= apronBounds.maxZ
    ) {
      return surfaceHeights.apron;
    }

    if (
      Math.abs(x - parkBlock.centerX) <= parkBlock.innerHalf &&
      Math.abs(z - parkBlock.centerZ) <= parkBlock.innerHalf
    ) {
      return surfaceHeights.park;
    }

    for (let bx = 0; bx < blockCenters.length; bx++) {
      if (Math.abs(x - blockCenters[bx]) <= blockHalf) {
        for (let bz = 0; bz < blockCenters.length; bz++) {
          if (Math.abs(z - blockCenters[bz]) <= blockHalf) {
            return surfaceHeights.sidewalk;
          }
        }
      }
    }
  }
  return surfaceHeights.terrain;
}

export function pruneLeadingWaypoints(
  pos: THREE.Vector3,
  yaw: number,
  waypoints: THREE.Vector3[],
  staticBvh?: StaticObstacleBVH,
): void {
  const fwdX = Math.sin(yaw);
  const fwdZ = Math.cos(yaw);
  while (waypoints.length > 1) {
    const wp = waypoints[0];
    const nextWp = waypoints[1];
    const dx = wp.x - pos.x;
    const dz = wp.z - pos.z;
    const dist = Math.hypot(dx, dz);
    const dot = dx * fwdX + dz * fwdZ;
    const cosHeading = dist > 0.05 ? dot / dist : 1;

    let isBacktrackSpike = false;
    if (nextWp && dist > 0.5 && dist < 44) {
      const sdx = nextWp.x - wp.x;
      const sdz = nextWp.z - wp.z;
      const slen = Math.hypot(sdx, sdz);
      if (slen > 0.5) {
        const turnDot = (dx * sdx + dz * sdz) / (dist * slen);
        if (turnDot < -0.35) {
          isBacktrackSpike = true;
        }
      }
    }

    const shouldDrop =
      dist < 4.5 ||
      (dist < 22 && cosHeading < -0.45) ||
      isBacktrackSpike;
    if (!shouldDrop) break;

    if (staticBvh && nextWp && dist >= 4.5) {
      const ndx = nextWp.x - pos.x;
      const ndz = nextWp.z - pos.z;
      const nlen = Math.hypot(ndx, ndz);
      if (
        nlen > 0.1 &&
        !staticBvh.sweepCorridor(pos.x, pos.z, ndx / nlen, ndz / nlen, nlen, 1.55).clear
      ) {
        break;
      }
    }
    waypoints.shift();
  }
}

/**
 * Strips any intermediate U-turn overshoot spikes (e.g. driving past a target to a far node and looping back).
 */
export function pruneBacktrackSpikes(
  waypoints: THREE.Vector3[],
  staticBvh?: StaticObstacleBVH,
): void {
  let i = 0;
  while (i + 2 < waypoints.length) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    const c = waypoints[i + 2];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const bcx = c.x - b.x;
    const bcz = c.z - b.z;
    const lab = Math.hypot(abx, abz);
    const lbc = Math.hypot(bcx, bcz);
    if (lab > 2.5 && lbc > 2.5) {
      const dirDot = (abx * bcx + abz * bcz) / (lab * lbc);
      if (dirDot < -0.65) {
        const acx = c.x - a.x;
        const acz = c.z - a.z;
        const lac = Math.hypot(acx, acz);
        const clear =
          !staticBvh ||
          lac < 0.2 ||
          staticBvh.sweepCorridor(a.x, a.z, acx / lac, acz / lac, lac, 1.45).clear;
        if (clear) {
          waypoints.splice(i + 1, 1);
          continue;
        }
      }
    }
    i++;
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function intersectLines2D(
  p1x: number,
  p1z: number,
  d1x: number,
  d1z: number,
  p2x: number,
  p2z: number,
  d2x: number,
  d2z: number,
): { x: number; z: number } | null {
  const det = d1x * d2z - d1z * d2x;
  if (Math.abs(det) < 0.08) return null;
  const rx = p2x - p1x;
  const rz = p2z - p1z;
  const t = (rx * d2z - rz * d2x) / det;
  const s = (rx * d1z - rz * d1x) / det;
  if (t < 2 || t > 90 || s > -2 || s < -90) return null;
  return { x: p1x + d1x * t, z: p1z + d1z * t };
}

/**
 * Computes smooth Bezier curve control points for curved/angled join corridors
 * and smooths elevation gradients across multi-segment bridges/ramps.
 */
export function autoSmoothMapRoadNetwork(map: CustomMapAsset): {
  curvedCount: number;
  leveledCount: number;
} {
  const baseRoadY = map.surfaceHeights.road;
  const nodeById = new Map<number, MapRoadNodeDef>();
  const edgesByNode = new Map<number, MapRoadEdgeDef[]>();
  for (const n of map.roadNetwork.nodes) {
    if (n.y === undefined || !Number.isFinite(n.y)) {
      n.y = baseRoadY;
    }
    nodeById.set(n.id, n);
    edgesByNode.set(n.id, []);
  }
  for (const e of map.roadNetwork.edges) {
    edgesByNode.get(e.from)?.push(e);
    edgesByNode.get(e.to)?.push(e);
  }

  let curvedCount = 0;
  for (const e of map.roadNetwork.edges) {
    const a = nodeById.get(e.from);
    const b = nodeById.get(e.to);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len;
    const uz = dz / len;

    // Look for adjacent join continuation tangents at either end
    let tanAx = ux;
    let tanAz = uz;
    let hasTanA = false;
    const incA = (edgesByNode.get(a.id) ?? []).filter((other) => other !== e);
    if (a.nodeType === 'join' && incA.length === 1) {
      const prevId = incA[0].from === a.id ? incA[0].to : incA[0].from;
      const prev = nodeById.get(prevId);
      if (prev) {
        const pdx = a.x - prev.x;
        const pdz = a.z - prev.z;
        const plen = Math.hypot(pdx, pdz) || 1;
        tanAx = pdx / plen;
        tanAz = pdz / plen;
        hasTanA = true;
      }
    }

    let tanBx = ux;
    let tanBz = uz;
    let hasTanB = false;
    const incB = (edgesByNode.get(b.id) ?? []).filter((other) => other !== e);
    if (b.nodeType === 'join' && incB.length === 1) {
      const nextId = incB[0].from === b.id ? incB[0].to : incB[0].from;
      const next = nodeById.get(nextId);
      if (next) {
        const ndx = next.x - b.x;
        const ndz = next.z - b.z;
        const nlen = Math.hypot(ndx, ndz) || 1;
        tanBx = ndx / nlen;
        tanBz = ndz / nlen;
        hasTanB = true;
      }
    }

    if (e.smoothCurve || ((hasTanA || hasTanB) && (tanAx * ux + tanAz * uz < 0.985 || tanBx * ux + tanBz * uz < 0.985))) {
      const hit = intersectLines2D(a.x, a.z, tanAx, tanAz, b.x, b.z, tanBx, tanBz);
      if (hit) {
        e.ctrlX = round2(hit.x);
        e.ctrlZ = round2(hit.z);
        e.smoothCurve = true;
        curvedCount += 1;
      } else if (e.smoothCurve && (e.ctrlX === undefined || e.ctrlZ === undefined)) {
        const off = Math.min(20, Math.max(6, len * 0.2));
        e.ctrlX = round2((a.x + b.x) * 0.5 - uz * off);
        e.ctrlZ = round2((a.z + b.z) * 0.5 + ux * off);
        curvedCount += 1;
      }
    }
  }

  // Smooth intermediate join elevations along elevated corridors
  let leveledCount = 0;
  for (const n of map.roadNetwork.nodes) {
    const inc = edgesByNode.get(n.id) ?? [];
    if (n.nodeType === 'join' && inc.length === 2) {
      const id1 = inc[0].from === n.id ? inc[0].to : inc[0].from;
      const id2 = inc[1].from === n.id ? inc[1].to : inc[1].from;
      const n1 = nodeById.get(id1);
      const n2 = nodeById.get(id2);
      if (n1 && n2) {
        const y1 = n1.y ?? baseRoadY;
        const y2 = n2.y ?? baseRoadY;
        const curY = n.y ?? baseRoadY;
        // Keep intentional bridge crowns elevated above both endpoints, only fix spikes/dips
        if (
          (curY < Math.min(y1, y2) - 0.1 && Math.max(y1, y2) > baseRoadY + 0.3) ||
          (curY === baseRoadY && (y1 > baseRoadY + 0.3 || y2 > baseRoadY + 0.3))
        ) {
          n.y = round2((y1 + y2) * 0.5);
          leveledCount += 1;
        }
      }
    }
  }

  return { curvedCount, leveledCount };
}

/**
 * Normalizes junction metadata, default lane counts/widths, and welds
 * tangent continuity across shared join nodes.
 */
export function smoothWeldRoadJunctions(map: CustomMapAsset): { adjustedCount: number } {
  const defaultW = map.roadNetwork.roadWidth || 14;
  const nodeById = new Map<number, MapRoadNodeDef>();
  const deg = new Map<number, number>();
  const edgesByNode = new Map<number, MapRoadEdgeDef[]>();
  for (const n of map.roadNetwork.nodes) {
    nodeById.set(n.id, n);
    deg.set(n.id, 0);
    edgesByNode.set(n.id, []);
    if (n.y === undefined) n.y = map.surfaceHeights.road;
  }

  let adjustedCount = 0;
  for (const e of map.roadNetwork.edges) {
    deg.set(e.from, (deg.get(e.from) ?? 0) + 1);
    deg.set(e.to, (deg.get(e.to) ?? 0) + 1);
    edgesByNode.get(e.from)?.push(e);
    edgesByNode.get(e.to)?.push(e);

    if (e.roadWidth === undefined) {
      e.roadWidth = defaultW;
      adjustedCount += 1;
    }
    if (e.lanesForward === undefined) {
      e.lanesForward = e.roadWidth >= 16 ? 2 : 1;
    }
    if (e.lanesBackward === undefined) {
      e.lanesBackward = e.oneWay ? 0 : e.roadWidth >= 16 ? 2 : 1;
    }
  }

  // Straighten tiny near-collinear jitters on join nodes & enforce nodeType consistency
  for (const n of map.roadNetwork.nodes) {
    const count = deg.get(n.id) ?? 0;
    if (count >= 3 && n.nodeType === 'join') {
      n.nodeType = 'junction';
      adjustedCount += 1;
    } else if (count === 2 && n.nodeType === 'join') {
      const inc = edgesByNode.get(n.id) ?? [];
      if (inc.length === 2 && inc[0].ctrlX === undefined && inc[1].ctrlX === undefined) {
        const a = nodeById.get(inc[0].from === n.id ? inc[0].to : inc[0].from);
        const b = nodeById.get(inc[1].from === n.id ? inc[1].to : inc[1].from);
        if (a && b) {
          const abx = b.x - a.x;
          const abz = b.z - a.z;
          const abLenSq = abx * abx + abz * abz;
          if (abLenSq > 1) {
            const t = THREE.MathUtils.clamp(((n.x - a.x) * abx + (n.z - a.z) * abz) / abLenSq, 0.1, 0.9);
            const px = a.x + abx * t;
            const pz = a.z + abz * t;
            const off = Math.hypot(n.x - px, n.z - pz);
            if (off > 0.05 && off < 1.8) {
              n.x = round2(px);
              n.z = round2(pz);
              adjustedCount += 1;
            }
          }
        }
      }
    }
  }

  return { adjustedCount };
}

export interface RoadNode {
  id: number;
  gx: number;
  gz: number;
  x: number;
  y: number;
  z: number;
  neighbors: number[];
  connectedIds: number[];
  nodeType: RoadNodeType;
  hasCrosswalk: boolean;
  priority: RoadNodePriority;
}

export interface RoadEdge {
  a: number;
  b: number;
  dirX: number;
  dirZ: number;
  length: number;
  ctrlX?: number;
  ctrlZ?: number;
  roadWidth: number;
  lanesForward: number;
  lanesBackward: number;
  oneWay: boolean;
  isBridge: boolean;
  bridgeStyle?: 'concrete' | 'steel_arch' | 'viaduct';
}

export interface EdgeLaneInfo {
  dirLanes: number;
  clampedLane: number;
  laneOffset: number;
  laneWidth: number;
  minRoadLat: number;
  maxRoadLat: number;
  oneWay: boolean;
  usableHalf: number;
}

export interface LaneCorridorContext {
  roadRightX: number;
  roadRightZ: number;
  carCenterLat: number;
  laneTargetLat: number;
  minRoadLat: number;
  maxRoadLat: number;
  dirLanes: number;
  laneWidth: number;
  canCrossCenterline: boolean;
}

export interface LaneGuidanceResult {
  aimX: number;
  aimZ: number;
  progressT: number;
  remainingDist: number;
  laneOffset: number;
  dirLanes: number;
  corridor: LaneCorridorContext;
}

export interface CrimeSpot {
  x: number;
  z: number;
  district: string;
  nearestNodeId: number;
  segmentNodeA: number;
  segmentNodeB: number;
  roadPullOverPos: THREE.Vector3;
  roadPullOverYaw: number;
}

export class TownRoadGraph {
  public readonly nodes: RoadNode[] = [];
  public readonly edges: RoadEdge[] = [];
  public readonly gridToNode = new Map<string, number>();
  private nodeIndexById = new Map<number, number>();
  private edgeLookup = new Map<string, RoadEdge>();
  public readonly roadWidth: number;
  public readonly laneOffset: number;
  public readonly roadSurfaceY: number;
  public readonly districts: string[];
  public readonly townHalfSize: number;
  public readonly stationExitPoint: [number, number];
  public readonly stationZones: MapZoneDef[];

  constructor(source: CustomMapAsset | WorldConfig) {
    if (isCustomMap(source)) {
      this.roadWidth = source.roadNetwork.roadWidth;
      this.laneOffset = source.roadNetwork.laneOffset;
      this.roadSurfaceY = source.surfaceHeights.road;
      this.districts = source.districts.length > 0 ? source.districts : ['Metro District'];
      this.townHalfSize = source.bounds.halfSize;
      this.stationExitPoint = source.stationExit?.apronPoint ?? [-82.5, -36];
      this.stationZones = source.zones.filter((z) => z.kind === 'apron');

      const defById = new Map(source.roadNetwork.nodes.map((d) => [d.id, d]));

      for (let i = 0; i < source.roadNetwork.nodes.length; i++) {
        const def = source.roadNetwork.nodes[i];
        this.nodeIndexById.set(def.id, this.nodes.length);
        this.nodes.push({
          id: def.id,
          gx: -1,
          gz: -1,
          x: def.x,
          y: def.y ?? this.roadSurfaceY,
          z: def.z,
          neighbors: [],
          connectedIds: [],
          nodeType: def.nodeType ?? 'junction',
          hasCrosswalk: def.hasCrosswalk === true,
          priority: def.priority ?? 'none',
        });
      }

      const seen = new Set<string>();
      for (const e of source.roadNetwork.edges) {
        const aNode = this.getNodeById(e.from);
        const bNode = this.getNodeById(e.to);
        if (!aNode || !bNode || aNode.id === bNode.id) continue;
        const key = aNode.id < bNode.id ? `${aNode.id}:${bNode.id}` : `${bNode.id}:${aNode.id}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const oneWay = e.oneWay === true;
        if (!aNode.neighbors.includes(bNode.id)) aNode.neighbors.push(bNode.id);
        if (!oneWay && !bNode.neighbors.includes(aNode.id)) bNode.neighbors.push(aNode.id);

        if (!aNode.connectedIds.includes(bNode.id)) aNode.connectedIds.push(bNode.id);
        if (!bNode.connectedIds.includes(aNode.id)) bNode.connectedIds.push(aNode.id);

        const dx = bNode.x - aNode.x;
        const dz = bNode.z - aNode.z;
        const straightLen = Math.hypot(dx, dz) || 1;
        const hasCtrl = e.ctrlX !== undefined && e.ctrlZ !== undefined;
        const len = hasCtrl
          ? computeBezierArcLength(aNode.x, aNode.z, bNode.x, bNode.z, e.ctrlX!, e.ctrlZ!)
          : straightLen;
        const width = e.roadWidth ?? this.roadWidth;
        const lanesFwd = Math.max(1, e.lanesForward ?? (width >= 16 ? 2 : 1));
        const lanesBwd = oneWay ? 0 : Math.max(1, e.lanesBackward ?? (width >= 16 ? 2 : 1));
        const isBridge =
          e.isBridge === true ||
          Math.abs(aNode.y - this.roadSurfaceY) > 0.35 ||
          Math.abs(bNode.y - this.roadSurfaceY) > 0.35;

        const edgeObj: RoadEdge = {
          a: aNode.id,
          b: bNode.id,
          dirX: dx / straightLen,
          dirZ: dz / straightLen,
          length: len,
          ctrlX: e.ctrlX,
          ctrlZ: e.ctrlZ,
          roadWidth: width,
          lanesForward: lanesFwd,
          lanesBackward: lanesBwd,
          oneWay,
          isBridge,
          bridgeStyle: e.bridgeStyle,
        };
        this.edges.push(edgeObj);
        this.edgeLookup.set(key, edgeObj);
      }

      for (const node of this.nodes) {
        const def = defById.get(node.id);
        if (def && !def.nodeType) {
          node.nodeType = node.connectedIds.length <= 2 ? 'join' : 'junction';
        }
      }
      return;
    }

    this.roadWidth = source.roadWidth;
    this.laneOffset = source.laneOffset;
    this.roadSurfaceY = source.surfaceHeights.road;
    this.districts = source.districts;
    this.townHalfSize = source.townHalfSize;
    this.stationExitPoint = [-82.5, -36];
    this.stationZones = [
      {
        id: 'station_apron',
        kind: 'apron',
        cx: source.apronBounds.centerX,
        cz: source.apronBounds.centerZ,
        width: source.apronBounds.width,
        depth: source.apronBounds.depth,
        height: source.apronBounds.height,
      },
    ];

    const coords = source.roadCoords;
    const n = coords.length;
    for (let gx = 0; gx < n; gx++) {
      for (let gz = 0; gz < n; gz++) {
        const id = this.nodes.length;
        this.nodeIndexById.set(id, id);
        this.nodes.push({
          id,
          gx,
          gz,
          x: coords[gx],
          y: this.roadSurfaceY,
          z: coords[gz],
          neighbors: [],
          connectedIds: [],
          nodeType: 'junction',
          hasCrosswalk: false,
          priority: 'none',
        });
        this.gridToNode.set(`${gx},${gz}`, id);
      }
    }

    const seen = new Set<string>();
    for (const node of this.nodes) {
      const dirs = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ];
      for (const [dx, dz] of dirs) {
        const nid = this.gridToNode.get(`${node.gx + dx},${node.gz + dz}`);
        if (nid !== undefined) {
          node.neighbors.push(nid);
          node.connectedIds.push(nid);
          const key = node.id < nid ? `${node.id}:${nid}` : `${nid}:${node.id}`;
          if (!seen.has(key)) {
            seen.add(key);
            const nb = this.nodes[nid];
            const ex = nb.x - node.x;
            const ez = nb.z - node.z;
            const len = Math.hypot(ex, ez) || 1;
            const edgeObj: RoadEdge = {
              a: node.id,
              b: nid,
              dirX: ex / len,
              dirZ: ez / len,
              length: len,
              roadWidth: this.roadWidth,
              lanesForward: 1,
              lanesBackward: 1,
              oneWay: false,
              isBridge: false,
            };
            this.edges.push(edgeObj);
            this.edgeLookup.set(key, edgeObj);
          }
        }
      }
      node.nodeType = node.neighbors.length <= 2 ? 'join' : 'junction';
    }
  }

  public getEdge(aId: number, bId: number): RoadEdge | undefined {
    const key = aId < bId ? `${aId}:${bId}` : `${bId}:${aId}`;
    return this.edgeLookup.get(key);
  }

  public getEdgeLaneInfo(
    fromId: number,
    toId: number,
    laneIndex = 0,
  ): EdgeLaneInfo {
    const edge = this.getEdge(fromId, toId);
    if (!edge) {
      const usableHalf = Math.max(3.2, this.roadWidth * 0.44);
      return {
        dirLanes: 1,
        clampedLane: 0,
        laneOffset: this.laneOffset,
        laneWidth: usableHalf,
        minRoadLat: 0.25,
        maxRoadLat: usableHalf,
        oneWay: false,
        usableHalf,
      };
    }

    const usableHalf = Math.max(2.6, edge.roadWidth * 0.44);
    if (edge.oneWay) {
      const dirLanes = Math.max(1, edge.lanesForward);
      if (dirLanes <= 1) {
        return {
          dirLanes: 1,
          clampedLane: 0,
          laneOffset: 0,
          laneWidth: usableHalf * 2,
          minRoadLat: -usableHalf,
          maxRoadLat: usableHalf,
          oneWay: true,
          usableHalf,
        };
      }
      const laneW = (usableHalf * 2) / dirLanes;
      const clampedLane = ((Math.floor(laneIndex) % dirLanes) + dirLanes) % dirLanes;
      return {
        dirLanes,
        clampedLane,
        laneOffset: -usableHalf + laneW * (clampedLane + 0.5),
        laneWidth: laneW,
        minRoadLat: -usableHalf,
        maxRoadLat: usableHalf,
        oneWay: true,
        usableHalf,
      };
    }

    const dirLanes = Math.max(
      1,
      fromId === edge.a ? edge.lanesForward : edge.lanesBackward,
    );
    if (dirLanes === 1) {
      const base = Math.max(2.55, edge.roadWidth * 0.25);
      return {
        dirLanes: 1,
        clampedLane: 0,
        laneOffset: base,
        laneWidth: usableHalf - 0.25,
        minRoadLat: 0.25,
        maxRoadLat: usableHalf,
        oneWay: false,
        usableHalf,
      };
    }

    const centerBuffer = 0.28;
    const laneW = (usableHalf - centerBuffer) / dirLanes;
    const clampedLane = ((Math.floor(laneIndex) % dirLanes) + dirLanes) % dirLanes;
    return {
      dirLanes,
      clampedLane,
      laneOffset: centerBuffer + (clampedLane + 0.5) * laneW,
      laneWidth: laneW,
      minRoadLat: centerBuffer,
      maxRoadLat: usableHalf,
      oneWay: false,
      usableHalf,
    };
  }

  public getEdgeLaneOffset(
    fromId: number,
    toId: number,
    _aggressive = false,
    laneIndex = 0,
  ): number {
    return this.getEdgeLaneInfo(fromId, toId, laneIndex).laneOffset;
  }

  public computeLaneFollowGuidance(
    px: number,
    pz: number,
    fromNode: RoadNode,
    toNode: RoadNode,
    laneIndex: number,
    lookaheadDist: number,
    extraLatOffset = 0,
    canCrossCenterline = false,
  ): LaneGuidanceResult {
    const edge = this.getEdge(fromNode.id, toNode.id);
    const edgeLen = edge?.length ?? (Math.hypot(toNode.x - fromNode.x, toNode.z - fromNode.z) || 1);
    const prog = this.findDirectedEdgeProgress(px, pz, fromNode, toNode);
    const roadRightX = -prog.tz;
    const roadRightZ = prog.tx;
    const carCenterLat = (px - prog.projX) * roadRightX + (pz - prog.projZ) * roadRightZ;

    const info = this.getEdgeLaneInfo(fromNode.id, toNode.id, laneIndex);
    const targetLat = THREE.MathUtils.clamp(
      info.laneOffset + extraLatOffset,
      canCrossCenterline ? -info.usableHalf * 0.88 : info.minRoadLat,
      info.maxRoadLat,
    );

    const tAhead = THREE.MathUtils.clamp(
      prog.t + lookaheadDist / Math.max(4, edgeLen),
      0,
      1,
    );
    const ahead = this.sampleDirectedEdge(fromNode, toNode, tAhead);
    const aimX = ahead.x + -ahead.tz * targetLat;
    const aimZ = ahead.z + ahead.tx * targetLat;

    return {
      aimX,
      aimZ,
      progressT: prog.t,
      remainingDist: Math.max(0, (1 - prog.t) * edgeLen),
      laneOffset: info.laneOffset,
      dirLanes: info.dirLanes,
      corridor: {
        roadRightX,
        roadRightZ,
        carCenterLat,
        laneTargetLat: targetLat,
        minRoadLat: info.minRoadLat,
        maxRoadLat: info.maxRoadLat,
        dirLanes: info.dirLanes,
        laneWidth: info.laneWidth,
        canCrossCenterline,
      },
    };
  }

  public sampleDirectedEdge(
    fromNode: RoadNode,
    toNode: RoadNode,
    t: number,
  ): { x: number; y: number; z: number; tx: number; ty: number; tz: number; isCurved: boolean } {
    const edge = this.getEdge(fromNode.id, toNode.id);
    const tc = THREE.MathUtils.clamp(t, 0, 1);
    const arcLen = edge?.length ?? (Math.hypot(toNode.x - fromNode.x, toNode.z - fromNode.z) || 1);
    const elev = sampleEdgeElevation(fromNode.y, toNode.y, tc, arcLen);
    if (edge && edge.ctrlX !== undefined && edge.ctrlZ !== undefined) {
      const sampled = sampleEdgeBezier(
        fromNode.x,
        fromNode.z,
        toNode.x,
        toNode.z,
        edge.ctrlX,
        edge.ctrlZ,
        tc,
      );
      return { ...sampled, y: elev.y, ty: elev.ty, isCurved: true };
    }
    const dx = toNode.x - fromNode.x;
    const dz = toNode.z - fromNode.z;
    const len = Math.hypot(dx, dz) || 1;
    return {
      x: THREE.MathUtils.lerp(fromNode.x, toNode.x, tc),
      y: elev.y,
      z: THREE.MathUtils.lerp(fromNode.z, toNode.z, tc),
      tx: dx / len,
      ty: elev.ty,
      tz: dz / len,
      isCurved: false,
    };
  }

  public findDirectedEdgeProgress(
    px: number,
    pz: number,
    fromNode: RoadNode,
    toNode: RoadNode,
  ): { t: number; projX: number; projY: number; projZ: number; tx: number; ty: number; tz: number; isCurved: boolean } {
    const edge = this.getEdge(fromNode.id, toNode.id);
    const ctrlX = edge?.ctrlX;
    const ctrlZ = edge?.ctrlZ;
    const proj = distToEdge2D(px, pz, fromNode.x, fromNode.z, toNode.x, toNode.z, ctrlX, ctrlZ);
    const sampled = this.sampleDirectedEdge(fromNode, toNode, proj.t);
    return {
      t: proj.t,
      projX: proj.projX,
      projY: sampled.y,
      projZ: proj.projZ,
      tx: sampled.tx,
      ty: sampled.ty,
      tz: sampled.tz,
      isCurved: sampled.isCurved,
    };
  }

  public getNodeById(id: number): RoadNode | undefined {
    const idx = this.nodeIndexById.get(id);
    if (idx !== undefined) return this.nodes[idx];
    return this.nodes[id];
  }

  public getNodeAt(gx: number, gz: number): RoadNode {
    const id = this.gridToNode.get(`${gx},${gz}`) ?? (this.nodes[0]?.id ?? 0);
    return this.getNodeById(id) ?? this.nodes[0];
  }

  public findStationExitNodeIds(): { primary: number; secondary: number } {
    if (this.nodes.length === 0) return { primary: 0, secondary: 0 };
    const [ex, ez] = this.stationExitPoint;
    const nearest = this.findNearestNode(ex, ez, this.roadSurfaceY);
    if (nearest.neighbors.length === 0) {
      return { primary: nearest.id, secondary: nearest.id };
    }
    let bestSec = nearest.neighbors[0];
    let bestScore = Infinity;
    for (const nid of nearest.neighbors) {
      const n = this.getNodeById(nid);
      if (!n) continue;
      const distSq = (n.x - ex) ** 2 + (n.z - ez) ** 2;
      if (distSq < bestScore) {
        bestScore = distSq;
        bestSec = nid;
      }
    }
    return { primary: nearest.id, secondary: bestSec };
  }

  public findNearestNode(x: number, z: number, hintY?: number): RoadNode {
    let best = this.nodes[0];
    let bestScore = Infinity;
    for (const node of this.nodes) {
      const dx = node.x - x;
      const dz = node.z - z;
      const dyPenalty = hintY !== undefined ? Math.abs(node.y - hintY) * 14 : 0;
      const d = dx * dx + dz * dz + dyPenalty * dyPenalty;
      if (d < bestScore) {
        bestScore = d;
        best = node;
      }
    }
    return best;
  }

  public findNearestRoadEntryPoint(
    x: number,
    z: number,
    staticBvh?: StaticObstacleBVH,
    hintY?: number,
  ): {
    point: THREE.Vector3;
    nearestNode: RoadNode;
    segmentNodeA: number;
    segmentNodeB: number;
  } {
    const roadY = this.roadSurfaceY;
    const candidates: Array<{
      pt: THREE.Vector3;
      node: RoadNode;
      segA: number;
      segB: number;
    }> = [];

    for (const e of this.edges) {
      const a = this.getNodeById(e.a);
      const b = this.getNodeById(e.b);
      if (!a || !b) continue;
      const proj = distToEdge2D(x, z, a.x, a.z, b.x, b.z, e.ctrlX, e.ctrlZ);
      const ey = sampleEdgeElevation(a.y, b.y, proj.t, e.length).y;
      if (hintY === undefined && ey > roadY + 1.4) continue;
      const endNode = e.oneWay ? b : proj.t < 0.5 ? a : b;
      candidates.push({
        pt: new THREE.Vector3(proj.projX, ey, proj.projZ),
        node: endNode,
        segA: a.id,
        segB: b.id,
      });
    }
    for (const n of this.nodes) {
      if (hintY === undefined && n.y > roadY + 1.4) continue;
      candidates.push({
        pt: new THREE.Vector3(n.x, n.y, n.z),
        node: n,
        segA: n.id,
        segB: n.neighbors[0] ?? n.id,
      });
    }

    if (candidates.length === 0) {
      const pt = new THREE.Vector3(x, roadY, z);
      const fallbackNode = this.nodes[0] ?? {
        id: 0,
        gx: 0,
        gz: 0,
        x,
        y: roadY,
        z,
        neighbors: [],
        connectedIds: [],
        nodeType: 'junction',
        hasCrosswalk: false,
        priority: 'none',
      };
      return {
        point: pt,
        nearestNode: fallbackNode,
        segmentNodeA: fallbackNode.id,
        segmentNodeB: fallbackNode.id,
      };
    }

    candidates.sort((c1, c2) => {
      const yPen1 = hintY !== undefined ? ((c1.pt.y - hintY) * 6) ** 2 : 0;
      const yPen2 = hintY !== undefined ? ((c2.pt.y - hintY) * 6) ** 2 : 0;
      const da = (c1.pt.x - x) ** 2 + (c1.pt.z - z) ** 2 + yPen1;
      const db = (c2.pt.x - x) ** 2 + (c2.pt.z - z) ** 2 + yPen2;
      return da - db;
    });

    let chosen = candidates[0];
    if (staticBvh) {
      let foundSweep = false;
      for (const c of candidates) {
        const len = Math.hypot(c.pt.x - x, c.pt.z - z);
        if (
          len < 0.2 ||
          staticBvh.sweepCorridor(x, z, (c.pt.x - x) / len, (c.pt.z - z) / len, len, 1.35).clear
        ) {
          chosen = c;
          foundSweep = true;
          break;
        }
      }
      if (!foundSweep) {
        for (const c of candidates) {
          if (staticBvh.raycastSegment(x, z, c.pt.x, c.pt.z).clear) {
            chosen = c;
            foundSweep = true;
            break;
          }
        }
      }
      if (!foundSweep) {
        for (const node of this.nodes) {
          if (staticBvh.raycastSegment(x, z, node.x, node.z).clear) {
            chosen = {
              pt: new THREE.Vector3(node.x, node.y, node.z),
              node,
              segA: node.id,
              segB: node.neighbors[0] ?? node.id,
            };
            break;
          }
        }
      }
    }

    return {
      point: chosen.pt,
      nearestNode: chosen.node,
      segmentNodeA: chosen.segA,
      segmentNodeB: chosen.segB,
    };
  }

  public getReachableNodeIds(startId: number): number[] {
    const start = this.getNodeById(startId);
    if (!start) return [];
    const visited = new Set<number>([startId]);
    const queue = [startId];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const node = this.getNodeById(cur);
      if (!node) continue;
      for (const nid of node.neighbors) {
        if (!visited.has(nid)) {
          visited.add(nid);
          queue.push(nid);
        }
      }
    }
    return Array.from(visited);
  }

  public findNearestReachableNode(
    x: number,
    z: number,
    fromStartId: number,
    hintY?: number,
  ): RoadNode | undefined {
    const reachable = this.getReachableNodeIds(fromStartId);
    let best: RoadNode | undefined;
    let bestScore = Infinity;
    for (const id of reachable) {
      const node = this.getNodeById(id);
      if (!node) continue;
      const yPen = hintY !== undefined ? ((node.y - hintY) * 8) ** 2 : 0;
      const d = (node.x - x) ** 2 + (node.z - z) ** 2 + yPen;
      if (d < bestScore) {
        bestScore = d;
        best = node;
      }
    }
    return best;
  }

  public findNodePath(
    startId: number,
    goalId: number,
    avoidFirstHopId?: number,
    initialFwd?: { x: number; z: number },
  ): RoadNode[] {
    const startNode = this.getNodeById(startId);
    const goalNode = this.getNodeById(goalId);
    if (!startNode || !goalNode) return [];
    if (startId === goalId) return [startNode];

    const open = new Set<number>([startId]);
    const cameFrom = new Map<number, number>();
    const gScore = new Map<number, number>([[startId, 0]]);
    const fScore = new Map<number, number>([[startId, this.heuristic(startId, goalId)]]);

    while (open.size > 0) {
      let current = -1;
      let lowestF = Infinity;
      for (const id of open) {
        const f = fScore.get(id) ?? Infinity;
        if (f < lowestF) {
          lowestF = f;
          current = id;
        }
      }

      if (current === goalId) {
        const path: RoadNode[] = [this.getNodeById(current)!];
        while (cameFrom.has(current)) {
          current = cameFrom.get(current)!;
          path.unshift(this.getNodeById(current)!);
        }
        return path;
      }

      open.delete(current);
      const currNode = this.getNodeById(current);
      if (!currNode) continue;

      const prevId = cameFrom.get(current);
      const prevNode = prevId !== undefined ? this.getNodeById(prevId) : undefined;
      let inX = 0;
      let inZ = 0;
      let hasInDir = false;
      if (prevNode) {
        const ix = currNode.x - prevNode.x;
        const iz = currNode.z - prevNode.z;
        const ilen = Math.hypot(ix, iz);
        if (ilen > 0.1) {
          inX = ix / ilen;
          inZ = iz / ilen;
          hasInDir = true;
        }
      } else if (current === startId && initialFwd) {
        const ilen = Math.hypot(initialFwd.x, initialFwd.z);
        if (ilen > 0.1) {
          inX = initialFwd.x / ilen;
          inZ = initialFwd.z / ilen;
          hasInDir = true;
        }
      }

      for (const neighborId of currNode.neighbors) {
        const nNode = this.getNodeById(neighborId);
        if (!nNode) continue;
        const edge = this.getEdge(current, neighborId);
        let stepCost = edge ? edge.length : Math.hypot(nNode.x - currNode.x, nNode.z - currNode.z);

        if (currNode.neighbors.length > 1) {
          if (current === startId && avoidFirstHopId !== undefined && neighborId === avoidFirstHopId) {
            stepCost += 520;
          } else if (hasInDir) {
            const ox = nNode.x - currNode.x;
            const oz = nNode.z - currNode.z;
            const olen = Math.hypot(ox, oz) || 1;
            const turnDot = (inX * ox + inZ * oz) / olen;
            if (neighborId === prevId || turnDot < -0.65) {
              // Strongly despise 180-degree reversals / hairpins
              stepCost += 520;
            } else if (turnDot < -0.18) {
              // Despise sharp acute turns (> ~100 deg)
              stepCost += 175;
            } else if (turnDot < 0.35) {
              // Mild penalty for 90-degree turns so straight avenues win cleanly
              stepCost += 28;
            } else if (turnDot < 0.82) {
              stepCost += 4;
            }
          }
        }

        const tentativeG = (gScore.get(current) ?? Infinity) + stepCost;

        if (tentativeG < (gScore.get(neighborId) ?? Infinity)) {
          cameFrom.set(neighborId, current);
          gScore.set(neighborId, tentativeG);
          fScore.set(neighborId, tentativeG + this.heuristic(neighborId, goalId));
          open.add(neighborId);
        }
      }
    }

    return [];
  }

  private heuristic(aId: number, bId: number): number {
    const a = this.getNodeById(aId);
    const b = this.getNodeById(bId);
    if (!a || !b) return 0;
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  }

  public pathDistance(nodes: RoadNode[]): number {
    let total = 0;
    for (let i = 0; i < nodes.length - 1; i++) {
      const e = this.getEdge(nodes[i].id, nodes[i + 1].id);
      total += e ? e.length : Math.hypot(nodes[i + 1].x - nodes[i].x, nodes[i + 1].z - nodes[i].z);
    }
    return total;
  }

  /**
   * Evaluates candidate start nodes on the current road segment so vehicles never
   * backtrack to an intersection node behind them when the forward node is shorter.
   */
  public findOptimalNodePath(
    startX: number,
    startZ: number,
    startYaw: number,
    goalNodeId: number,
    staticBvh?: StaticObstacleBVH,
    hintY?: number,
    goalWorldPos?: THREE.Vector3,
  ): {
    entry: ReturnType<TownRoadGraph['findNearestRoadEntryPoint']>;
    nodePath: RoadNode[];
    chosenStartId: number;
  } {
    const entry = this.findNearestRoadEntryPoint(startX, startZ, staticBvh, hintY);
    const segEdge = this.getEdge(entry.segmentNodeA, entry.segmentNodeB);
    const onSeg =
      segEdge !== undefined &&
      Math.hypot(startX - entry.point.x, startZ - entry.point.z) <= segEdge.roadWidth * 0.72;

    const candIds: number[] = [];
    if (onSeg && segEdge?.oneWay) {
      // On a one-way edge (a -> b), vehicle must proceed forward to edge.b
      candIds.push(segEdge.b);
    } else {
      for (const id of [entry.segmentNodeA, entry.segmentNodeB, entry.nearestNode.id]) {
        if (!candIds.includes(id)) candIds.push(id);
      }
    }

    const fwdX = Math.sin(startYaw);
    const fwdZ = Math.cos(startYaw);

    let behindSegNodeId: number | undefined;
    if (onSeg && entry.segmentNodeA !== entry.segmentNodeB) {
      const sA = this.getNodeById(entry.segmentNodeA);
      const sB = this.getNodeById(entry.segmentNodeB);
      if (sA && sB) {
        const dotA = ((sA.x - startX) * fwdX + (sA.z - startZ) * fwdZ) / Math.max(1, Math.hypot(sA.x - startX, sA.z - startZ));
        const dotB = ((sB.x - startX) * fwdX + (sB.z - startZ) * fwdZ) / Math.max(1, Math.hypot(sB.x - startX, sB.z - startZ));
        if (dotA < -0.15 && dotB > 0.15) behindSegNodeId = sA.id;
        else if (dotB < -0.15 && dotA > 0.15) behindSegNodeId = sB.id;
      }
    }

    let bestPath: RoadNode[] = [];
    let bestStartId = entry.nearestNode.id;
    let bestCost = Infinity;

    for (const cid of candIds) {
      const avoidBack = onSeg && cid !== behindSegNodeId ? behindSegNodeId : undefined;
      let path = this.findNodePath(cid, goalNodeId, avoidBack, { x: fwdX, z: fwdZ });
      if (path.length === 0 && goalWorldPos) {
        const reach = this.findNearestReachableNode(goalWorldPos.x, goalWorldPos.z, cid, goalWorldPos.y);
        if (reach) path = this.findNodePath(cid, reach.id, avoidBack, { x: fwdX, z: fwdZ });
      }
      if (path.length === 0) continue;

      // Only drop path[0] if path[1] actually flows forward of the vehicle
      if (
        onSeg &&
        path.length >= 2 &&
        ((path[0].id === entry.segmentNodeA && path[1].id === entry.segmentNodeB) ||
          (path[0].id === entry.segmentNodeB && path[1].id === entry.segmentNodeA))
      ) {
        const prog = this.findDirectedEdgeProgress(startX, startZ, path[0], path[1]);
        const nextNode = path[1];
        const ndx = nextNode.x - startX;
        const ndz = nextNode.z - startZ;
        const nDist = Math.hypot(ndx, ndz) || 1;
        const nextDot = (ndx * fwdX + ndz * fwdZ) / nDist;
        if (prog.t > 0.05 && nextDot > -0.1) {
          path = path.slice(1);
        }
      }

      const first = path[0];
      const dx = first.x - startX;
      const dz = first.z - startZ;
      const distToFirst = Math.hypot(dx, dz);
      let turnPenalty = 0;
      if (distToFirst > 3.0) {
        const dot = (dx * fwdX + dz * fwdZ) / distToFirst;
        if (dot < -0.25) {
          turnPenalty = 240 + (-dot) * 160;
        } else if (dot < 0.25) {
          turnPenalty = (0.25 - dot) * 180;
        }
      }
      if (path.length >= 2) {
        const segX = path[1].x - path[0].x;
        const segZ = path[1].z - path[0].z;
        const segL = Math.hypot(segX, segZ);
        if (segL > 1.0 && (segX * fwdX + segZ * fwdZ) / segL < -0.35) {
          turnPenalty += 220;
        }
      }

      const cost = distToFirst + this.pathDistance(path) + turnPenalty;
      if (cost < bestCost) {
        bestCost = cost;
        bestPath = path;
        bestStartId = first.id;
      }
    }

    return {
      entry,
      nodePath: bestPath,
      chosenStartId: bestStartId,
    };
  }

  /**
   * Builds a shortest route from any world pose to a target lying on road segment (nodeAId, nodeBId),
   * avoiding behind-start backtracking and overshoot nodes past finalSpot.
   */
  public planSegmentTargetRoute(params: {
    startX: number;
    startZ: number;
    startYaw: number;
    nodeAId: number;
    nodeBId: number;
    finalSpot: THREE.Vector3;
    aggressive?: boolean;
    laneIndex?: number;
    staticBvh?: StaticObstacleBVH;
    hintY?: number;
  }): { waypoints: THREE.Vector3[]; routeNodeIds: number[]; entry: ReturnType<TownRoadGraph['findNearestRoadEntryPoint']> } {
    const {
      startX,
      startZ,
      startYaw,
      nodeAId,
      nodeBId,
      finalSpot,
      aggressive = false,
      laneIndex = 0,
      staticBvh,
      hintY,
    } = params;

    const entry = this.findNearestRoadEntryPoint(startX, startZ, staticBvh, hintY);
    const nodeA = this.getNodeById(nodeAId) ?? this.nodes[0];
    const nodeB = this.getNodeById(nodeBId) ?? nodeA;
    if (!nodeA || !nodeB) {
      return { waypoints: [finalSpot.clone()], routeNodeIds: [], entry };
    }

    const startPos = new THREE.Vector3(startX, entry.point.y, startZ);

    // Direct same-segment short-circuit: ONLY when target lies FORWARD along vehicle heading (never U-turn in-street!)
    const sameSeg =
      nodeA.id !== nodeB.id &&
      ((entry.segmentNodeA === nodeA.id && entry.segmentNodeB === nodeB.id) ||
        (entry.segmentNodeA === nodeB.id && entry.segmentNodeB === nodeA.id));
    if (sameSeg) {
      const targetEdge = this.getEdge(nodeA.id, nodeB.id);
      if (targetEdge && Math.hypot(startX - entry.point.x, startZ - entry.point.z) <= targetEdge.roadWidth * 0.72) {
        const toA = targetEdge.a;
        const toB = targetEdge.b;
        const nFrom = this.getNodeById(toA)!;
        const nTo = this.getNodeById(toB)!;
        const pStart = this.findDirectedEdgeProgress(startX, startZ, nFrom, nTo);
        const pEnd = this.findDirectedEdgeProgress(finalSpot.x, finalSpot.z, nFrom, nTo);
        const dirFrom = pEnd.t >= pStart.t ? nFrom : nTo;
        const dirTo = pEnd.t >= pStart.t ? nTo : nFrom;
        const dirDx = dirTo.x - dirFrom.x;
        const dirDz = dirTo.z - dirFrom.z;
        const dirLen = Math.hypot(dirDx, dirDz) || 1;
        const dirAlign = (dirDx * Math.sin(startYaw) + dirDz * Math.cos(startYaw)) / dirLen;
        if ((!targetEdge.oneWay || pEnd.t >= pStart.t - 0.04) && dirAlign > 0.2) {
          const progStart = this.findDirectedEdgeProgress(startX, startZ, dirFrom, dirTo);
          const progEnd = this.findDirectedEdgeProgress(finalSpot.x, finalSpot.z, dirFrom, dirTo);
          const segLen = targetEdge.length || 1;
          const remain = Math.max(0, (progEnd.t - progStart.t) * segLen);
          const offset = this.getEdgeLaneOffset(dirFrom.id, dirTo.id, aggressive, laneIndex);
          const wps: THREE.Vector3[] = [];
          if (remain > 18) {
            const steps = Math.min(3, Math.floor(remain / 16));
            for (let s = 1; s <= steps; s++) {
              const tMid = THREE.MathUtils.lerp(progStart.t, progEnd.t, s / (steps + 1));
              const pt = this.sampleDirectedEdge(dirFrom, dirTo, tMid);
              wps.push(new THREE.Vector3(pt.x - pt.tz * offset, pt.y, pt.z + pt.tx * offset));
            }
          }
          wps.push(finalSpot.clone());
          return {
            waypoints: wps,
            routeNodeIds: [dirFrom.id, dirTo.id],
            entry,
          };
        }

        // Target is BEHIND us on the same segment: route forward to aheadNode and loop around the block to behindNode
        if (dirAlign <= 0.2) {
          const behindNode = dirTo;
          const aheadNode = dirFrom;
          const aheadFwd = { x: Math.sin(startYaw), z: Math.cos(startYaw) };
          if (aheadNode.neighbors.length > 1) {
            const loopPath = this.findNodePath(aheadNode.id, behindNode.id, behindNode.id, aheadFwd);
            if (loopPath.length >= 3 && loopPath[1].id !== behindNode.id) {
              const turnPath = [behindNode, ...loopPath];
              const wps = this.buildSegmentArrivalWaypoints(
                turnPath,
                behindNode,
                aheadNode,
                finalSpot,
                aggressive,
                laneIndex,
                startPos,
              );
              pruneLeadingWaypoints(startPos, startYaw, wps, staticBvh);
              pruneBacktrackSpikes(wps, staticBvh);
              if (wps.length === 0) wps.push(finalSpot.clone());
              const routeNodeIds = loopPath.map((n) => n.id);
              if (routeNodeIds[routeNodeIds.length - 1] !== aheadNode.id) {
                routeNodeIds.push(aheadNode.id);
              }
              return { waypoints: wps, routeNodeIds, entry };
            }
          }
        }
      }
    }

    if (nodeA.id === nodeB.id) {
      const opt = this.findOptimalNodePath(startX, startZ, startYaw, nodeA.id, staticBvh, hintY, finalSpot);
      const wps = this.buildLaneWaypoints(opt.nodePath, finalSpot, aggressive, laneIndex, startPos);
      pruneLeadingWaypoints(startPos, startYaw, wps, staticBvh);
      pruneBacktrackSpikes(wps, staticBvh);
      return { waypoints: wps, routeNodeIds: opt.nodePath.map((n) => n.id), entry: opt.entry };
    }

    const targetEdge = this.getEdge(nodeA.id, nodeB.id);
    const optA =
      targetEdge?.oneWay && nodeA.id !== targetEdge.a
        ? null
        : this.findOptimalNodePath(startX, startZ, startYaw, nodeA.id, staticBvh, hintY, finalSpot);
    const optB =
      targetEdge?.oneWay && nodeB.id !== targetEdge.a
        ? null
        : this.findOptimalNodePath(startX, startZ, startYaw, nodeB.id, staticBvh, hintY, finalSpot);

    const fwdX = Math.sin(startYaw);
    const fwdZ = Math.cos(startYaw);
    const scoreOpt = (
      opt: ReturnType<TownRoadGraph['findOptimalNodePath']> | null,
      endNode: RoadNode,
      farEndNode: RoadNode,
    ): number => {
      if (!opt || opt.nodePath.length === 0) return Infinity;
      const p = opt.nodePath;
      const f = p[0];
      const dx = f.x - startX;
      const dz = f.z - startZ;
      const d0 = Math.hypot(dx, dz);
      const dot0 = d0 > 3 ? (dx * fwdX + dz * fwdZ) / d0 : 1;
      const turnPen = dot0 < -0.15 ? 260 + (-dot0) * 140 : dot0 < 0.35 ? 65 : 0;

      // Penalize hairpin arrival angles at the target segment entry node (e.g. entering nodeB from nodeA then turning back onto nodeB->nodeA)
      let arrivalPen = 0;
      const outSample = this.sampleDirectedEdge(endNode, farEndNode, 0.05);
      let inX = fwdX;
      let inZ = fwdZ;
      if (p.length >= 2) {
        const prev = p[p.length - 2];
        if (prev.id === farEndNode.id) {
          arrivalPen = 520;
        } else {
          const inSample = this.sampleDirectedEdge(prev, endNode, 0.95);
          inX = inSample.tx;
          inZ = inSample.tz;
        }
      }
      if (arrivalPen === 0) {
        const arrDot = inX * outSample.tx + inZ * outSample.tz;
        if (arrDot < -0.65) arrivalPen = 520;
        else if (arrDot < -0.18) arrivalPen = 175;
      }

      const endGap = Math.hypot(finalSpot.x - endNode.x, finalSpot.z - endNode.z);
      return d0 + this.pathDistance(p) + endGap + turnPen + arrivalPen;
    };

    const costA = scoreOpt(optA, nodeA, nodeB);
    const costB = scoreOpt(optB, nodeB, nodeA);

    if (!Number.isFinite(costA) && !Number.isFinite(costB)) {
      const fallbackOpt = this.findOptimalNodePath(startX, startZ, startYaw, nodeA.id, staticBvh, hintY, finalSpot);
      const wps = this.buildLaneWaypoints(fallbackOpt.nodePath, finalSpot, aggressive, laneIndex, startPos);
      pruneLeadingWaypoints(startPos, startYaw, wps, staticBvh);
      pruneBacktrackSpikes(wps, staticBvh);
      return { waypoints: wps, routeNodeIds: fallbackOpt.nodePath.map((n) => n.id), entry };
    }

    let chosenPath = costA <= costB ? optA!.nodePath : optB!.nodePath;
    const entryNode = costA <= costB ? nodeA : nodeB;
    const farNode = costA <= costB ? nodeB : nodeA;

    if (
      chosenPath.length >= 2 &&
      chosenPath[chosenPath.length - 2].id === farNode.id &&
      chosenPath[chosenPath.length - 1].id === entryNode.id
    ) {
      chosenPath = chosenPath.slice(0, chosenPath.length - 1);
    }

    const wps = this.buildSegmentArrivalWaypoints(
      chosenPath,
      entryNode,
      farNode,
      finalSpot,
      aggressive,
      laneIndex,
      startPos,
    );
    pruneLeadingWaypoints(startPos, startYaw, wps, staticBvh);
    pruneBacktrackSpikes(wps, staticBvh);
    if (wps.length === 0) wps.push(finalSpot.clone());

    const routeNodeIds = chosenPath.map((n) => n.id);
    const lastId = routeNodeIds[routeNodeIds.length - 1];
    if (lastId !== undefined) {
      const otherId = lastId === nodeA.id ? nodeB.id : nodeA.id;
      if (!(routeNodeIds.length >= 2 && routeNodeIds[routeNodeIds.length - 2] === otherId) && otherId !== lastId) {
        routeNodeIds.push(otherId);
      }
    }

    return { waypoints: wps, routeNodeIds, entry };
  }

  /**
   * Forward path-ahead manipulation for moving pursuit/call targets:
   * preserves forward lane momentum through the next upcoming intersection anchor
   * and splices an around-the-block / multi-stop detour instead of forcing a sudden 180 U-turn.
   */
  public planForwardDetourRoute(params: {
    pos: THREE.Vector3;
    yaw: number;
    speed: number;
    currentWaypoints: THREE.Vector3[];
    waypointIndex: number;
    currentRouteNodeIds: number[];
    nodeAId: number;
    nodeBId: number;
    finalSpot: THREE.Vector3;
    aggressive?: boolean;
    laneIndex?: number;
    staticBvh?: StaticObstacleBVH;
    hintY?: number;
    stallCount?: number;
  }): {
    waypoints: THREE.Vector3[];
    routeNodeIds: number[];
    stops: THREE.Vector3[];
    mode: 'direct' | 'splice_ahead' | 'full_repath';
    entry: ReturnType<TownRoadGraph['findNearestRoadEntryPoint']>;
  } {
    const {
      pos,
      yaw,
      speed,
      currentWaypoints,
      waypointIndex,
      currentRouteNodeIds,
      nodeAId,
      nodeBId,
      finalSpot,
      aggressive = false,
      laneIndex = 0,
      staticBvh,
      hintY,
      stallCount = 0,
    } = params;

    const directRoute = this.planSegmentTargetRoute({
      startX: pos.x,
      startZ: pos.z,
      startYaw: yaw,
      nodeAId,
      nodeBId,
      finalSpot,
      aggressive,
      laneIndex,
      staticBvh,
      hintY,
    });

    const absSpeed = Math.abs(speed);
    if (stallCount > 0 || absSpeed <= 2.2) {
      return {
        waypoints: directRoute.waypoints,
        routeNodeIds: directRoute.routeNodeIds,
        stops: [finalSpot.clone()],
        mode: 'full_repath',
        entry: directRoute.entry,
      };
    }

    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    const wp0 = directRoute.waypoints[0];
    let firstDot = 1;
    if (wp0) {
      const dx0 = wp0.x - pos.x;
      const dz0 = wp0.z - pos.z;
      const l0 = Math.hypot(dx0, dz0);
      if (l0 > 1.5) firstDot = (dx0 * fwdX + dz0 * fwdZ) / l0;
    }

    const toFinalX = finalSpot.x - pos.x;
    const toFinalZ = finalSpot.z - pos.z;
    const toFinalLen = Math.hypot(toFinalX, toFinalZ);
    const finalDot = toFinalLen > 1.5 ? (toFinalX * fwdX + toFinalZ * fwdZ) / toFinalLen : 1;

    // Only accept direct route when BOTH the first waypoint AND overall route direction are cleanly forward
    if (firstDot >= 0.48 && (finalDot >= 0.08 || firstDot >= 0.68)) {
      return {
        waypoints: directRoute.waypoints,
        routeNodeIds: directRoute.routeNodeIds,
        stops: [finalSpot.clone()],
        mode: 'direct',
        entry: directRoute.entry,
      };
    }

    // Moving forward and target shifted behind/laterally -> pick ahead junction anchor
    const entry = directRoute.entry;
    const minAnchorProj = Math.max(5.5, absSpeed * 0.55);
    let anchorNode: RoadNode | undefined;
    let prevNode: RoadNode | undefined;
    let anchorRouteIdx = -1;

    for (let i = 0; i < currentRouteNodeIds.length; i++) {
      const cand = this.getNodeById(currentRouteNodeIds[i]);
      if (!cand) continue;
      const dx = cand.x - pos.x;
      const dz = cand.z - pos.z;
      const dist = Math.hypot(dx, dz);
      const fwdProj = dx * fwdX + dz * fwdZ;
      if (fwdProj >= minAnchorProj && dist <= 125 && (dist < 1e-3 || fwdProj / dist >= 0.35)) {
        anchorNode = cand;
        anchorRouteIdx = i;
        if (i > 0) prevNode = this.getNodeById(currentRouteNodeIds[i - 1]);
        break;
      }
    }

    if (!anchorNode) {
      const segA = this.getNodeById(entry.segmentNodeA);
      const segB = this.getNodeById(entry.segmentNodeB);
      if (segA && segB && segA.id !== segB.id) {
        const dotA = ((segA.x - pos.x) * fwdX + (segA.z - pos.z) * fwdZ) / Math.max(1, Math.hypot(segA.x - pos.x, segA.z - pos.z));
        const dotB = ((segB.x - pos.x) * fwdX + (segB.z - pos.z) * fwdZ) / Math.max(1, Math.hypot(segB.x - pos.x, segB.z - pos.z));
        if (dotA >= dotB && dotA > 0.2) {
          anchorNode = segA;
          prevNode = segB;
        } else if (dotB > 0.2) {
          anchorNode = segB;
          prevNode = segA;
        }
      }
    }

    if (!anchorNode) {
      let bestAheadScore = Infinity;
      for (const cand of this.nodes) {
        if (cand.neighbors.length < 2) continue;
        const dx = cand.x - pos.x;
        const dz = cand.z - pos.z;
        const d = Math.hypot(dx, dz);
        if (d < minAnchorProj || d > 95) continue;
        const dot = (dx * fwdX + dz * fwdZ) / d;
        if (dot < 0.45) continue;
        const sc = d + (1 - dot) * 35;
        if (sc < bestAheadScore) {
          bestAheadScore = sc;
          anchorNode = cand;
        }
      }
    }

    if (!anchorNode || anchorNode.neighbors.length < 2) {
      return {
        waypoints: directRoute.waypoints,
        routeNodeIds: directRoute.routeNodeIds,
        stops: [finalSpot.clone()],
        mode: 'full_repath',
        entry,
      };
    }

    const nodeA = this.getNodeById(nodeAId) ?? this.nodes[0];
    const nodeB = this.getNodeById(nodeBId) ?? nodeA;
    if (!nodeA || !nodeB) {
      return {
        waypoints: directRoute.waypoints,
        routeNodeIds: directRoute.routeNodeIds,
        stops: [finalSpot.clone()],
        mode: 'full_repath',
        entry,
      };
    }

    const anchorFwdDir = {
      x: anchorNode.x - pos.x,
      z: anchorNode.z - pos.z,
    };
    const targetEdge = this.getEdge(nodeA.id, nodeB.id);
    const preferFarSideFirst =
      prevNode !== undefined &&
      ((anchorNode.id === nodeA.id && prevNode.id === nodeB.id) ||
        (anchorNode.id === nodeB.id && prevNode.id === nodeA.id));

    let entryNode = nodeA;
    let farNode = nodeB;
    let suffixNodePath: RoadNode[] = [];

    if (preferFarSideFirst) {
      const loopPath = this.findNodePath(anchorNode.id, prevNode!.id, prevNode!.id, anchorFwdDir);
      if (loopPath.length >= 2) {
        suffixNodePath = loopPath;
        entryNode = prevNode!;
        farNode = anchorNode;
      }
    } else {
      const pA =
        targetEdge?.oneWay && nodeA.id !== targetEdge.a
          ? []
          : this.findNodePath(anchorNode.id, nodeA.id, prevNode?.id, anchorFwdDir);
      const pB =
        nodeB.id === nodeA.id || (targetEdge?.oneWay && nodeB.id !== targetEdge.a)
          ? pA
          : this.findNodePath(anchorNode.id, nodeB.id, prevNode?.id, anchorFwdDir);

      const cA = pA.length > 0 ? this.pathDistance(pA) + Math.hypot(finalSpot.x - nodeA.x, finalSpot.z - nodeA.z) : Infinity;
      const cB = pB.length > 0 ? this.pathDistance(pB) + Math.hypot(finalSpot.x - nodeB.x, finalSpot.z - nodeB.z) : Infinity;

      if (Number.isFinite(cA) || Number.isFinite(cB)) {
        if (cA <= cB) {
          suffixNodePath = pA;
          entryNode = nodeA;
          farNode = nodeB;
        } else {
          suffixNodePath = pB;
          entryNode = nodeB;
          farNode = nodeA;
        }
      }
    }

    if (suffixNodePath.length === 0) {
      return {
        waypoints: directRoute.waypoints,
        routeNodeIds: directRoute.routeNodeIds,
        stops: [finalSpot.clone()],
        mode: 'full_repath',
        entry,
      };
    }

    if (
      suffixNodePath.length >= 2 &&
      suffixNodePath[suffixNodePath.length - 2].id === farNode.id &&
      suffixNodePath[suffixNodePath.length - 1].id === entryNode.id
    ) {
      suffixNodePath = suffixNodePath.slice(0, suffixNodePath.length - 1);
    }

    const directApproxDist = this.pathDistance(
      directRoute.routeNodeIds
        .map((id) => this.getNodeById(id))
        .filter((n): n is RoadNode => Boolean(n)),
    );
    const detourDist =
      Math.hypot(anchorNode.x - pos.x, anchorNode.z - pos.z) + this.pathDistance(suffixNodePath);

    // Allow full around-the-block detours cleanly rather than dropping back into sudden U-turns
    if (detourDist > Math.max(440, directApproxDist * 3.5 + 260)) {
      return {
        waypoints: directRoute.waypoints,
        routeNodeIds: directRoute.routeNodeIds,
        stops: [finalSpot.clone()],
        mode: 'full_repath',
        entry,
      };
    }

    // Preserve forward waypoints up to the intersection anchor
    const prefixWps: THREE.Vector3[] = [];
    const anchorDirX = anchorNode.x - pos.x;
    const anchorDirZ = anchorNode.z - pos.z;
    const anchorDist = Math.hypot(anchorDirX, anchorDirZ) || 1;
    const aux = anchorDirX / anchorDist;
    const auz = anchorDirZ / anchorDist;

    for (let i = waypointIndex; i < currentWaypoints.length; i++) {
      const wp = currentWaypoints[i];
      const projAlong = (wp.x - pos.x) * aux + (wp.z - pos.z) * auz;
      if (projAlong > anchorDist - 4.0) break;
      if (projAlong > 1.0) {
        prefixWps.push(wp.clone());
      }
    }

    // Build curved arrival leg starting smoothly from [prevNode?, ...suffixNodePath]
    const fullTurnPath =
      prevNode && suffixNodePath[0]?.id === anchorNode.id && suffixNodePath[1]?.id !== prevNode.id
        ? [prevNode, ...suffixNodePath]
        : suffixNodePath;
    const suffixWps = this.buildSegmentArrivalWaypoints(
      fullTurnPath,
      entryNode,
      farNode,
      finalSpot,
      aggressive,
      laneIndex,
      pos,
    );

    // Filter any suffix waypoint that falls behind the preserved prefix end
    const prefixTail = prefixWps.length > 0 ? prefixWps[prefixWps.length - 1] : pos;
    const filteredSuffix: THREE.Vector3[] = [];
    for (const swp of suffixWps) {
      if (filteredSuffix.length === 0) {
        if (prefixWps.length > 0 && swp.distanceToSquared(prefixTail) < 4.0 * 4.0) continue;
        const sd = Math.hypot(swp.x - prefixTail.x, swp.z - prefixTail.z);
        if (sd > 2.5 && ((swp.x - prefixTail.x) * fwdX + (swp.z - prefixTail.z) * fwdZ) / sd < -0.55) {
          continue;
        }
      }
      filteredSuffix.push(swp);
    }

    const splicedWps = [...prefixWps, ...(filteredSuffix.length > 0 ? filteredSuffix : suffixWps)];
    pruneLeadingWaypoints(pos, yaw, splicedWps, staticBvh);
    pruneBacktrackSpikes(splicedWps, staticBvh);
    if (splicedWps.length === 0) splicedWps.push(finalSpot.clone());

    const splicedNodeIds: number[] = [];
    if (anchorRouteIdx > 0) {
      for (let i = 0; i < anchorRouteIdx; i++) {
        const nid = currentRouteNodeIds[i];
        if (splicedNodeIds[splicedNodeIds.length - 1] !== nid) splicedNodeIds.push(nid);
      }
    } else if (prevNode) {
      splicedNodeIds.push(prevNode.id);
    }
    for (const sn of suffixNodePath) {
      if (splicedNodeIds[splicedNodeIds.length - 1] !== sn.id) splicedNodeIds.push(sn.id);
    }
    const lastId = splicedNodeIds[splicedNodeIds.length - 1];
    if (lastId !== undefined) {
      const otherId = lastId === nodeA.id ? nodeB.id : nodeA.id;
      if (otherId !== lastId && splicedNodeIds[splicedNodeIds.length - 2] !== otherId) {
        splicedNodeIds.push(otherId);
      }
    }

    // Build multi-stop markers (ahead anchor + up to 2 turn junctions + final spot)
    const stops: THREE.Vector3[] = [new THREE.Vector3(anchorNode.x, anchorNode.y, anchorNode.z)];
    for (let k = 1; k < suffixNodePath.length && stops.length < 3; k++) {
      const n = suffixNodePath[k];
      if (n.nodeType !== 'join') {
        stops.push(new THREE.Vector3(n.x, n.y, n.z));
      }
    }
    stops.push(finalSpot.clone());

    return {
      waypoints: splicedWps,
      routeNodeIds: splicedNodeIds,
      stops,
      mode: 'splice_ahead',
      entry,
    };
  }

  private buildSegmentArrivalWaypoints(
    chosenPath: RoadNode[],
    entryNode: RoadNode,
    farNode: RoadNode,
    finalSpot: THREE.Vector3,
    aggressive: boolean,
    laneIndex: number,
    startPos?: THREE.Vector3,
  ): THREE.Vector3[] {
    const approachNode = chosenPath[chosenPath.length - 1] ?? entryNode;
    const targetEnd = approachNode.id === entryNode.id ? farNode : entryNode;
    const edge = this.getEdge(approachNode.id, targetEnd.id);
    const offset = this.getEdgeLaneOffset(approachNode.id, targetEnd.id, aggressive, laneIndex);

    // If vehicle is ALREADY past approachNode along approachNode -> targetEnd, avoid pushing approachNode behind it
    const wps =
      chosenPath.length === 1 && startPos
        ? []
        : this.buildLaneWaypoints(chosenPath, undefined, aggressive, laneIndex, startPos);

    // Smooth corner turn arc from prevNode -> approachNode onto approachNode -> targetEnd
    if (chosenPath.length >= 2 && wps.length > 0) {
      const prevNode = chosenPath[chosenPath.length - 2];
      const prevEdge = this.getEdge(prevNode.id, approachNode.id);
      const prevOffset = this.getEdgeLaneOffset(prevNode.id, approachNode.id, aggressive, laneIndex);
      const prevSample = this.sampleDirectedEdge(prevNode, approachNode, 0.95);
      const nextSample = this.sampleDirectedEdge(approachNode, targetEnd, 0.05);
      const exitRx = -prevSample.tz * prevOffset;
      const exitRz = prevSample.tx * prevOffset;
      const nrx = -nextSample.tz * offset;
      const nrz = nextSample.tx * offset;
      const turnDot = prevSample.tx * nextSample.tx + prevSample.tz * nextSample.tz;
      const edgeLen = edge?.length ?? (Math.hypot(targetEnd.x - approachNode.x, targetEnd.z - approachNode.z) || 1);
      const targetProj = this.findDirectedEdgeProgress(finalSpot.x, finalSpot.z, approachNode, targetEnd);
      if (approachNode.nodeType !== 'join' && turnDot <= 0.94 && targetProj.t > 0.08) {
        const lastWp = wps[wps.length - 1];
        const trim = Math.min(
          Math.max(8.5, (edge?.roadWidth ?? prevEdge?.roadWidth ?? this.roadWidth) * 0.62),
          edgeLen * 0.28,
          targetProj.t * edgeLen * 0.82,
        );
        if (trim > 1.5) {
          const nextAfter = this.sampleDirectedEdge(approachNode, targetEnd, trim / edgeLen);
          const nextStartX = nextAfter.x - nextAfter.tz * offset;
          const nextStartZ = nextAfter.z + nextAfter.tx * offset;
          const apexX = approachNode.x + (exitRx + nrx) * 0.52;
          const apexZ = approachNode.z + (exitRz + nrz) * 0.52;
          for (const tArc of [0.34, 0.68]) {
            const mt = 1 - tArc;
            const ax = mt * mt * lastWp.x + 2 * mt * tArc * apexX + tArc * tArc * nextStartX;
            const az = mt * mt * lastWp.z + 2 * mt * tArc * apexZ + tArc * tArc * nextStartZ;
            wps.push(new THREE.Vector3(ax, approachNode.y, az));
          }
        }
      }
    }

    const startTOnFinal =
      startPos && chosenPath.length <= 1
        ? this.findDirectedEdgeProgress(startPos.x, startPos.z, approachNode, targetEnd).t
        : 0;

    if (edge && edge.ctrlX !== undefined && edge.ctrlZ !== undefined) {
      const proj = distToEdge2D(
        finalSpot.x,
        finalSpot.z,
        approachNode.x,
        approachNode.z,
        targetEnd.x,
        targetEnd.z,
        edge.ctrlX,
        edge.ctrlZ,
      );
      const minT = chosenPath.length <= 1 && startTOnFinal > 0.04 ? startTOnFinal + 0.02 : 0;
      if (proj.t > minT) {
        const steps = Math.max(1, Math.round((proj.t - minT) * 6));
        for (let s = 1; s <= steps; s++) {
          const ts = THREE.MathUtils.lerp(minT, proj.t, s / steps);
          const p = this.sampleDirectedEdge(approachNode, targetEnd, ts);
          const rx = -p.tz * offset;
          const rz = p.tx * offset;
          const pt = new THREE.Vector3(p.x + rx, p.y, p.z + rz);
          if (s === steps && pt.distanceToSquared(finalSpot) < 2.4 * 2.4) continue;
          wps.push(pt);
        }
      }
    } else {
      const segDx = targetEnd.x - approachNode.x;
      const segDz = targetEnd.z - approachNode.z;
      const segLen = Math.hypot(segDx, segDz);

      if (segLen > 1) {
        const ux = segDx / segLen;
        const uz = segDz / segLen;
        const rx = -uz * offset;
        const rz = ux * offset;
        const minAlong = chosenPath.length <= 1 && startTOnFinal > 0.04 ? startTOnFinal * segLen + 2.0 : 0;
        const proj = THREE.MathUtils.clamp(
          (finalSpot.x - approachNode.x) * ux + (finalSpot.z - approachNode.z) * uz,
          0,
          segLen,
        );
        if (proj - minAlong > 12) {
          const span = proj - minAlong;
          const stepDist = Math.min(span - 4, 16);
          const count = Math.max(1, Math.floor(span / Math.max(4, stepDist)));
          for (let k = 1; k <= count; k++) {
            const along = minAlong + Math.min(span, (span * k) / (count + 0.25));
            const tMid = along / segLen;
            const midY = sampleEdgeElevation(approachNode.y, targetEnd.y, tMid, segLen).y;
            wps.push(
              new THREE.Vector3(
                approachNode.x + ux * along + rx,
                midY,
                approachNode.z + uz * along + rz,
              ),
            );
          }
        }
        if (proj > minAlong + 2.0) {
          const tProj = proj / segLen;
          const endY = sampleEdgeElevation(approachNode.y, targetEnd.y, tProj, segLen).y;
          const laneEnd = new THREE.Vector3(
            approachNode.x + ux * proj + rx,
            endY,
            approachNode.z + uz * proj + rz,
          );
          if (laneEnd.distanceToSquared(finalSpot) > 2.4 * 2.4) {
            wps.push(laneEnd);
          }
        }
      }
    }

    wps.push(finalSpot.clone());
    return wps;
  }

  public buildRouteToSegmentSpot(
    startNodeId: number,
    nodeAId: number,
    nodeBId: number,
    finalSpot: THREE.Vector3,
    aggressive = false,
    laneIndex = 0,
    startPos?: THREE.Vector3,
  ): THREE.Vector3[] {
    const nodeA = this.getNodeById(nodeAId) ?? this.nodes[0];
    const nodeB = this.getNodeById(nodeBId) ?? nodeA;
    if (!nodeA || !nodeB) return [finalSpot.clone()];

    const targetEdge = this.getEdge(nodeA.id, nodeB.id);
    const pathA =
      targetEdge?.oneWay && nodeA.id !== targetEdge.a
        ? []
        : this.findNodePath(startNodeId, nodeA.id);
    const pathB =
      nodeB.id === nodeA.id || (targetEdge?.oneWay && nodeB.id !== targetEdge.a)
        ? pathA
        : this.findNodePath(startNodeId, nodeB.id);

    if (pathA.length === 0 && pathB.length === 0) {
      const nearestReachable = this.findNearestReachableNode(
        finalSpot.x,
        finalSpot.z,
        startNodeId,
        finalSpot.y,
      );
      if (!nearestReachable) return [finalSpot.clone()];
      const fallbackPath = this.findNodePath(startNodeId, nearestReachable.id);
      return this.buildLaneWaypoints(fallbackPath, finalSpot, aggressive, laneIndex, startPos);
    }

    const costA =
      pathA.length > 0
        ? this.pathDistance(pathA) + Math.hypot(finalSpot.x - nodeA.x, finalSpot.z - nodeA.z)
        : Infinity;
    const costB =
      pathB.length > 0
        ? this.pathDistance(pathB) + Math.hypot(finalSpot.x - nodeB.x, finalSpot.z - nodeB.z)
        : Infinity;

    let chosenPath = costA <= costB ? pathA : pathB;
    const entryNode = costA <= costB ? nodeA : nodeB;
    const farNode = costA <= costB ? nodeB : nodeA;

    if (
      chosenPath.length >= 2 &&
      chosenPath[chosenPath.length - 2].id === farNode.id &&
      chosenPath[chosenPath.length - 1].id === entryNode.id
    ) {
      chosenPath = chosenPath.slice(0, chosenPath.length - 1);
    }

    return this.buildSegmentArrivalWaypoints(
      chosenPath,
      entryNode,
      farNode,
      finalSpot,
      aggressive,
      laneIndex,
      startPos,
    );
  }

  public buildLaneWaypoints(
    nodePath: RoadNode[],
    finalSpot?: THREE.Vector3,
    aggressive = false,
    laneIndex = 0,
    startPos?: THREE.Vector3,
  ): THREE.Vector3[] {
    if (nodePath.length === 0) return finalSpot ? [finalSpot.clone()] : [];
    if (nodePath.length === 1) {
      const onlyNode = nodePath[0];
      if (finalSpot) {
        if (startPos && startPos.distanceToSquared(finalSpot) < startPos.distanceToSquared(onlyNode)) {
          return [finalSpot.clone()];
        }
        return [new THREE.Vector3(onlyNode.x, onlyNode.y, onlyNode.z), finalSpot.clone()];
      }
      return [new THREE.Vector3(onlyNode.x, onlyNode.y, onlyNode.z)];
    }

    const waypoints: THREE.Vector3[] = [];
    let startEdgeMinT = 0;
    if (startPos) {
      const e0 = this.getEdge(nodePath[0].id, nodePath[1].id);
      const p0 = this.findDirectedEdgeProgress(startPos.x, startPos.z, nodePath[0], nodePath[1]);
      if (e0 && Math.hypot(startPos.x - p0.projX, startPos.z - p0.projZ) < e0.roadWidth * 0.85 && p0.t > 0.03) {
        startEdgeMinT = p0.t + 0.02;
      }
    }

    let finalEdgeStopT = 1.0;
    if (finalSpot && nodePath.length >= 2) {
      const aLast = nodePath[nodePath.length - 2];
      const bLast = nodePath[nodePath.length - 1];
      const eLast = this.getEdge(aLast.id, bLast.id);
      const pLast = this.findDirectedEdgeProgress(finalSpot.x, finalSpot.z, aLast, bLast);
      if (
        eLast &&
        pLast.t <= 0.96 &&
        Math.hypot(finalSpot.x - pLast.projX, finalSpot.z - pLast.projZ) <= eLast.roadWidth * 1.05
      ) {
        finalEdgeStopT = THREE.MathUtils.clamp(pLast.t, 0, 1);
      }
    }

    for (let i = 0; i < nodePath.length - 1; i++) {
      const a = nodePath[i];
      const b = nodePath[i + 1];
      const edge = this.getEdge(a.id, b.id);
      const edgeLen = edge?.length ?? (Math.hypot(b.x - a.x, b.z - a.z) || 1);
      const offset = this.getEdgeLaneOffset(a.id, b.id, aggressive, laneIndex);
      const isSlope = Math.abs(b.y - a.y) > 0.35;
      const minT = i === 0 ? startEdgeMinT : 0;
      const maxT = i === nodePath.length - 2 ? finalEdgeStopT : 1.0;

      let exitX = b.x;
      let exitZ = b.z;
      let exitRx = 0;
      let exitRz = 0;
      let exitTx = 0;
      let exitTz = 1;

      if (edge && edge.ctrlX !== undefined && edge.ctrlZ !== undefined) {
        const subCount = 6;
        for (let s = 1; s < subCount; s++) {
          const t = THREE.MathUtils.lerp(0.1, 0.9, (s - 1) / (subCount - 2));
          if (t < minT || t > maxT) continue;
          const p = this.sampleDirectedEdge(a, b, t);
          const rx = -p.tz * offset;
          const rz = p.tx * offset;
          waypoints.push(new THREE.Vector3(p.x + rx, p.y, p.z + rz));
          exitX = p.x + rx;
          exitZ = p.z + rz;
          exitRx = rx;
          exitRz = rz;
          exitTx = p.tx;
          exitTz = p.tz;
        }
      } else if (isSlope) {
        const subCount = 5;
        for (let s = 1; s < subCount; s++) {
          const t = THREE.MathUtils.lerp(0.14, 0.86, (s - 1) / (subCount - 2));
          if (t < minT || t > maxT) continue;
          const p = this.sampleDirectedEdge(a, b, t);
          const rx = -p.tz * offset;
          const rz = p.tx * offset;
          waypoints.push(new THREE.Vector3(p.x + rx, p.y, p.z + rz));
          exitX = p.x + rx;
          exitZ = p.z + rz;
          exitRx = rx;
          exitRz = rz;
          exitTx = p.tx;
          exitTz = p.tz;
        }
      } else {
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const ux = dx / edgeLen;
        const uz = dz / edgeLen;
        const rx = -uz * offset;
        const rz = ux * offset;
        const edgeW = edge?.roadWidth ?? this.roadWidth;
        const trim = Math.min(Math.max(8.5, edgeW * 0.62), edgeLen * 0.28);
        const tTrim = trim / edgeLen;

        if (tTrim >= minT && tTrim <= maxT) {
          const yEntry = THREE.MathUtils.lerp(a.y, b.y, tTrim);
          waypoints.push(new THREE.Vector3(a.x + ux * trim + rx, yEntry, a.z + uz * trim + rz));
        }
        if (edgeLen > 42 && 0.5 >= minT && 0.5 <= maxT) {
          const midPt = new THREE.Vector3(
            a.x + dx * 0.5 + rx,
            (a.y + b.y) * 0.5,
            a.z + dz * 0.5 + rz,
          );
          waypoints.push(midPt);
        }
        const tPre = 1 - tTrim;
        const yExit = THREE.MathUtils.lerp(a.y, b.y, tPre);
        const preTurnPt = new THREE.Vector3(b.x - ux * trim + rx, yExit, b.z - uz * trim + rz);
        if (tPre >= minT && tPre <= maxT) {
          waypoints.push(preTurnPt);
        } else if (maxT < tPre && maxT > minT) {
          const clampedPt = new THREE.Vector3(
            a.x + dx * maxT + rx,
            THREE.MathUtils.lerp(a.y, b.y, maxT),
            a.z + dz * maxT + rz,
          );
          if (!finalSpot || clampedPt.distanceToSquared(finalSpot) > 2.4 * 2.4) {
            waypoints.push(clampedPt);
          }
        }
        const effT = minT > tPre ? minT : tPre;
        const exitSample = this.sampleDirectedEdge(a, b, Math.min(maxT, effT));
        exitX = exitSample.x - exitSample.tz * offset;
        exitZ = exitSample.z + exitSample.tx * offset;
        exitRx = rx;
        exitRz = rz;
        exitTx = ux;
        exitTz = uz;
      }

      if (i < nodePath.length - 2) {
        const c = nodePath[i + 2];
        const nextEdge = this.getEdge(b.id, c.id);
        const nextOffset = this.getEdgeLaneOffset(b.id, c.id, aggressive, laneIndex);
        const nextSample = this.sampleDirectedEdge(b, c, 0.05);
        const nrx = -nextSample.tz * nextOffset;
        const nrz = nextSample.tx * nextOffset;
        const turnDot = exitTx * nextSample.tx + exitTz * nextSample.tz;
        const nextMaxT = i === nodePath.length - 3 ? finalEdgeStopT : 1.0;

        if (b.nodeType === 'join' || turnDot > 0.94) {
          const avgRx = (exitRx + nrx) * 0.5;
          const avgRz = (exitRz + nrz) * 0.5;
          waypoints.push(new THREE.Vector3(b.x + avgRx, b.y, b.z + avgRz));
        } else if (nextMaxT > 0.08) {
          const nextEdgeLen = nextEdge?.length ?? (Math.hypot(c.x - b.x, c.z - b.z) || 1);
          const nextTrim = Math.min(
            Math.max(8.5, (nextEdge?.roadWidth ?? this.roadWidth) * 0.62),
            nextEdgeLen * 0.28,
            nextMaxT * nextEdgeLen * 0.82,
          );
          if (nextTrim > 1.5) {
            const nextAfter = this.sampleDirectedEdge(b, c, nextTrim / nextEdgeLen);
            const nextStartX = nextAfter.x - nextAfter.tz * nextOffset;
            const nextStartZ = nextAfter.z + nextAfter.tx * nextOffset;
            const apexX = b.x + (exitRx + nrx) * 0.52;
            const apexZ = b.z + (exitRz + nrz) * 0.52;
            for (const tArc of [0.34, 0.68]) {
              const mt = 1 - tArc;
              const ax = mt * mt * exitX + 2 * mt * tArc * apexX + tArc * tArc * nextStartX;
              const az = mt * mt * exitZ + 2 * mt * tArc * apexZ + tArc * tArc * nextStartZ;
              waypoints.push(new THREE.Vector3(ax, b.y, az));
            }
          }
        }
      }
    }

    if (finalSpot) {
      const last = waypoints[waypoints.length - 1];
      const finalNode = nodePath[nodePath.length - 1];
      if (last && finalEdgeStopT >= 0.96) {
        const dx = Math.abs(finalSpot.x - last.x);
        const dz = Math.abs(finalSpot.z - last.z);
        const dLastFinal = Math.hypot(finalSpot.x - last.x, finalSpot.z - last.z);
        const dLastNode = Math.hypot(finalNode.x - last.x, finalNode.z - last.z);
        const forwardPastNode =
          (finalSpot.x - finalNode.x) * (finalNode.x - last.x) +
            (finalSpot.z - finalNode.z) * (finalNode.z - last.z) >=
          -2.0;
        if (dx > 6.5 && dz > 6.5 && dLastFinal > dLastNode + 2.0 && forwardPastNode) {
          waypoints.push(new THREE.Vector3(finalNode.x, finalNode.y, finalNode.z));
        }
      }
      waypoints.push(finalSpot.clone());
    }

    return waypoints;
  }

  public generateRandomCrimeSpot(rng: () => number = Math.random): CrimeSpot {
    const candidates: CrimeSpot[] = [];

    for (let idx = 0; idx < this.edges.length; idx++) {
      const e = this.edges[idx];
      if (e.length < 20 || e.isBridge) continue;
      const nodeA = this.getNodeById(e.a);
      const nodeB = this.getNodeById(e.b);
      if (!nodeA || !nodeB) continue;
      if (
        Math.abs(nodeA.y - this.roadSurfaceY) > 0.6 ||
        Math.abs(nodeB.y - this.roadSurfaceY) > 0.6
      ) {
        continue;
      }

      const t = 0.25 + rng() * 0.5;
      const sampled = this.sampleDirectedEdge(nodeA, nodeB, t);
      const baseX = sampled.x;
      const baseZ = sampled.z;
      const side = rng() < 0.5 ? 1 : -1;

      const perpX = -sampled.tz;
      const perpZ = sampled.tx;
      const halfW = e.roadWidth * 0.5;
      const crimeX = baseX + perpX * side * (halfW + 2.4);
      const crimeZ = baseZ + perpZ * side * (halfW + 2.4);

      const nearApron = this.stationZones.some(
        (z) =>
          Math.abs(crimeX - z.cx) < z.width * 0.85 &&
          Math.abs(crimeZ - z.cz) < z.depth * 0.72,
      );
      if (nearApron) continue;

      const laneOff = this.getEdgeLaneOffset(nodeA.id, nodeB.id, false);
      const roadPullOverPos = new THREE.Vector3(
        baseX + perpX * side * (laneOff + 0.85),
        sampled.y,
        baseZ + perpZ * side * (laneOff + 0.85),
      );
      const dirSign = side > 0 ? 1 : -1;
      const roadPullOverYaw = Math.atan2(sampled.tx * dirSign, sampled.tz * dirSign);

      candidates.push({
        x: crimeX,
        z: crimeZ,
        district: this.districts[idx % this.districts.length],
        nearestNodeId: t < 0.5 ? nodeA.id : nodeB.id,
        segmentNodeA: nodeA.id,
        segmentNodeB: nodeB.id,
        roadPullOverPos,
        roadPullOverYaw,
      });
    }

    if (candidates.length === 0) {
      const fallback = this.nodes[0] ?? { id: 0, x: 0, y: this.roadSurfaceY, z: 0 };
      return {
        x: fallback.x + 8,
        z: fallback.z + 8,
        district: this.districts[0] ?? 'Metro District',
        nearestNodeId: fallback.id,
        segmentNodeA: fallback.id,
        segmentNodeB: fallback.id,
        roadPullOverPos: new THREE.Vector3(fallback.x, fallback.y, fallback.z),
        roadPullOverYaw: 0,
      };
    }

    return candidates[Math.floor(rng() * candidates.length)];
  }
}

