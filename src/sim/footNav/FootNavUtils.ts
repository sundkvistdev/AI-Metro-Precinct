import * as THREE from "three";
import type { CustomMapAsset } from "@/src/assets/assetTypes.ts";
import { BvhTypes } from "@/src/sim/bvh/BvhTypes.ts";
import { FootNavTypes } from "@/src/sim/footNav/FootNavTypes.ts";
import { BvhUtils } from "@/src/sim/bvh/BvhUtils.ts";
import type { StaticObstacleBVH } from "@/src/sim/bvh/StaticObstacleBVH.ts";
import { DrivingAvoidanceTypes } from "@/src/sim/drivingAvoidance/DrivingAvoidanceTypes.ts";
import { RoadGraphTypes } from "@/src/sim/roadGraph/RoadGraphTypes.ts";

export namespace FootNavUtils {
	import ObstacleAABB = BvhTypes.ObstacleAABB;
	import FootSteeringOptions = FootNavTypes.FootSteeringOptions;
	import FootSteeringResult = FootNavTypes.FootSteeringResult;
	import computeVehicleOBB = BvhUtils.computeVehicleOBB;
	import AvoidanceVehicleProxy = DrivingAvoidanceTypes.AvoidanceVehicleProxy;
	import WorldConfig = RoadGraphTypes.WorldConfig;

	export function isCustomMapSource(src: CustomMapAsset | WorldConfig): src is CustomMapAsset {
		return "roadNetwork" in src;
	}

	export function pointInsideExpandedObstacle(x: number, z: number, b: ObstacleAABB, margin: number): boolean {
		const rot = b.rotationY ?? 0;
		if (
			Math.abs(rot) > 1e-4 &&
			b.cx !== undefined &&
			b.cz !== undefined &&
			b.halfW !== undefined &&
			b.halfD !== undefined
		) {
			const cosR = Math.cos(rot);
			const sinR = Math.sin(rot);
			const dcx = x - b.cx;
			const dcz = z - b.cz;
			const lx = dcx * cosR - dcz * sinR;
			const lz = dcx * sinR + dcz * cosR;
			return Math.abs(lx) <= b.halfW + margin && Math.abs(lz) <= b.halfD + margin;
		}
		return (
			x >= b.minX - margin &&
			x <= b.maxX + margin &&
			z >= b.minZ - margin &&
			z <= b.maxZ + margin
		);
	}

	export function computeDoorApproachTarget(
		pos: THREE.Vector3,
		doorWorld: THREE.Vector3,
		unitPos: THREE.Vector3,
		unitYaw: number,
		unitHalfW: number,
		unitHalfL: number,
	): { targetX: number; targetZ: number; ignoreTargetVehicle: boolean } {
		const cos = Math.cos(unitYaw);
		const sin = Math.sin(unitYaw);

		// Transform officer and door positions into vehicle local frame (+X = right, +Z = forward)
		const relOx = pos.x - unitPos.x;
		const relOz = pos.z - unitPos.z;
		const olx = relOx * cos - relOz * sin;
		const olz = relOx * sin + relOz * cos;

		const relDx = doorWorld.x - unitPos.x;
		const relDz = doorWorld.z - unitPos.z;
		const dlx = relDx * cos - relDz * sin;
		const dlz = relDx * sin + relDz * cos;

		const padW = unitHalfW + 0.32;
		const padL = unitHalfL + 0.32;

		// Segment-AABB test in vehicle local space to detect if walking straight to door crosses the car hull
		const segDx = dlx - olx;
		const segDz = dlz - olz;
		let tMin = 0;
		let tMax = 1;
		let hitsHull = true;

		if (Math.abs(segDx) < 1e-5) {
			if (olx < -padW || olx > padW) hitsHull = false;
		} else {
			const invX = 1 / segDx;
			let t1 = (-padW - olx) * invX;
			let t2 = (padW - olx) * invX;
			if (t1 > t2) [t1, t2] = [t2, t1];
			tMin = Math.max(tMin, t1);
			tMax = Math.min(tMax, t2);
			if (tMin > tMax) hitsHull = false;
		}

		if (hitsHull) {
			if (Math.abs(segDz) < 1e-5) {
				if (olz < -padL || olz > padL) hitsHull = false;
			} else {
				const invZ = 1 / segDz;
				let t1 = (-padL - olz) * invZ;
				let t2 = (padL - olz) * invZ;
				if (t1 > t2) [t1, t2] = [t2, t1];
				tMin = Math.max(tMin, t1);
				tMax = Math.min(tMax, t2);
				if (tMin > tMax) hitsHull = false;
			}
		}

		const distToDoor = Math.hypot(doorWorld.x - pos.x, doorWorld.z - pos.z);
		if (!hitsHull || distToDoor < 1.95) {
			return {
				targetX: doorWorld.x,
				targetZ: doorWorld.z,
				ignoreTargetVehicle: distToDoor < 3.4,
			};
		}

		// Officer is on the opposite flank/end of the car: route cleanly around the nearest bumper corner first
		const cornerX =
			Math.abs(dlx) > 0.35
				? (dlx >= 0 ? 1 : -1) * (unitHalfW + 0.86)
				: (olx >= 0 ? 1 : -1) * (unitHalfW + 0.86);
		const frontEndZ = unitHalfL + 0.92;
		const rearEndZ = -(unitHalfL + 0.92);
		const costFront = Math.abs(olz - frontEndZ) + Math.abs(frontEndZ - dlz);
		const costRear = Math.abs(olz - rearEndZ) + Math.abs(rearEndZ - dlz);
		const cornerZ = costFront < costRear ? frontEndZ : rearEndZ;

		// Vehicle local -> world (matches seatOffsetToWorld: wx = ux + lx*cos + lz*sin, wz = uz - lx*sin + lz*cos)
		const wx = unitPos.x + cornerX * cos + cornerZ * sin;
		const wz = unitPos.z - cornerX * sin + cornerZ * cos;

		return {
			targetX: wx,
			targetZ: wz,
			ignoreTargetVehicle: false,
		};
	}

