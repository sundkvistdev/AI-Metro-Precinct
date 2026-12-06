import * as THREE from 'three';
import { StaticObstacleBVH } from './bvh';
import { LaneCorridorContext } from './roadGraph';
import { PedestrianActor } from './simActors';
import { normalizeAngle } from './vehiclePhysics';

export interface AvoidanceVehicleProxy {
  id: string;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  halfW: number;
  halfL: number;
}

export interface AvoidanceResult {
  desiredYaw: number;
  speedCap: number;
  nextSteerBias: number;
  wallBlocked: boolean;
  vehicleBlocked: boolean;
  rearClear: boolean;
  rearImmediateBlocked: boolean;
  frontEscapeClear: boolean;
  preferredTurnDir: 1 | -1;
  preferredReverseDir: 1 | -1;
  frontWallDist?: number;
  goalClearDist?: number;
}

const STEER_CANDIDATE_OFFSETS = [0, 0.14, -0.14, 0.3, -0.3, 0.48, -0.48, 0.68, -0.68];
const WALL_ESCAPE_YAW_OFFSETS = [0.55, -0.55, 0.92, -0.92, 1.32, -1.32];
const PREDICT_TIMES = [0.35, 0.72, 1.08];

/**
 * Computes pure-pursuit path lookahead without cutting across sharp building corners.
 */
export function computePurePursuitLookahead(
  pos: THREE.Vector3,
  waypoints: THREE.Vector3[],
  waypointIndex: number,
  lookaheadDist: number,
): { targetX: number; targetZ: number } {
  const start = waypoints[waypointIndex];
  if (!start) return { targetX: pos.x, targetZ: pos.z };

  let accum = Math.hypot(start.x - pos.x, start.z - pos.z);
  if (accum >= lookaheadDist || waypointIndex >= waypoints.length - 1) {
    return { targetX: start.x, targetZ: start.z };
  }

  let prevDirX = start.x - pos.x;
  let prevDirZ = start.z - pos.z;
  const prevLen = Math.hypot(prevDirX, prevDirZ);
  if (prevLen > 0.01) {
    prevDirX /= prevLen;
    prevDirZ /= prevLen;
  }

  for (let i = waypointIndex; i < waypoints.length - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    const segDx = b.x - a.x;
    const segDz = b.z - a.z;
    const segLen = Math.hypot(segDx, segDz);

    // Do not look past a sharp bend before reaching the turn waypoint
    if (segLen > 0.5 && prevLen > 0.5) {
      const dot = (segDx / segLen) * prevDirX + (segDz / segLen) * prevDirZ;
      if (dot < 0.72) {
        return { targetX: a.x, targetZ: a.z };
      }
    }

    if (accum + segLen >= lookaheadDist) {
      const t = THREE.MathUtils.clamp((lookaheadDist - accum) / Math.max(0.01, segLen), 0, 1);
      return {
        targetX: a.x + segDx * t,
        targetZ: a.z + segDz * t,
      };
    }

    accum += segLen;
    if (segLen > 0.01) {
      prevDirX = segDx / segLen;
      prevDirZ = segDz / segLen;
    }
  }

  const last = waypoints[waypoints.length - 1];
  return { targetX: last.x, targetZ: last.z };
}

/**
 * Multi-waypoint kinematic corner braking cap so vehicles slow down BEFORE intersections & curves.
 */
