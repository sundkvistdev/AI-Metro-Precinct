import * as THREE from "three";
import { SimActorTypes } from "@/src/sim/simActor/SimActorTypes.ts";

export namespace CombatUtils {
	import OfficerActor = SimActorTypes.OfficerActor;

	export function segmentHitsHumanoid(
		p0: THREE.Vector3,
		p1: THREE.Vector3,
		targetPos: THREE.Vector3,
		radius: number,
		height: number,
	): { hit: boolean; t: number; hitY: number } {
		const dx = p1.x - p0.x;
		const dz = p1.z - p0.z;
		const fx = p0.x - targetPos.x;
		const fz = p0.z - targetPos.z;

		const a = dx * dx + dz * dz;
		if (a < 1e-8) {
			const distSq = fx * fx + fz * fz;
			const minY = targetPos.y;
			const maxY = targetPos.y + height;
			const inY = p0.y >= minY && p0.y <= maxY;
			return { hit: distSq <= radius * radius && inY, t: 0, hitY: p0.y };
		}

		let t = -(fx * dx + fz * dz) / a;
		t = Math.max(0, Math.min(1, t));
		const cx = p0.x + dx * t - targetPos.x;
		const cz = p0.z + dz * t - targetPos.z;
		const distSq = cx * cx + cz * cz;
		if (distSq > radius * radius) {
			return { hit: false, t: 1, hitY: 0 };
		}
		const hitY = p0.y + (p1.y - p0.y) * t;
		if (hitY < targetPos.y + 0.05 || hitY > targetPos.y + height) {
			return { hit: false, t: 1, hitY: 0 };
		}
		return { hit: true, t, hitY };
	}

	export function segmentHitsVehicleOBB(
		p0: THREE.Vector3,
		p1: THREE.Vector3,
		vehPos: THREE.Vector3,
		vehYaw: number,
		halfW: number,
		halfL: number,
		height: number,
	): { hit: boolean; t: number; hitX: number; hitY: number; hitZ: number } {
		const midY = (p0.y + p1.y) * 0.5;
		if (Math.min(p0.y, p1.y) > vehPos.y + height || Math.max(p0.y, p1.y) < vehPos.y + 0.12) {
			return { hit: false, t: 1, hitX: 0, hitY: 0, hitZ: 0 };
		}

		const cosY = Math.cos(vehYaw);
		const sinY = Math.sin(vehYaw);

		const toLocalX = (wx: number, wz: number) => (wx - vehPos.x) * cosY - (wz - vehPos.z) * sinY;
		const toLocalZ = (wx: number, wz: number) => (wx - vehPos.x) * sinY + (wz - vehPos.z) * cosY;

		const lx0 = toLocalX(p0.x, p0.z);
		const lz0 = toLocalZ(p0.x, p0.z);
		const lx1 = toLocalX(p1.x, p1.z);
		const lz1 = toLocalZ(p1.x, p1.z);

		const dx = lx1 - lx0;
		const dz = lz1 - lz0;

		let tmin = 0;
		let tmax = 1;

		if (Math.abs(dx) < 1e-6) {
			if (lx0 < -halfW || lx0 > halfW) return { hit: false, t: 1, hitX: 0, hitY: 0, hitZ: 0 };
		} else {
			let t1 = (-halfW - lx0) / dx;
			let t2 = (halfW - lx0) / dx;
			if (t1 > t2) {
				const tmp = t1;
				t1 = t2;
				t2 = tmp;
			}
			tmin = Math.max(tmin, t1);
			tmax = Math.min(tmax, t2);
			if (tmin > tmax) return { hit: false, t: 1, hitX: 0, hitY: 0, hitZ: 0 };
		}

		if (Math.abs(dz) < 1e-6) {
			if (lz0 < -halfL || lz0 > halfL) return { hit: false, t: 1, hitX: 0, hitY: 0, hitZ: 0 };
		} else {
			let t1 = (-halfL - lz0) / dz;
			let t2 = (halfL - lz0) / dz;
			if (t1 > t2) {
				const tmp = t1;
				t1 = t2;
				t2 = tmp;
			}
			tmin = Math.max(tmin, t1);
			tmax = Math.min(tmax, t2);
			if (tmin > tmax) return { hit: false, t: 1, hitX: 0, hitY: 0, hitZ: 0 };
		}

		const hitY = THREE.MathUtils.lerp(p0.y, p1.y, tmin);
		if (hitY < vehPos.y + 0.1 || hitY > vehPos.y + height) {
			return { hit: false, t: 1, hitX: 0, hitY: 0, hitZ: 0 };
		}

		return {
			hit: true,
			t: tmin,
			hitX: THREE.MathUtils.lerp(p0.x, p1.x, tmin),
			hitY: Math.max(vehPos.y + 0.35, midY),
			hitZ: THREE.MathUtils.lerp(p0.z, p1.z, tmin),
		};
	}

	export function stepOfficerMoraleAndCowardice(
		off: OfficerActor,
		regenPerSec: number,
		dt: number,
	): void {
		if (dt > 0) {
			off.underFireTimer = Math.max(0, (off.underFireTimer ?? 0) - dt);
			if (regenPerSec > 0) {
				const effectiveRegen = (off.underFireTimer ?? 0) > 0 ? regenPerSec * 0.45 : regenPerSec;
				off.morale = THREE.MathUtils.clamp(off.morale + effectiveRegen * dt, 0, 100);
			}
		}
		if (off.isHeavy) {
			if (off.cowardiceState === "suppressed") {
				if (off.morale >= 48) off.cowardiceState = "steady";
			} else if (off.morale < 28) {
				off.cowardiceState = "suppressed";
			} else {
				off.cowardiceState = "steady";
			}
		} else {
			if (off.cowardiceState === "fleeing") {
				if (off.morale >= 44) off.cowardiceState = "suppressed";
			} else if (off.morale < 24) {
				off.cowardiceState = "fleeing";
			} else if (off.cowardiceState === "suppressed") {
				if (off.morale >= 66) off.cowardiceState = "steady";
			} else if (off.morale < 50) {
				off.cowardiceState = "suppressed";
			} else {
				off.cowardiceState = "steady";
			}
		}
	}
}
