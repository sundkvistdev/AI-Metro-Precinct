import { BvhTypes } from "@/src/sim/bvh/BvhTypes.ts";

export namespace BvhUtils {
	import ObstacleAABB = BvhTypes.ObstacleAABB;
	import OBB2D = BvhTypes.OBB2D;
	import OBBSATResult = BvhTypes.OBBSATResult;

	export function makeObstacleBox(
		cx: number,
		cz: number,
		width: number,
		depth: number,
		kind: ObstacleAABB["kind"],
		rotationY = 0,
	): ObstacleAABB {
		const halfW = width * 0.5;
		const halfD = depth * 0.5;
		const c = Math.abs(Math.cos(rotationY));
		const s = Math.abs(Math.sin(rotationY));
		const extX = c * halfW + s * halfD;
		const extZ = s * halfW + c * halfD;
		return {
			minX: cx - extX,
			maxX: cx + extX,
			minZ: cz - extZ,
			maxZ: cz + extZ,
			kind,
			cx,
			cz,
			halfW,
			halfD,
			rotationY,
		};
	}

	export function obstacleToOBB(b: ObstacleAABB): OBB2D {
		const cx = b.cx ?? (b.minX + b.maxX) * 0.5;
		const cz = b.cz ?? (b.minZ + b.maxZ) * 0.5;
		const halfW = b.halfW ?? (b.maxX - b.minX) * 0.5;
		const halfL = b.halfD ?? (b.maxZ - b.minZ) * 0.5;
		const yaw = b.rotationY ?? 0;
		return computeVehicleOBB(cx, cz, yaw, halfW, halfL);
	}

	export function computeVehicleOBB(
		cx: number,
		cz: number,
		yaw: number,
		halfW: number,
		halfL: number,
	): OBB2D {
		const fx = Math.sin(yaw);
		const fz = Math.cos(yaw);
		const rx = Math.cos(yaw);
		const rz = -Math.sin(yaw);

		const extX = Math.abs(rx) * halfW + Math.abs(fx) * halfL;
		const extZ = Math.abs(rz) * halfW + Math.abs(fz) * halfL;

		return {
			cx,
			cz,
			halfW,
			halfL,
			fx,
			fz,
			rx,
			rz,
			minX: cx - extX,
			maxX: cx + extX,
			minZ: cz - extZ,
			maxZ: cz + extZ,
		};
	}

	/**
	 * Exact 2D Separating Axis Theorem (SAT) test between two oriented vehicle bounding boxes.
	 * Estimates the contact point on the colliding bumper/corner for lever-arm torque & part detachment.
	 */
	export function collideOBB2D(a: OBB2D, b: OBB2D): OBBSATResult {
		const dcx = b.cx - a.cx;
		const dcz = b.cz - a.cz;

		const axes: [number, number][] = [
			[a.rx, a.rz],
			[a.fx, a.fz],
			[b.rx, b.rz],
			[b.fx, b.fz],
		];

		let minOverlap = Infinity;
		let bestNx = 1;
		let bestNz = 0;

		for (let i = 0; i < 4; i++) {
			const [ax, az] = axes[i];
			const projA =
				Math.abs(a.rx * ax + a.rz * az) * a.halfW +
				Math.abs(a.fx * ax + a.fz * az) * a.halfL;
			const projB =
				Math.abs(b.rx * ax + b.rz * az) * b.halfW +
				Math.abs(b.fx * ax + b.fz * az) * b.halfL;
			const centerDist = Math.abs(dcx * ax + dcz * az);
			const overlap = projA + projB - centerDist;

			if (overlap <= 0) {
				return { hit: false, overlap: 0, normalX: 0, normalZ: 0, contactX: 0, contactZ: 0 };
			}

			if (overlap < minOverlap) {
				minOverlap = overlap;
				const sign = dcx * ax + dcz * az >= 0 ? 1 : -1;
				bestNx = ax * sign;
				bestNz = az * sign;
			}
		}

		// Find supporting boundary point of A toward +normal and B toward -normal, average for contact manifold
		const signAR = a.rx * bestNx + a.rz * bestNz >= 0 ? 1 : -1;
		const signAF = a.fx * bestNx + a.fz * bestNz >= 0 ? 1 : -1;
		const supAx = a.cx + a.rx * a.halfW * signAR + a.fx * a.halfL * signAF;
		const supAz = a.cz + a.rz * a.halfW * signAR + a.fz * a.halfL * signAF;

		const signBR = b.rx * -bestNx + b.rz * -bestNz >= 0 ? 1 : -1;
		const signBF = b.fx * -bestNx + b.fz * -bestNz >= 0 ? 1 : -1;
		const supBx = b.cx + b.rx * b.halfW * signBR + b.fx * b.halfL * signBF;
		const supBz = b.cz + b.rz * b.halfW * signBR + b.fz * b.halfL * signBF;

		return {
			hit: true,
			overlap: minOverlap,
			normalX: bestNx,
			normalZ: bestNz,
			contactX: (supAx + supBx) * 0.5,
			contactZ: (supAz + supBz) * 0.5,
		};
	}
}