	export function computeFootSteeringAndAvoidance(
		opts: FootSteeringOptions,
	): FootSteeringResult {
		const {
			selfId,
			pos,
			desiredDirX,
			desiredDirZ,
			speed,
			staticBvh,
			vehicles,
			humans,
			ignoreVehicleId,
			ignorePartnerId,
		} = opts;
		const radius = opts.radius ?? 0.45;
		const lookahead = opts.lookahead ?? Math.max(2.2, speed * 0.65);
		let sideSign: 1 | -1 = opts.prevSideSign ?? 1;

		const dLen = Math.hypot(desiredDirX, desiredDirZ);
		if (dLen < 1e-4) {
			return {
				dirX: 0,
				dirZ: 0,
				speedScale: 1,
				avoided: false,
				chosenSideSign: sideSign,
			};
		}

		const ux = desiredDirX / dLen;
		const uz = desiredDirZ / dLen;
		let steerX = ux;
		let steerZ = uz;
		let speedScale = 1.0;
		let avoided = false;

		// 1. Static obstacle whisker lookahead
		const centerRay = staticBvh.raycastSegment(
			pos.x,
			pos.z,
			pos.x + ux * lookahead,
			pos.z + uz * lookahead,
		);
		if (!centerRay.clear) {
			avoided = true;
			const tX = -centerRay.normalZ;
			const tZ = centerRay.normalX;
			if (!opts.prevSideSign) {
				sideSign = tX * ux + tZ * uz >= 0 ? 1 : -1;
			}
			const urgency = 1.0 - centerRay.t;
			steerX += tX * sideSign * (1.2 + urgency * 1.4) + centerRay.normalX * 0.85;
			steerZ += tZ * sideSign * (1.2 + urgency * 1.4) + centerRay.normalZ * 0.85;
			if (centerRay.t < 0.35) speedScale = Math.min(speedScale, 0.72);
		} else {
			// Side whiskers catch tight building/pole edges before shoulder clips
			const leftRay = staticBvh.raycastSegment(
				pos.x - uz * 0.36,
				pos.z + ux * 0.36,
				pos.x - uz * 0.36 + ux * (lookahead * 0.78),
				pos.z + ux * 0.36 + uz * (lookahead * 0.78),
			);
			const rightRay = staticBvh.raycastSegment(
				pos.x + uz * 0.36,
				pos.z - ux * 0.36,
				pos.x + uz * 0.36 + ux * (lookahead * 0.78),
				pos.z - ux * 0.36 + uz * (lookahead * 0.78),
			);
			if (!leftRay.clear && rightRay.clear) {
				avoided = true;
				steerX += uz * 0.9;
				steerZ -= ux * 0.9;
				sideSign = -1;
			} else if (!rightRay.clear && leftRay.clear) {
				avoided = true;
				steerX -= uz * 0.9;
				steerZ += ux * 0.9;
				sideSign = 1;
			}
		}

		// 2. Stationary & moving vehicle OBB avoidance
		for (let i = 0; i < vehicles.length; i++) {
			const v = vehicles[i];
			if (ignoreVehicleId && v.id === ignoreVehicleId) continue;
			const isMoving = v.speed > 0.6;
			const maxR = v.halfL + lookahead + (isMoving ? 1.5 : 0.85);
			const relX = pos.x - v.x;
			const relZ = pos.z - v.z;
			if (relX * relX + relZ * relZ > maxR * maxR) continue;

			const obbPad = isMoving ? radius + 0.34 : radius + 0.14;
			const obb = computeVehicleOBB(v.x, v.z, v.yaw, v.halfW + obbPad, v.halfL + obbPad);
			const lx = relX * obb.rx + relZ * obb.rz;
			const lz = relX * obb.fx + relZ * obb.fz;

			const clx = THREE.MathUtils.clamp(lx, -obb.halfW, obb.halfW);
			const clz = THREE.MathUtils.clamp(lz, -obb.halfL, obb.halfL);
			const gapX = lx - clx;
			const gapZ = lz - clz;
			const edgeDist = Math.hypot(gapX, gapZ);

			// Project future step slightly forward in vehicle local space
			const probeDist = isMoving ? Math.min(lookahead, 2.2) : Math.min(lookahead, 1.45);
			const futureRelX = pos.x + ux * probeDist - v.x;
			const futureRelZ = pos.z + uz * probeDist - v.z;
			const flx = futureRelX * obb.rx + futureRelZ * obb.rz;
			const flz = futureRelX * obb.fx + futureRelZ * obb.fz;
			const entersObb = Math.abs(flx) < obb.halfW && Math.abs(flz) < obb.halfL;
			const triggerEdge = isMoving ? 1.15 : 0.45;

			if (edgeDist < triggerEdge || entersObb) {
				avoided = true;
				let wnx = 0;
				let wnz = 0;
				if (edgeDist > 0.02) {
					const lnx = gapX / edgeDist;
					const lnz = gapZ / edgeDist;
					wnx = obb.rx * lnx + obb.fx * lnz;
					wnz = obb.rz * lnx + obb.fz * lnz;
				} else {
					wnx = obb.rx * (lx >= 0 ? 1 : -1);
					wnz = obb.rz * (lx >= 0 ? 1 : -1);
				}
				// Steer around the vehicle along tangent aligned with desired direction
				const tangX = -wnz;
				const tangZ = wnx;
				const tangDot = tangX * ux + tangZ * uz;
				const tSign = Math.abs(tangDot) > 0.12 ? (tangDot >= 0 ? 1 : -1) : sideSign;
				const weight = entersObb ? (isMoving ? 1.9 : 1.25) : (isMoving ? 1.1 : 0.72);
				const pushScale = edgeDist < 0.05 ? 0.8 : 0.45;
				steerX += (tangX * tSign * 1.15 + wnx * pushScale) * weight;
				steerZ += (tangZ * tSign * 1.15 + wnz * pushScale) * weight;
				if (v.speed > 2.2) {
					speedScale = Math.min(speedScale, 0.55);
				}
			}
		}

		// 3. Soft pedestrian / officer separation
		if (humans && humans.length > 0) {
			const minSep = 1.45;
			const minSepSq = minSep * minSep;
			for (let i = 0; i < humans.length; i++) {
				const h = humans[i];
				if (h.id === selfId || h.id === ignorePartnerId) continue;
				const dx = pos.x - h.x;
				const dz = pos.z - h.z;
				const dSq = dx * dx + dz * dz;
				if (dSq > 0.001 && dSq < minSepSq) {
					const d = Math.sqrt(dSq);
					const push = ((minSep - d) / minSep) * 1.15;
					steerX += (dx / d) * push;
					steerZ += (dz / d) * push;
				}
			}
		}

		const outLen = Math.hypot(steerX, steerZ);
		if (outLen < 1e-4) {
			return {
				dirX: ux,
				dirZ: uz,
				speedScale,
				avoided,
				chosenSideSign: sideSign,
			};
		}
		return {
			dirX: steerX / outLen,
			dirZ: steerZ / outLen,
			speedScale,
			avoided,
			chosenSideSign: sideSign,
		};
	}