export function computeUpcomingCornerSpeedCap(
  pos: THREE.Vector3,
  yaw: number,
  waypoints: THREE.Vector3[],
  waypointIndex: number,
  maxCruise: number,
  recklessness: number,
  lookaheadDist = 38,
): number {
  if (waypointIndex >= waypoints.length - 1) return maxCruise;

  const first = waypoints[waypointIndex];
  const d0 = Math.hypot(first.x - pos.x, first.z - pos.z);
  let totalDist = d0;
  let allowedSpeed = maxCruise;

  const cornerLatAccel = THREE.MathUtils.lerp(6.4, 10.2, recklessness);
  const comfortBrake = THREE.MathUtils.lerp(6.4, 9.2, recklessness);

  // Also check heading change into the first segment if already close to the corner
  if (d0 > 0.4) {
    const segYaw = Math.atan2(first.x - pos.x, first.z - pos.z);
    const entryBend = Math.abs(normalizeAngle(segYaw - yaw));
    if (entryBend > 0.32) {
      const estRadius = THREE.MathUtils.clamp(11.0 / Math.max(0.32, entryBend), 5.6, 36);
      const vCorner = Math.sqrt(cornerLatAccel * estRadius);
      allowedSpeed = Math.min(allowedSpeed, Math.max(4.8, vCorner));
    }
  }

  for (let i = waypointIndex; i < waypoints.length - 1 && totalDist < lookaheadDist; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    const segDx = b.x - a.x;
    const segDz = b.z - a.z;
    const segLen = Math.hypot(segDx, segDz);
    if (segLen < 0.4) continue;

    const dirA = Math.atan2(segDx, segDz);

    // Accumulate bend over ~12m chord ahead to catch both single 90° turns & curved road subdivisions
    let chordDist = 0;
    let endPt = b;
    for (let j = i + 1; j < waypoints.length - 1 && chordDist < 12; j++) {
      const p0 = waypoints[j];
      const p1 = waypoints[j + 1];
      chordDist += Math.hypot(p1.x - p0.x, p1.z - p0.z);
      endPt = p1;
      if (chordDist >= 5.5) {
        const chordDx = endPt.x - b.x;
        const chordDz = endPt.z - b.z;
        if (chordDx * chordDx + chordDz * chordDz > 4) {
          const chordYaw = Math.atan2(chordDx, chordDz);
          const bend = Math.abs(normalizeAngle(chordYaw - dirA));
          if (bend > 0.28) {
            const estRadius = THREE.MathUtils.clamp(
              Math.max(8.5, chordDist) / Math.max(0.28, bend),
              5.8,
              44,
            );
            const vCorner = Math.sqrt(cornerLatAccel * estRadius);
            const brakeDist = Math.max(0, totalDist + segLen - 3.5);
            const vEntry = Math.sqrt(vCorner * vCorner + 2 * comfortBrake * brakeDist);
            if (vEntry < allowedSpeed) {
              allowedSpeed = vEntry;
            }
          }
        }
      }
    }

    totalDist += segLen;
  }

  return Math.max(3.8, allowedSpeed);
}

/**
 * Goal-based predictive vehicle + obstacle collision avoidance with lane-aligned TTC & volumetric rear checks.
 */
