import { BvhTypes } from "@/src/sim/bvh/BvhTypes.ts";
import DynamicBVHNode = BvhTypes.DynamicBVHNode;
import OBB2D = BvhTypes.OBB2D;

/**
 * Per-frame Dynamic BVH for O(N log N) vehicle broadphase collision pruning.
 */
export class DynamicVehicleBVH {
	private nodes: DynamicBVHNode[] = [];
	private indices: number[] = [];
	private stack = new Int32Array(64);

	public build(obbs: OBB2D[]): void {
		this.nodes = [];
		if (obbs.length === 0) return;
		this.indices = obbs.map((_, i) => i);
		this.buildRecursive(obbs, 0, obbs.length);
	}

	public queryPairs(obbs: OBB2D[], onPair: (i: number, j: number) => void): void {
		if (this.nodes.length === 0) return;

		for (let i = 0; i < obbs.length; i++) {
			const q = obbs[i];
			let sp = 0;
			this.stack[sp++] = 0;

			while (sp > 0) {
				const n = this.nodes[this.stack[--sp]];
				if (q.maxX < n.minX || q.minX > n.maxX || q.maxZ < n.minZ || q.minZ > n.maxZ) {
					continue;
				}
				if (n.index >= 0) {
					if (n.index > i) {
						onPair(i, n.index);
					}
				} else {
					this.stack[sp++] = n.left;
					this.stack[sp++] = n.right;
				}
			}
		}
	}

	private buildRecursive(obbs: OBB2D[], start: number, end: number): number {
		let minX = Infinity;
		let maxX = -Infinity;
		let minZ = Infinity;
		let maxZ = -Infinity;

		for (let i = start; i < end; i++) {
			const b = obbs[this.indices[i]];
			if (b.minX < minX) minX = b.minX;
			if (b.maxX > maxX) maxX = b.maxX;
			if (b.minZ < minZ) minZ = b.minZ;
			if (b.maxZ > maxZ) maxZ = b.maxZ;
		}

		const nodeIdx = this.nodes.length;
		const count = end - start;
		if (count === 1) {
			this.nodes.push({
				minX,
				maxX,
				minZ,
				maxZ,
				left: -1,
				right: -1,
				index: this.indices[start],
			});
			return nodeIdx;
		}

		const node: DynamicBVHNode = {
			minX,
			maxX,
			minZ,
			maxZ,
			left: -1,
			right: -1,
			index: -1,
		};
		this.nodes.push(node);

		const splitX = maxX - minX >= maxZ - minZ;
		const sub = this.indices.slice(start, end);
		sub.sort((ia, ib) => (splitX ? obbs[ia].cx - obbs[ib].cx : obbs[ia].cz - obbs[ib].cz));
		for (let i = 0; i < sub.length; i++) {
			this.indices[start + i] = sub[i];
		}

		const mid = start + (count >> 1);
		node.left = this.buildRecursive(obbs, start, mid);
		node.right = this.buildRecursive(obbs, mid, end);
		return nodeIdx;
	}
}