	export function resolveHumanoidWithVehiclesAndEnv(
		pos: THREE.Vector3,
		radius: number,
		staticBvh: StaticObstacleBVH,
		vehicles: AvoidanceVehicleProxy[],
		ignoreVehicleId?: string | null,
	): void {
		staticBvh.resolveCircle(pos, radius);

		for (let i = 0; i < vehicles.length; i++) {
			const v = vehicles[i];
			if (ignoreVehicleId && v.id === ignoreVehicleId) continue;
			const maxR = v.halfL + radius + 1.2;
			const dcx = pos.x - v.x;
			const dcz = pos.z - v.z;
			if (dcx * dcx + dcz * dcz > maxR * maxR) continue;

			const obb = computeVehicleOBB(v.x, v.z, v.yaw, v.halfW, v.halfL);
			const lx = dcx * obb.rx + dcz * obb.rz;
			const lz = dcx * obb.fx + dcz * obb.fz;

			const clx = THREE.MathUtils.clamp(lx, -obb.halfW, obb.halfW);
			const clz = THREE.MathUtils.clamp(lz, -obb.halfL, obb.halfL);
			const gapX = lx - clx;
			const gapZ = lz - clz;
			const distSq = gapX * gapX + gapZ * gapZ;

			if (distSq < radius * radius) {
				let lnx = 0;
				let lnz = 0;
				let push = 0;
				if (distSq > 1e-6) {
					const d = Math.sqrt(distSq);
					lnx = gapX / d;
					lnz = gapZ / d;
					push = radius - d;
				} else {
					const dSide = obb.halfW - Math.abs(lx);
					const dEnd = obb.halfL - Math.abs(lz);
					if (dSide < dEnd) {
						lnx = lx >= 0 ? 1 : -1;
						push = dSide + radius;
					} else {
						lnz = lz >= 0 ? 1 : -1;
						push = dEnd + radius;
					}
				}
				pos.x += (obb.rx * lnx + obb.fx * lnz) * push;
				pos.z += (obb.rz * lnx + obb.fz * lnz) * push;
			}
		}

		staticBvh.resolveCircle(pos, radius);
	}
}
