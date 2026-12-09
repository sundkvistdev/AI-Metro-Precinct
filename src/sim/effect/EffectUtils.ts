import * as THREE from "three";
import { EffectTypes } from "@/src/sim/effect/EffectTypes.ts";
import { VehicleTypes } from "@/src/sim/vehicle/VehicleTypes.ts";
import type { StaticObstacleBVH } from "@/src/sim/bvh/StaticObstacleBVH.ts";
import type { CustomMapAsset } from "@/src/assets/assetTypes.ts";
import { RoadGraphTypes } from "@/src/sim/roadGraph/RoadGraphTypes.ts";
import { RoadGraphUtils } from "@/src/sim/roadGraph/RoadGraphUtils.ts";
import { HumanoidAnimUtils } from "@/src/sim/humanoidAnim/HumanoidAnimUtils.ts";

export namespace EffectUtils {
	import RagdollState = EffectTypes.RagdollState;
	import HumanoidRig = VehicleTypes.HumanoidRig;
	import WorldConfig = RoadGraphTypes.WorldConfig;
	import getSurfaceHeight = RoadGraphUtils.getSurfaceHeight;
	import applyRigidHumanoidPose = HumanoidAnimUtils.applyRigidHumanoidPose;

	export function createRagdollState(): RagdollState {
		return {
			active: false,
			vel: new THREE.Vector3(),
			angVel: new THREE.Vector3(),
			pitch: 0,
			roll: 0,
			splay: 0,
			recoverTimer: 0,
		};
	}

	export function triggerRagdoll(
		rag: RagdollState,
		rng: () => number,
		impulseX: number,
		impulseY: number,
		impulseZ: number,
		recoverDuration: number,
	): void {
		rag.active = true;
		rag.vel.set(impulseX, impulseY, impulseZ);
		rag.angVel.set((rng() - 0.5) * 9, (rng() - 0.5) * 8, (rng() - 0.5) * 9);
		rag.pitch = 0.25;
		rag.roll = (rng() - 0.5) * 0.6;
		rag.splay = 0.75 + rng() * 0.45;
		rag.recoverTimer = recoverDuration;
	}

	export function stepRagdollPhysics(
		rag: RagdollState,
		pos: THREE.Vector3,
		rig: HumanoidRig,
		bvh: StaticObstacleBVH,
		surfaceSource: CustomMapAsset | WorldConfig,
		dt: number,
	): void {
		rag.vel.y -= 23.0 * dt;
		pos.addScaledVector(rag.vel, dt);
		bvh.resolveCircle(pos, 0.45);

		const groundY = getSurfaceHeight(pos.x, pos.z, surfaceSource) + 0.16;
		const velSq = rag.vel.x * rag.vel.x + rag.vel.z * rag.vel.z;
		const isDeadOrTerminal = rag.recoverTimer > 100;

		if (pos.y <= groundY) {
			pos.y = groundY;
			if (rag.vel.y < -1.8) {
				rag.vel.y = -rag.vel.y * 0.28;
			} else {
				rag.vel.y = 0;
			}
			const damp = Math.exp(-7.5 * dt);
			rag.vel.x *= damp;
			rag.vel.z *= damp;
			rag.angVel.multiplyScalar(Math.exp(-8.5 * dt));

			if (isDeadOrTerminal && velSq < 0.09) {
				rag.vel.set(0, 0, 0);
				rag.angVel.set(0, 0, 0);
				rag.pitch = THREE.MathUtils.damp(rag.pitch, Math.PI * 0.5, 11, dt);
				rag.roll = THREE.MathUtils.damp(rag.roll, 0, 11, dt);
				rig.root.position.copy(pos);
				rig.root.rotation.x = rag.pitch;
				rig.root.rotation.z = rag.roll;
				applyRigidHumanoidPose(rig, "dead_flat", { snap: true });
				return;
			}

			rag.pitch = THREE.MathUtils.damp(rag.pitch, Math.PI * 0.49, 8, dt);
			rag.roll = THREE.MathUtils.damp(
				rag.roll,
				isDeadOrTerminal ? 0 : Math.sign(rag.roll || 1) * 0.25,
				6,
				dt,
			);
		} else {
			rag.pitch += rag.angVel.x * dt;
			rag.roll += rag.angVel.z * dt;
		}

		rig.root.position.copy(pos);
		rig.root.rotation.x = rag.pitch;
		rig.root.rotation.z = rag.roll;
		rig.leftArm.rotation.x = -0.75 * rag.splay;
		rig.leftArm.rotation.z = 0.52 * rag.splay;
		rig.rightArm.rotation.x = -0.65 * rag.splay;
		rig.rightArm.rotation.z = -0.52 * rag.splay;
		rig.leftLeg.rotation.x = 0.22 * rag.splay;
		rig.rightLeg.rotation.x = -0.22 * rag.splay;
	}
}