export function computeAvoidanceSteerAndSpeed(params: {
  selfId: string;
  pos: THREE.Vector3;
  yaw: number;
  speed: number;
  selfHalfW: number;
  selfHalfL: number;
  baseDesiredYaw: number;
  baseSpeed: number;
  prevSteerBias: number;
  canOvertake: boolean;
  allVehicles: AvoidanceVehicleProxy[];
  pedestrians: PedestrianActor[];
  staticBvh: StaticObstacleBVH;
  dt: number;
  recklessness?: number;
  impatience?: number;
  targetVehicleId?: string;
  postReverseTimer?: number;
  postReverseDir?: 1 | -1;
  laneCorridor?: LaneCorridorContext | null;
}): AvoidanceResult {
  const {
    selfId,
    pos,
    yaw,
    speed,
    selfHalfW,
    selfHalfL,
    baseDesiredYaw,
    baseSpeed,
    prevSteerBias,
    canOvertake,
    allVehicles,
    pedestrians,
    staticBvh,
    dt,
    recklessness = 0,
    impatience = 0,
    targetVehicleId,
    postReverseTimer = 0,
    postReverseDir,
    laneCorridor = null,
  } = params;

  const fwdX = Math.sin(yaw);
  const fwdZ = Math.cos(yaw);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);

  let speedCap = baseSpeed;
  let wallBlocked = false;
  let vehicleBlocked = false;

  // 1. Volumetric bumper-width forward corridor + side feelers (extra 0.34m safety clearance around lampposts/signs)
  const rayLen = 7.6 + selfHalfL + Math.min(13.0, speed * 0.6);
  const castFromOffset = (latFrac: number, angleOffset: number, len: number) => {
    const ox = pos.x + rightX * (latFrac * selfHalfW * 0.9) + fwdX * (selfHalfL * 0.52);
    const oz = pos.z + rightZ * (latFrac * selfHalfW * 0.9) + fwdZ * (selfHalfL * 0.52);
    const a = yaw + angleOffset;
    const tx = ox + Math.sin(a) * len;
    const tz = oz + Math.cos(a) * len;
    return staticBvh.raycastSegment(ox, oz, tx, tz);
  };

  const frontStartX = pos.x + fwdX * (selfHalfL * 0.25);
  const frontStartZ = pos.z + fwdZ * (selfHalfL * 0.25);
  const frontCorridor = staticBvh.sweepCorridor(
    frontStartX,
    frontStartZ,
    fwdX,
    fwdZ,
    rayLen,
    selfHalfW + 0.28,
    0.34,
  );
  const lbRay = castFromOffset(1, 0.12, rayLen * 0.8);
  const rbRay = castFromOffset(-1, -0.12, rayLen * 0.8);
  const lWideRay = castFromOffset(0.78, 0.52, rayLen * 0.65);
  const rWideRay = castFromOffset(-0.78, -0.52, rayLen * 0.65);

  const frontWallDist = frontCorridor.clear ? rayLen : frontCorridor.t * rayLen;
  const lbDist = lbRay.clear ? rayLen * 0.8 : lbRay.t * rayLen * 0.8;
  const rbDist = rbRay.clear ? rayLen * 0.8 : rbRay.t * rayLen * 0.8;
  const minCornerDist = Math.min(lbDist, rbDist);
  const effectiveWallDist = Math.min(frontWallDist, minCornerDist + 0.45);
  const minFrontT = Math.min(frontCorridor.clear ? 1 : frontCorridor.t, lbRay.clear ? 1 : lbRay.t, rbRay.clear ? 1 : rbRay.t);

  // 2. Gather nearby vehicles for both front & rear checks
  const relevantVehicles: AvoidanceVehicleProxy[] = [];
  const nearSearchSq = (26 + speed * 0.95) ** 2;
  let minRearVehGap = Infinity;
  let minRearPosYawVehGap = Infinity;
  let minRearNegYawVehGap = Infinity;

  for (const other of allVehicles) {
    if (other.id === selfId) continue;
    const dx = other.x - pos.x;
    const dz = other.z - pos.z;
    const dSq = dx * dx + dz * dz;
    if (dSq > nearSearchSq) continue;

    // Check behind vehicle for safe reversing
    const backProj = -(dx * fwdX + dz * fwdZ);
    if (backProj > 0 && backProj < selfHalfL + other.halfL + 4.0) {
      const latProj = dx * rightX + dz * rightZ;
      const latMax = selfHalfW + other.halfW + 0.35;
      const gap = Math.max(0, backProj - (selfHalfL + other.halfL));
      if (Math.abs(latProj) < latMax) {
        if (gap < minRearVehGap) minRearVehGap = gap;
      }
      if (latProj < 0.4 && latProj > -(latMax + 1.4)) {
        if (gap < minRearPosYawVehGap) minRearPosYawVehGap = gap;
      }
      if (latProj > -0.4 && latProj < latMax + 1.4) {
        if (gap < minRearNegYawVehGap) minRearNegYawVehGap = gap;
      }
    }

    if (targetVehicleId && other.id === targetVehicleId && recklessness >= 0.7) {
      continue;
    }
    relevantVehicles.push(other);
  }

  // 3. True volumetric rear clearance (full bumper-width corridors + rear vehicles)
  const rearOriginOffset = selfHalfL * 0.3;
  const rearStartX = pos.x - fwdX * rearOriginOffset;
  const rearStartZ = pos.z - fwdZ * rearOriginOffset;
  const rearScanLen = selfHalfL * 0.7 + 3.4;

  const rearStraight = staticBvh.sweepCorridor(
    rearStartX,
    rearStartZ,
    -fwdX,
    -fwdZ,
    rearScanLen,
    selfHalfW + 0.16,
  );
  // Note: reverseTurnDir = +1 (omega > 0) swings tail along -sin(yaw + a), -cos(yaw + a)
  const rearPosYawSwing = staticBvh.sweepCorridor(
    rearStartX,
    rearStartZ,
    -Math.sin(yaw + 0.36),
    -Math.cos(yaw + 0.36),
    rearScanLen * 0.92,
    selfHalfW * 0.9,
  );
  // Note: reverseTurnDir = -1 (omega < 0) swings tail along -sin(yaw - a), -cos(yaw - a)
  const rearNegYawSwing = staticBvh.sweepCorridor(
    rearStartX,
    rearStartZ,
    -Math.sin(yaw - 0.36),
    -Math.cos(yaw - 0.36),
    rearScanLen * 0.92,
    selfHalfW * 0.9,
  );

  const toRearBumperDist = (sweepT: number, clear: boolean, len: number, vehGap: number) => {
    const staticBumper = Math.max(0, (clear ? len : sweepT * len) - selfHalfL * 0.7);
    return Math.min(staticBumper, vehGap);
  };

  const rearStraightBumper = toRearBumperDist(rearStraight.t, rearStraight.clear, rearScanLen, minRearVehGap);
  const rearPosYawBumper = toRearBumperDist(
    rearPosYawSwing.t,
    rearPosYawSwing.clear,
    rearScanLen * 0.92,
    minRearPosYawVehGap,
  );
  const rearNegYawBumper = toRearBumperDist(
    rearNegYawSwing.t,
    rearNegYawSwing.clear,
    rearScanLen * 0.92,
    minRearNegYawVehGap,
  );

  const rearImmediateBlocked =
    rearStraightBumper < 0.56 && Math.max(rearPosYawBumper, rearNegYawBumper) < 0.78;
  const rearClear =
    rearStraightBumper >= 1.25 ||
    (rearStraightBumper >= 0.72 && Math.max(rearPosYawBumper, rearNegYawBumper) >= 1.75);

  // 4. Evaluate front-wall distance & speed capping
  const goalErr = normalizeAngle(baseDesiredYaw - yaw);
  const goalSweep = staticBvh.sweepCorridor(
    pos.x,
    pos.z,
    Math.sin(baseDesiredYaw),
    Math.cos(baseDesiredYaw),
    Math.min(8.5, rayLen),
    selfHalfW + 0.22,
  );
  const goalClearDist = goalSweep.clear ? Math.min(8.5, rayLen) : goalSweep.t * Math.min(8.5, rayLen);

  // Check wide forward escape sweeps at +/- 0.68 rad around current yaw
  const posEscapeSweep = staticBvh.sweepCorridor(
    frontStartX,
    frontStartZ,
    Math.sin(yaw + 0.68),
    Math.cos(yaw + 0.68),
    7.2,
    selfHalfW + 0.2,
  );
  const negEscapeSweep = staticBvh.sweepCorridor(
    frontStartX,
    frontStartZ,
    Math.sin(yaw - 0.68),
    Math.cos(yaw - 0.68),
    7.2,
    selfHalfW + 0.2,
  );
  const posEscapeClear = posEscapeSweep.clear ? 7.2 : posEscapeSweep.t * 7.2;
  const negEscapeClear = negEscapeSweep.clear ? 7.2 : negEscapeSweep.t * 7.2;

  const frontEscapeClear =
    (goalClearDist >= 6.2 && Math.abs(goalErr) < 1.05) ||
    Math.max(frontWallDist, posEscapeClear, negEscapeClear) >= 6.4;

  // Pick optimal forward escape direction & optimal reverse 3-point turn direction
  const leftWideDist = lWideRay.clear ? 1 : lWideRay.t;
  const rightWideDist = rWideRay.clear ? 1 : rWideRay.t;

  let forwardPosScore = posEscapeClear * 1.1 + leftWideDist * 1.5;
  let forwardNegScore = negEscapeClear * 1.1 + rightWideDist * 1.5;
  if (Math.abs(prevSteerBias) > 0.1) {
    // Strong hysteresis keeps escape direction committed instead of oscillating +/- across frames
    if (prevSteerBias > 0) forwardPosScore += 2.4;
    else forwardNegScore += 2.4;
  }
  if (Math.abs(goalErr) > 0.2) {
    if (goalErr > 0) forwardPosScore += 1.6;
    else forwardNegScore += 1.6;
  }
  if (!frontCorridor.clear && frontCorridor.kind === 'prop' && Math.abs(frontCorridor.hitLat) > 0.08) {
    if (frontCorridor.hitLat >= 0) forwardNegScore += 3.8;
    else forwardPosScore += 3.8;
  }
  const preferredTurnDir: 1 | -1 = forwardPosScore >= forwardNegScore ? 1 : -1;

  // Score reverseTurnDir (+1 rotates nose toward +yaw and backs tail along -sin(yaw+0.36); -1 does opposite)
  let revPosScore = rearPosYawBumper >= 1.35 ? 6.0 + Math.min(2.5, rearPosYawBumper) : -8.0;
  let revNegScore = rearNegYawBumper >= 1.35 ? 6.0 + Math.min(2.5, rearNegYawBumper) : -8.0;
  revPosScore += posEscapeClear * 0.85;
  revNegScore += negEscapeClear * 0.85;
  if (Math.abs(goalErr) > 0.25) {
    if (goalErr > 0) revPosScore += 3.6;
    else revNegScore += 3.6;
  }
  const preferredReverseDir: 1 | -1 = revPosScore >= revNegScore ? 1 : -1;

  // Tight forward wall speed cap (don't falsely mark wallBlocked from glancing corner rays if center & goal are clear)
  const hardWallClose = frontWallDist < 2.35 || (lbDist < 1.65 && rbDist < 1.65);
  if (effectiveWallDist < rayLen) {
    if (hardWallClose) {
      speedCap = 0;
      wallBlocked = true;
    } else if (frontWallDist < 3.35) {
      speedCap = Math.min(speedCap, Math.max(1.2, (frontWallDist - 1.8) * 1.65));
      wallBlocked = true;
    } else if (effectiveWallDist < 5.8) {
      speedCap = Math.min(speedCap, Math.max(2.6, (effectiveWallDist - 1.6) * 2.1));
    } else if (effectiveWallDist < 10.5) {
      speedCap = Math.min(speedCap, Math.max(5.5, effectiveWallDist * 1.15));
    }
  }

  // If boxed in both front & rear, give low crawl authority if a side-front escape exists so car doesn't freeze forever
  if (wallBlocked && !rearClear && Math.max(posEscapeClear, negEscapeClear) > 2.5) {
    speedCap = Math.max(speedCap, 2.3);
  }

  // 5. Multi-candidate steering arc evaluation (lane-aligned OBB TTC + curb bounds + pole margin + hysteresis)
  const testSpeed = Math.max(5.0, Math.min(baseSpeed, speed + 4.0));
  const hardStopGap = THREE.MathUtils.lerp(2.1, 1.2, Math.max(recklessness * 0.85, impatience * 0.55));
  const probeArcLen = 6.5 + selfHalfL + Math.min(8.5, testSpeed * 0.48);

  let bestOffset = 0;
  let bestScore = -Infinity;
  const obstacleNearby = minFrontT < 0.8 || frontWallDist < 9.5;
  const maxCandOffset =
    obstacleNearby
      ? 0.68
      : speed > 16
      ? 0.3
      : speed > 10
      ? 0.48
      : 0.68;

  for (const candOffset of STEER_CANDIDATE_OFFSETS) {
    if (Math.abs(candOffset) > 0.3 && !canOvertake && !obstacleNearby) {
      continue;
    }
    if (Math.abs(candOffset) > maxCandOffset) {
      continue;
    }

    const candYaw = normalizeAngle(baseDesiredYaw + candOffset);
    const cFwdX = Math.sin(candYaw);
    const cFwdZ = Math.cos(candYaw);
    const cRightX = Math.cos(candYaw);
    const cRightZ = -Math.sin(candYaw);

    const sweep = staticBvh.sweepCorridor(
      pos.x,
      pos.z,
      cFwdX,
      cFwdZ,
      probeArcLen,
      selfHalfW + 0.28,
      0.34,
    );
    const minWallT = sweep.clear ? 1 : sweep.t;

    // Oriented lane-aligned TTC check: only penalizes genuine trajectory overlap, NEVER rewards swerving away from neighboring lanes
    let minVehMargin = 4.0;
    for (const v of relevantVehicles) {
      const vFwdX = Math.sin(v.yaw);
      const vFwdZ = Math.cos(v.yaw);
      const vRightX = Math.cos(v.yaw);
      const vRightZ = -Math.sin(v.yaw);
      const vExtF = Math.abs(vFwdX * cFwdX + vFwdZ * cFwdZ) * v.halfL + Math.abs(vRightX * cFwdX + vRightZ * cFwdZ) * v.halfW;
      const vExtR = Math.abs(vFwdX * cRightX + vFwdZ * cRightZ) * v.halfL + Math.abs(vRightX * cRightX + vRightZ * cRightZ) * v.halfW;

      for (const t of PREDICT_TIMES) {
        const myX = pos.x + cFwdX * (testSpeed * t);
        const myZ = pos.z + cFwdZ * (testSpeed * t);
        const otX = v.x + vFwdX * (v.speed * t);
        const otZ = v.z + vFwdZ * (v.speed * t);
        const rdx = otX - myX;
        const rdz = otZ - myZ;
        const relF = rdx * cFwdX + rdz * cFwdZ;
        const relR = rdx * cRightX + rdz * cRightZ;
        const longGap = Math.abs(relF) - (selfHalfL + vExtF + 0.55);
        const latGap = Math.abs(relR) - (selfHalfW + vExtR + 0.35);
        const margin = Math.max(longGap, latGap);
        if (margin < minVehMargin) {
          minVehMargin = margin;
        }
      }
    }

    // Curb / road-lane boundary penalty keeps cars off sidewalks where lampposts stand
    let curbPenalty = 0;
    if (laneCorridor && minWallT > 0.35) {
      const lookProjLat =
        (cFwdX * laneCorridor.roadRightX + cFwdZ * laneCorridor.roadRightZ) *
        Math.min(8.5, testSpeed * 0.62);
      const predLat = laneCorridor.carCenterLat + lookProjLat;
      const rightLimit = laneCorridor.maxRoadLat - selfHalfW * 0.92;
      const leftLimit = laneCorridor.canCrossCenterline
        ? -(laneCorridor.maxRoadLat - selfHalfW * 0.92)
        : laneCorridor.minRoadLat + selfHalfW * 0.72;
      if (predLat > rightLimit) {
        curbPenalty += (predLat - rightLimit) * 12.5;
      } else if (predLat < leftLimit) {
        curbPenalty += (leftLimit - predLat) * (laneCorridor.canCrossCenterline ? 12.5 : 4.2);
      }
    }

    const goalPenalty = Math.abs(candOffset) * (obstacleNearby ? 1.35 : 2.3);
    const sameSideBlocked = minWallT < 0.32;
    const signFlipPenalty =
      !sameSideBlocked &&
      Math.abs(prevSteerBias) > 0.08 &&
      candOffset !== 0 &&
      candOffset * prevSteerBias < 0
        ? 3.4
        : 0;
    const stickReward =
      Math.abs(candOffset - prevSteerBias) < 0.16 && minWallT > 0.55 ? 0.85 : 0;
    const yawContinuity =
      Math.abs(candOffset - prevSteerBias) * (obstacleNearby ? 0.9 : 1.55) + signFlipPenalty;
    const wallScore = minWallT < 1 ? -(1 - minWallT) * 20.0 : 1.8;
    const vehScore = minVehMargin < 0 ? minVehMargin * 11.5 : 0;
    const score = vehScore + wallScore + stickReward - goalPenalty - yawContinuity - curbPenalty;

    if (score > bestScore) {
      bestScore = score;
      bestOffset = candOffset;
    }
  }

  // 6. Direct immediate forward vehicle corridor speed cap + emergency brake
  const scanRange = 9.0 + Math.min(13.5, speed * 0.7);
  let closestVehicle: AvoidanceVehicleProxy | null = null;
  let closestGap = Infinity;

  for (const other of relevantVehicles) {
    const dx = other.x - pos.x;
    const dz = other.z - pos.z;
    const fwdDist = dx * fwdX + dz * fwdZ;
    if (fwdDist < 0.35 || fwdDist > scanRange) continue;

    const latDist = Math.abs(dx * rightX + dz * rightZ);
    const corridorTightness = THREE.MathUtils.lerp(0.45, 0.2, Math.max(recklessness, impatience * 0.6));
    const corridorHalf = selfHalfW + other.halfW + corridorTightness;
    if (latDist < corridorHalf) {
      const gap = fwdDist - (selfHalfL + other.halfL);
      if (gap < closestGap) {
        closestGap = gap;
        closestVehicle = other;
      }
    }
  }

  if (closestVehicle) {
    const otherSameDir =
      Math.sin(closestVehicle.yaw) * fwdX + Math.cos(closestVehicle.yaw) * fwdZ > 0.35;
    const safeLead = otherSameDir ? Math.max(0, closestVehicle.speed * 0.92) : 0;
    const hasCleanEscape = Math.abs(bestOffset) >= 0.24 && bestScore > -1.0;

    if (closestGap < hardStopGap && !hasCleanEscape) {
      speedCap = 0;
      vehicleBlocked = true;
    } else if (closestGap < hardStopGap && hasCleanEscape) {
      speedCap = Math.min(speedCap, Math.max(4.6, closestVehicle.speed + 2.4));
    } else if (closestGap < 8.0) {
      speedCap = Math.min(
        speedCap,
        Math.max(safeLead, (closestGap - hardStopGap * 0.7) * 1.45),
      );
      if (speedCap < 1.2 && !hasCleanEscape) vehicleBlocked = true;
    } else {
      speedCap = Math.min(speedCap, Math.max(safeLead + 3.0, closestGap * 0.95));
    }
  }

  // 7. Pedestrian corridor yield & active swerve-around for ALL vehicles (never disable for high recklessness!)
  let closestPedDist = Infinity;
  let closestPedLat = 0;
  for (const ped of pedestrians) {
    if (ped.ragdoll.active || ped.dead) continue;
    const dx = ped.pos.x - pos.x;
    const dz = ped.pos.z - pos.z;
    const fwdDist = dx * fwdX + dz * fwdZ;
    if (fwdDist < 0.7 || fwdDist > 13.0) continue;
    const lat = dx * rightX + dz * rightZ;
    if (Math.abs(lat) < selfHalfW + 1.05 && fwdDist < closestPedDist) {
      closestPedDist = fwdDist;
      closestPedLat = lat;
    }
  }

  if (closestPedDist < Infinity) {
    // lat > 0 means ped is on our LEFT (+right vector), so steer RIGHT (-yaw) away from ped
    const steerAwayDir = closestPedLat >= 0 ? -1 : 1;
    if (Math.abs(closestPedLat) < selfHalfW + 0.78) {
      if (closestPedDist < 4.8) {
        const pedCap =
          recklessness > 0.5
            ? THREE.MathUtils.lerp(4.2, 6.8, (recklessness - 0.5) * 2)
            : canOvertake
            ? 3.2
            : 0;
        speedCap = Math.min(speedCap, pedCap);
        if (pedCap <= 0.1) vehicleBlocked = true;
      } else {
        speedCap = Math.min(speedCap, Math.max(5.5, closestPedDist * 1.15));
      }
      if (Math.abs(bestOffset) < 0.25) {
        bestOffset = steerAwayDir * THREE.MathUtils.lerp(0.32, 0.22, closestPedDist / 13);
      }
    } else if (Math.abs(bestOffset) < 0.14) {
      bestOffset = steerAwayDir * 0.18;
    }
  }

  // 8. Continuous steering assembly with strong anti-jitter smoothing
  let targetBias = bestOffset;

  if (!frontCorridor.clear && frontCorridor.t < 0.62 && Math.abs(targetBias) < 0.16) {
    const pushDir = frontCorridor.hitLat >= 0 ? -1 : 1;
    targetBias += pushDir * (0.62 - frontCorridor.t) * (frontCorridor.kind === 'prop' ? 0.62 : 0.42);
  }
  if (!lWideRay.clear && lWideRay.t < 0.42) {
    targetBias -= (0.42 - lWideRay.t) * 0.42;
  }
  if (!rWideRay.clear && rWideRay.t < 0.42) {
    targetBias += (0.42 - rWideRay.t) * 0.42;
  }

  let effectiveDesiredYaw = baseDesiredYaw;

  // Smoothly blend toward open wall-escape heading when BOTH front and goal headings are blocked
  if (frontWallDist < 5.0 && goalClearDist < 5.5) {
    let bestEscapeYaw = normalizeAngle(yaw + preferredTurnDir * 0.92);
    let bestEscapeScore = -Infinity;
    for (const off of WALL_ESCAPE_YAW_OFFSETS) {
      const testYaw = normalizeAngle(yaw + off);
      const sw = staticBvh.sweepCorridor(
        frontStartX,
        frontStartZ,
        Math.sin(testYaw),
        Math.cos(testYaw),
        8.5,
        selfHalfW + 0.22,
        0.34,
      );
      const clearDist = sw.clear ? 8.5 : sw.t * 8.5;
      const errDiff = Math.abs(normalizeAngle(testYaw - baseDesiredYaw));
      const biasMatch = (postReverseTimer > 0 && postReverseDir ? off * postReverseDir > 0 : off * preferredTurnDir > 0) ? 1.6 : 0;
      const sc = clearDist * 1.6 - errDiff * 0.85 + biasMatch;
      if (sc > bestEscapeScore) {
        bestEscapeScore = sc;
        bestEscapeYaw = testYaw;
      }
    }
    const wBlend = Math.max(
      THREE.MathUtils.clamp((5.0 - frontWallDist) / 2.2, 0, 1) *
        THREE.MathUtils.clamp((5.5 - goalClearDist) / 2.2, 0, 1),
      postReverseTimer > 0 ? 0.72 : 0,
    );
    effectiveDesiredYaw = normalizeAngle(
      baseDesiredYaw + normalizeAngle(bestEscapeYaw - baseDesiredYaw) * wBlend,
    );
    targetBias *= 1 - wBlend;
  } else if (postReverseTimer > 0 && postReverseDir) {
    // Commit strongly to turning nose out along the post-reverse exit direction until wall ahead clears
    if (frontWallDist < 6.4 || goalClearDist < 6.0) {
      const pullOutYaw = normalizeAngle(yaw + postReverseDir * 0.92);
      const blend = THREE.MathUtils.clamp(postReverseTimer / 0.85, 0.35, 1) * 0.86;
      effectiveDesiredYaw = normalizeAngle(
        baseDesiredYaw + normalizeAngle(pullOutYaw - baseDesiredYaw) * blend,
      );
      targetBias *= 1 - blend;
    }
  }

  const speedCapBias = obstacleNearby ? 0.68 : speed > 14 ? 0.34 : 0.68;
  targetBias = THREE.MathUtils.clamp(targetBias, -speedCapBias, speedCapBias);

  const dampRate = obstacleNearby ? 5.6 : speed > 13 ? 3.8 : 4.6;
  const nextSteerBias = THREE.MathUtils.damp(prevSteerBias, targetBias, dampRate, dt);
  const desiredYaw = normalizeAngle(effectiveDesiredYaw + nextSteerBias);

  return {
    desiredYaw,
    speedCap: Math.max(0, speedCap),
    nextSteerBias,
    wallBlocked,
    vehicleBlocked,
    rearClear,
    rearImmediateBlocked,
    frontEscapeClear,
    preferredTurnDir,
    preferredReverseDir,
    frontWallDist,
    goalClearDist,
  };
}

export interface ImpatienceReverseState {
  impatience: number;
  stuckTimer: number;
  reverseTimer: number;
  reverseSteerDir: 1 | -1;
  stallCount?: number;
  reverseElapsed?: number;
  reverseAnchorX?: number;
  reverseAnchorZ?: number;
  reverseProgressTimer?: number;
  postReverseTimer?: number;
  postReverseDir?: 1 | -1;
}

/**
 * Multi-stage unstick & 3-point turn recovery with rear collision abort, displacement progress check,
 * early front-escape completion, and post-reverse pull-out commitment.
 */
export function updateImpatienceAndReverse(
  state: ImpatienceReverseState,
  params: {
    pos?: THREE.Vector3;
    baseGoalSpeed: number;
    actualSpeed: number;
    avoid: AvoidanceResult;
    patienceRate: number;
    reverseThresholdSec: number;
    reverseDurationSec: number;
    dt: number;
  },
): { isReversing: boolean; justFinishedReverse: boolean } {
  const {
    pos,
    baseGoalSpeed,
    actualSpeed,
    avoid,
    patienceRate,
    reverseThresholdSec,
    reverseDurationSec,
    dt,
  } = params;

  if ((state.postReverseTimer ?? 0) > 0) {
    state.postReverseTimer = Math.max(0, (state.postReverseTimer ?? 0) - dt);
  }

  if (state.reverseTimer > 0) {
    state.reverseTimer -= dt;
    const revElapsed = (state.reverseElapsed ?? 0) + dt;
    state.reverseElapsed = revElapsed;
    let progTimer = (state.reverseProgressTimer ?? 0) + dt;
    let stalledInReverse = false;

    if (pos) {
      if (state.reverseAnchorX === undefined || state.reverseAnchorZ === undefined) {
        state.reverseAnchorX = pos.x;
        state.reverseAnchorZ = pos.z;
      } else if (progTimer >= 0.34) {
        const moved = Math.hypot(pos.x - state.reverseAnchorX, pos.z - state.reverseAnchorZ);
        state.reverseAnchorX = pos.x;
        state.reverseAnchorZ = pos.z;
        progTimer = 0;
        if (revElapsed > 0.36 && moved < 0.2) {
          stalledInReverse = true;
        }
      }
    } else if (revElapsed > 0.42 && Math.abs(actualSpeed) < 0.45) {
      stalledInReverse = true;
    }
    state.reverseProgressTimer = progTimer;

    const hitRearObstacle = avoid.rearImmediateBlocked;
    const frontNowOpen = (avoid.frontWallDist ?? 10) >= 5.0;
    const goalNowOpen = (avoid.goalClearDist ?? 10) >= 5.8 && avoid.frontEscapeClear;
    const clearedFrontEarly = revElapsed >= 0.72 && (frontNowOpen || goalNowOpen);

    if (state.reverseTimer <= 0 || hitRearObstacle || stalledInReverse || clearedFrontEarly) {
      state.reverseTimer = 0;
      state.reverseElapsed = 0;
      state.reverseProgressTimer = 0;
      state.stuckTimer = 0;
      state.postReverseTimer = (state.stallCount ?? 0) >= 2 ? 1.25 : 0.95;
      state.postReverseDir = state.reverseSteerDir;
      state.impatience = Math.max(0.18, state.impatience - 0.35);
      return { isReversing: false, justFinishedReverse: true };
    }
    return { isReversing: true, justFinishedReverse: false };
  }

  const wantsToMove = baseGoalSpeed > 1.0;
  const stalled = Math.abs(actualSpeed) < 1.25;

  if (wantsToMove && stalled) {
    const rateBoost = avoid.wallBlocked ? 2.1 : avoid.vehicleBlocked ? 1.3 : 1.0;
    state.stuckTimer += dt * (avoid.wallBlocked ? 1.85 : 1.15);
    state.impatience = Math.min(1, state.impatience + patienceRate * rateBoost * dt);

    const effThreshold = avoid.wallBlocked
      ? reverseThresholdSec * 0.42
      : reverseThresholdSec;

    if (
      avoid.rearClear &&
      state.stuckTimer >= effThreshold &&
      (state.postReverseTimer ?? 0) <= 0.28
    ) {
      const stalls = (state.stallCount ?? 0) + 1;
      state.stallCount = stalls;
      state.reverseTimer = reverseDurationSec * (stalls >= 2 ? 1.32 : 1.0);
      state.reverseElapsed = 0;
      state.reverseProgressTimer = 0;
      if (pos) {
        state.reverseAnchorX = pos.x;
        state.reverseAnchorZ = pos.z;
      }
      // Aim nose deliberately toward clearest forward escape; alternate if repeated stall failed to clear wall
      if (stalls >= 3 && state.postReverseDir && (avoid.frontWallDist ?? 10) < 3.4) {
        state.reverseSteerDir = (state.postReverseDir === 1 ? -1 : 1) as 1 | -1;
      } else {
        state.reverseSteerDir = avoid.preferredReverseDir;
      }
      state.stuckTimer = 0;
      return { isReversing: true, justFinishedReverse: false };
    }
  } else if (actualSpeed > 3.8) {
    state.stuckTimer = Math.max(0, state.stuckTimer - dt * 2.2);
    state.impatience = Math.max(0, state.impatience - dt * 0.28);
    state.stallCount = 0;
  } else {
    state.stuckTimer = Math.max(0, state.stuckTimer - dt * 0.55);
  }

  return { isReversing: false, justFinishedReverse: false };
}
