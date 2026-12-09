import * as THREE from "three";
import { FootNavTypes } from "@/src/sim/footNav/FootNavTypes.ts";
import type { CustomMapAsset } from "@/src/assets/assetTypes.ts";
import { BvhTypes } from "@/src/sim/bvh/BvhTypes.ts";
import { FootNavUtils } from "@/src/sim/footNav/FootNavUtils.ts";
import type { StaticObstacleBVH } from "@/src/sim/bvh/StaticObstacleBVH.ts";
import { RoadGraphTypes } from "@/src/sim/roadGraph/RoadGraphTypes.ts";
import type { TownRoadGraph } from "@/src/sim/roadGraph/TownRoadGraph.ts";
import { RoadGraphUtils } from "@/src/sim/roadGraph/RoadGraphUtils.ts";
import FootPOI = FootNavTypes.FootPOI;
import ObstacleAABB = BvhTypes.ObstacleAABB;
import isCustomMapSource = FootNavUtils.isCustomMapSource;
import pointInsideExpandedObstacle = FootNavUtils.pointInsideExpandedObstacle;
import FootNavPathOptions = FootNavTypes.FootNavPathOptions;
import FootPOIKind = FootNavTypes.FootPOIKind;
import WorldConfig = RoadGraphTypes.WorldConfig;
import getSurfaceHeight = RoadGraphUtils.getSurfaceHeight;

export class FootNavGrid {
	public readonly halfSize: number;
	public readonly cellSize: number;
	public readonly cols: number;
	public readonly rows: number;
	public readonly originX: number;
	public readonly originZ: number;
	public readonly pois: FootPOI[] = [];

	private readonly blocked: Uint8Array;
	private readonly isRoad: Uint8Array;
	private readonly baseCost: Float32Array;
	private readonly surfaceSource: CustomMapAsset | WorldConfig;

	// Reusable A* buffers
	private readonly gScore: Float32Array;
	private readonly parent: Int32Array;
	private readonly closed: Uint8Array;
	private readonly stamp: Uint32Array;
	private searchStamp = 0;

	constructor(
		surfaceSource: CustomMapAsset | WorldConfig,
		roadGraph: TownRoadGraph,
		obstacles: ObstacleAABB[],
		precinctDoor: { x: number; z: number },
	) {
		this.surfaceSource = surfaceSource;
		this.halfSize = isCustomMapSource(surfaceSource)
			? surfaceSource.bounds.halfSize
			: surfaceSource.townHalfSize;

		const span = (this.halfSize + 6) * 2;
		this.cellSize = span > 440 ? Math.max(1.5, span / 290) : 1.5;
		this.cols = Math.max(16, Math.ceil(span / this.cellSize));
		this.rows = this.cols;
		this.originX = -(this.cols * this.cellSize) * 0.5;
		this.originZ = -(this.rows * this.cellSize) * 0.5;

		const total = this.cols * this.rows;
		this.blocked = new Uint8Array(total);
		this.isRoad = new Uint8Array(total);
		this.baseCost = new Float32Array(total);
		this.gScore = new Float32Array(total);
		this.parent = new Int32Array(total);
		this.closed = new Uint8Array(total);
		this.stamp = new Uint32Array(total);

		const heights = surfaceSource.surfaceHeights;
		const roadH = heights.road;
		const crosswalkCenters = roadGraph.nodes
			.filter((n) => n.hasCrosswalk)
			.map((n) => ({ x: n.x, z: n.z }));
		const roadHalf = isCustomMapSource(surfaceSource)
			? surfaceSource.roadNetwork.roadWidth * 0.5
			: surfaceSource.roadWidth * 0.5;
		const cwBand = roadHalf + 4.5;

		const hardObs = obstacles.filter(
			(b) => !b.disabled && (b.kind === "building" || b.kind === "station" || b.kind === "fountain"),
		);
		const propObs = obstacles.filter((b) => !b.disabled && b.kind === "prop");

		for (let rz = 0; rz < this.rows; rz++) {
			const wz = this.originZ + (rz + 0.5) * this.cellSize;
			for (let cx = 0; cx < this.cols; cx++) {
				const wx = this.originX + (cx + 0.5) * this.cellSize;
				const idx = rz * this.cols + cx;

				let hardBlocked = false;
				for (let i = 0; i < hardObs.length; i++) {
					if (pointInsideExpandedObstacle(wx, wz, hardObs[i], 0.52)) {
						hardBlocked = true;
						break;
					}
				}

				// Always keep precinct doorway vestibule & immediate threshold open
				const doorDistSq = (wx - precinctDoor.x) ** 2 + (wz - precinctDoor.z) ** 2;
				if (doorDistSq <= 2.3 * 2.3 && wx >= precinctDoor.x - 0.85) {
					hardBlocked = false;
				}

				if (hardBlocked) {
					this.blocked[idx] = 1;
					this.baseCost[idx] = 999;
					continue;
				}

				const h = getSurfaceHeight(wx, wz, surfaceSource);
				const onRoad = Math.abs(h - roadH) < 0.015;
				let cost = onRoad ? 4.8 : 1.0;

				if (onRoad) {
					this.isRoad[idx] = 1;
					for (let k = 0; k < crosswalkCenters.length; k++) {
						const cw = crosswalkCenters[k];
						if (Math.abs(wx - cw.x) <= cwBand && Math.abs(wz - cw.z) <= cwBand) {
							cost = 1.45;
							break;
						}
					}
				} else if (Math.abs(h - heights.terrain) < 0.012) {
					cost = 1.35;
				}

				for (let p = 0; p < propObs.length; p++) {
					if (pointInsideExpandedObstacle(wx, wz, propObs[p], 0.42)) {
						cost += 7.0;
						break;
					}
				}

				this.baseCost[idx] = cost;
			}
		}

		this.extractPOIs(obstacles, roadGraph, precinctDoor);
	}

	public worldToCell(x: number, z: number): { gx: number; gz: number } {
		const gx = THREE.MathUtils.clamp(Math.floor((x - this.originX) / this.cellSize), 0, this.cols - 1);
		const gz = THREE.MathUtils.clamp(Math.floor((z - this.originZ) / this.cellSize), 0, this.rows - 1);
		return { gx, gz };
	}

	public isCellWalkable(gx: number, gz: number): boolean {
		if (gx < 0 || gz < 0 || gx >= this.cols || gz >= this.rows) return false;
		return this.blocked[gz * this.cols + gx] === 0;
	}

	public findNearestWalkableCell(
		x: number,
		z: number,
		maxRadiusCells = 8,
	): { gx: number; gz: number } | null {
		const { gx, gz } = this.worldToCell(x, z);
		if (this.isCellWalkable(gx, gz)) return { gx, gz };

		let bestGx = -1;
		let bestGz = -1;
		let bestDistSq = Infinity;
		for (let r = 1; r <= maxRadiusCells; r++) {
			for (let dz = -r; dz <= r; dz++) {
				for (let dx = -r; dx <= r; dx++) {
					if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
					const nx = gx + dx;
					const nz = gz + dz;
					if (!this.isCellWalkable(nx, nz)) continue;
					const wx = this.cellCenterX(nx);
					const wz = this.cellCenterZ(nz);
					const dSq = (wx - x) ** 2 + (wz - z) ** 2;
					if (dSq < bestDistSq) {
						bestDistSq = dSq;
						bestGx = nx;
						bestGz = nz;
					}
				}
			}
			if (bestGx >= 0) return { gx: bestGx, gz: bestGz };
		}
		return null;
	}

	public findNearestWalkablePos(
		x: number,
		z: number,
		maxRadiusCells = 8,
	): THREE.Vector3 | null {
		const c = this.findNearestWalkableCell(x, z, maxRadiusCells);
		if (!c) return null;
		const wx = this.cellCenterX(c.gx);
		const wz = this.cellCenterZ(c.gz);
		return new THREE.Vector3(wx, getSurfaceHeight(wx, wz, this.surfaceSource), wz);
	}

	public findPath(
		startX: number,
		startZ: number,
		goalX: number,
		goalZ: number,
		staticBvh?: StaticObstacleBVH,
		opts: FootNavPathOptions = {},
	): THREE.Vector3[] {
		const startCell = this.findNearestWalkableCell(startX, startZ, 8);
		const goalCell = this.findNearestWalkableCell(goalX, goalZ, 8);
		if (!startCell || !goalCell) {
			return [new THREE.Vector3(goalX, getSurfaceHeight(goalX, goalZ, this.surfaceSource), goalZ)];
		}

		const roadCostScale = opts.roadCostScale ?? 1.0;
		const avoid = opts.avoidPos;
		const startIdx = startCell.gz * this.cols + startCell.gx;
		const goalIdx = goalCell.gz * this.cols + goalCell.gx;

		if (startIdx === goalIdx) {
			return [new THREE.Vector3(goalX, getSurfaceHeight(goalX, goalZ, this.surfaceSource), goalZ)];
		}

		this.searchStamp++;
		if (this.searchStamp >= 0xffffffff) {
			this.stamp.fill(0);
			this.searchStamp = 1;
		}
		const st = this.searchStamp;
		this.closed.fill(0);

		const heapIdx: number[] = [startIdx];
		const heapF: number[] = [0];
		this.stamp[startIdx] = st;
		this.gScore[startIdx] = 0;
		this.parent[startIdx] = -1;

		const heapSwap = (i: number, j: number) => {
			const ti = heapIdx[i];
			heapIdx[i] = heapIdx[j];
			heapIdx[j] = ti;
			const tf = heapF[i];
			heapF[i] = heapF[j];
			heapF[j] = tf;
		};

		const heapPush = (node: number, f: number) => {
			heapIdx.push(node);
			heapF.push(f);
			let i = heapIdx.length - 1;
			while (i > 0) {
				const p = (i - 1) >> 1;
				if (heapF[p] <= heapF[i]) break;
				heapSwap(i, p);
				i = p;
			}
		};

		const heapPop = (): number => {
			const top = heapIdx[0];
			const lastNode = heapIdx.pop()!;
			const lastF = heapF.pop()!;
			if (heapIdx.length > 0) {
				heapIdx[0] = lastNode;
				heapF[0] = lastF;
				let i = 0;
				const n = heapIdx.length;
				while (true) {
					const l = i * 2 + 1;
					const r = l + 1;
					let smallest = i;
					if (l < n && heapF[l] < heapF[smallest]) smallest = l;
					if (r < n && heapF[r] < heapF[smallest]) smallest = r;
					if (smallest === i) break;
					heapSwap(i, smallest);
					i = smallest;
				}
			}
			return top;
		};

		const dirs = [
			[1, 0, 1],
			[-1, 0, 1],
			[0, 1, 1],
			[0, -1, 1],
			[1, 1, 1.4142],
			[1, -1, 1.4142],
			[-1, 1, 1.4142],
			[-1, -1, 1.4142],
		];

		const octile = (gx: number, gz: number): number => {
			const dx = Math.abs(gx - goalCell.gx);
			const dz = Math.abs(gz - goalCell.gz);
			const minD = Math.min(dx, dz);
			const maxD = Math.max(dx, dz);
			return maxD + 0.4142 * minD;
		};

		heapF[0] = octile(startCell.gx, startCell.gz);

		const maxExpansions = opts.maxExpansions ?? 14000;
		let expansions = 0;
		let bestClosestIdx = startIdx;
		let bestClosestH = octile(startCell.gx, startCell.gz);
		let reachedGoal = false;

		while (heapIdx.length > 0 && expansions < maxExpansions) {
			const cur = heapPop();
			if (this.closed[cur]) continue;
			this.closed[cur] = 1;
			expansions++;

			if (cur === goalIdx) {
				reachedGoal = true;
				break;
			}

			const cgx = cur % this.cols;
			const cgz = Math.floor(cur / this.cols);
			const ch = octile(cgx, cgz);
			if (ch < bestClosestH) {
				bestClosestH = ch;
				bestClosestIdx = cur;
			}

			const curG = this.gScore[cur];

			for (let d = 0; d < 8; d++) {
				const dx = dirs[d][0];
				const dz = dirs[d][1];
				const stepLen = dirs[d][2];
				const ngx = cgx + dx;
				const ngz = cgz + dz;
				if (ngx < 0 || ngz < 0 || ngx >= this.cols || ngz >= this.rows) continue;
				const nIdx = ngz * this.cols + ngx;
				if (this.closed[nIdx] || this.blocked[nIdx]) continue;

				// Prevent corner-cutting through diagonal wall corners
				if (dx !== 0 && dz !== 0) {
					if (
						this.blocked[cgz * this.cols + ngx] ||
						this.blocked[ngz * this.cols + cgx]
					) {
						continue;
					}
				}

				let cellCost = this.baseCost[nIdx];
				if (this.isRoad[nIdx]) {
					cellCost = 1.0 + (cellCost - 1.0) * roadCostScale;
				}
				if (avoid) {
					const wx = this.cellCenterX(ngx);
					const wz = this.cellCenterZ(ngz);
					if ((wx - avoid.x) ** 2 + (wz - avoid.z) ** 2 < avoid.radius * avoid.radius) {
						cellCost += 10.0;
					}
				}

				const candG = curG + stepLen * cellCost;
				if (this.stamp[nIdx] !== st || candG < this.gScore[nIdx]) {
					this.stamp[nIdx] = st;
					this.gScore[nIdx] = candG;
					this.parent[nIdx] = cur;
					heapPush(nIdx, candG + octile(ngx, ngz));
				}
			}
		}

		const endNode = reachedGoal ? goalIdx : bestClosestIdx;
		const rawCells: Array<{ x: number; z: number; road: boolean }> = [];
		let trace = endNode;
		let safety = 0;
		while (trace !== -1 && safety++ < this.cols * this.rows) {
			const gx = trace % this.cols;
			const gz = Math.floor(trace / this.cols);
			rawCells.push({
				x: this.cellCenterX(gx),
				z: this.cellCenterZ(gz),
				road: this.isRoad[trace] === 1,
			});
			if (trace === startIdx) break;
			trace = this.parent[trace];
		}
		rawCells.reverse();

		if (rawCells.length === 0) {
			return [new THREE.Vector3(goalX, getSurfaceHeight(goalX, goalZ, this.surfaceSource), goalZ)];
		}

		// String-pull with corridor clearance & road discipline
		const waypoints: THREE.Vector3[] = [];
		let anchor = 0;
		const respectSidewalk = roadCostScale >= 0.75;

		while (anchor < rawCells.length - 1) {
			let furthest = anchor + 1;
			for (let probe = Math.min(rawCells.length - 1, anchor + 18); probe > anchor + 1; probe--) {
				const a = rawCells[anchor];
				const b = rawCells[probe];
				const dx = b.x - a.x;
				const dz = b.z - a.z;
				const len = Math.hypot(dx, dz);
				if (len < 0.05) {
					furthest = probe;
					break;
				}
				if (
					staticBvh &&
					!staticBvh.sweepCorridor(a.x, a.z, dx / len, dz / len, len, 0.44).clear
				) {
					continue;
				}
				if (respectSidewalk && this.segmentTouchesHighCostRoad(a.x, a.z, b.x, b.z)) {
					continue;
				}
				if (!this.segmentBlockedInGrid(a.x, a.z, b.x, b.z)) {
					furthest = probe;
					break;
				}
			}
			const nextPt = rawCells[furthest];
			waypoints.push(
				new THREE.Vector3(
					nextPt.x,
					getSurfaceHeight(nextPt.x, nextPt.z, this.surfaceSource),
					nextPt.z,
				),
			);
			anchor = furthest;
		}

		const goalSnapped = this.isCellWalkable(
			this.worldToCell(goalX, goalZ).gx,
			this.worldToCell(goalX, goalZ).gz,
		);
		if (reachedGoal && goalSnapped) {
			const finalVec = new THREE.Vector3(
				goalX,
				getSurfaceHeight(goalX, goalZ, this.surfaceSource),
				goalZ,
			);
			if (
				waypoints.length === 0 ||
				waypoints[waypoints.length - 1].distanceToSquared(finalVec) > 0.25
			) {
				waypoints.push(finalVec);
			} else {
				waypoints[waypoints.length - 1].copy(finalVec);
			}
		}

		return waypoints;
	}

	public findCoverSpot(
		originX: number,
		originZ: number,
		threatX: number,
		threatZ: number,
		maxRadius: number,
		staticBvh: StaticObstacleBVH,
	): THREE.Vector3 | null {
		const center = this.worldToCell(originX, originZ);
		const rCells = Math.max(2, Math.ceil(maxRadius / this.cellSize));
		let bestScore = Infinity;
		let bestPos: THREE.Vector3 | null = null;

		for (let dz = -rCells; dz <= rCells; dz += 2) {
			for (let dx = -rCells; dx <= rCells; dx += 2) {
				const gx = center.gx + dx;
				const gz = center.gz + dz;
				if (!this.isCellWalkable(gx, gz)) continue;
				const wx = this.cellCenterX(gx);
				const wz = this.cellCenterZ(gz);
				const distFromSelf = Math.hypot(wx - originX, wz - originZ);
				if (distFromSelf < 2.2 || distFromSelf > maxRadius) continue;

				const losToThreat = staticBvh.raycastSegment(wx, wz, threatX, threatZ);
				if (losToThreat.clear) continue;

				const losToSpot = staticBvh.raycastSegment(originX, originZ, wx, wz);
				const distThreat = Math.hypot(wx - threatX, wz - threatZ);
				const score =
					distFromSelf +
					(losToSpot.clear ? 0 : 7.5) +
					(distThreat < 6 ? 12 : 0) +
					this.baseCost[gz * this.cols + gx] * 0.8;

				if (score < bestScore) {
					bestScore = score;
					bestPos = new THREE.Vector3(wx, getSurfaceHeight(wx, wz, this.surfaceSource), wz);
				}
			}
		}
		return bestPos;
	}

	private extractPOIs(
		obstacles: ObstacleAABB[],
		roadGraph: TownRoadGraph,
		precinctDoor: { x: number; z: number },
	): void {
		const pushIfWalkable = (
			id: string,
			kind: FootPOIKind,
			label: string,
			x: number,
			z: number,
			lookX: number,
			lookZ: number,
		): void => {
			const snapped = this.findNearestWalkablePos(x, z, 4);
			if (!snapped) return;
			if (this.pois.some((p) => (p.x - snapped.x) ** 2 + (p.z - snapped.z) ** 2 < 36)) {
				return;
			}
			this.pois.push({
				id,
				kind,
				label,
				x: snapped.x,
				z: snapped.z,
				lookX,
				lookZ,
			});
		};

		pushIfWalkable(
			"poi-precinct",
			"precinct_front",
			"Precinct Plaza",
			precinctDoor.x + 3.2,
			precinctDoor.z + 2.5,
			precinctDoor.x,
			precinctDoor.z,
		);

		let bIdx = 0;
		for (const obs of obstacles) {
			if (obs.disabled) continue;
			const cx = obs.cx ?? (obs.minX + obs.maxX) * 0.5;
			const cz = obs.cz ?? (obs.minZ + obs.maxZ) * 0.5;
			if (obs.kind === "fountain") {
				const offsets = [
					[5.2, 0],
					[-5.2, 0],
					[0, 5.2],
					[0, -5.2],
				];
				offsets.forEach(([ox, oz], k) => {
					pushIfWalkable(
						`poi-fountain-${k}`,
						"park_plaza",
						"Civic Park Fountain",
						cx + ox,
						cz + oz,
						cx,
						cz,
					);
				});
			} else if (obs.kind === "building") {
				const hw = obs.halfW ?? (obs.maxX - obs.minX) * 0.5;
				const hd = obs.halfD ?? (obs.maxZ - obs.minZ) * 0.5;
				const side = bIdx % 4;
				const px = side === 0 ? cx + hw + 2.2 : side === 1 ? cx - hw - 2.2 : cx;
				const pz = side === 2 ? cz + hd + 2.2 : side === 3 ? cz - hd - 2.2 : cz;
				pushIfWalkable(
					`poi-store-${bIdx++}`,
					"storefront",
					"Storefront Curb",
					px,
					pz,
					cx,
					cz,
				);
			}
		}

		const cwNodes = roadGraph.nodes.filter((n) => n.hasCrosswalk);
		const roadHalf = isCustomMapSource(this.surfaceSource)
			? this.surfaceSource.roadNetwork.roadWidth * 0.5
			: this.surfaceSource.roadWidth * 0.5;
		for (let i = 0; i < cwNodes.length; i += 2) {
			const n = cwNodes[i];
			const off = roadHalf + 2.4;
			pushIfWalkable(
				`poi-cw-${n.id}`,
				"crosswalk_corner",
				"Intersection Crosswalk",
				n.x + (i % 4 === 0 ? off : -off),
				n.z + (i % 4 === 0 ? -off : off),
				n.x,
				n.z,
			);
		}
	}

	private cellCenterX(gx: number): number {
		return this.originX + (gx + 0.5) * this.cellSize;
	}

	private cellCenterZ(gz: number): number {
		return this.originZ + (gz + 0.5) * this.cellSize;
	}

	private segmentBlockedInGrid(x0: number, z0: number, x1: number, z1: number): boolean {
		const dist = Math.hypot(x1 - x0, z1 - z0);
		const steps = Math.max(2, Math.ceil(dist / (this.cellSize * 0.65)));
		for (let i = 1; i < steps; i++) {
			const t = i / steps;
			const c = this.worldToCell(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t);
			if (!this.isCellWalkable(c.gx, c.gz)) return true;
		}
		return false;
	}

	private segmentTouchesHighCostRoad(x0: number, z0: number, x1: number, z1: number): boolean {
		const dist = Math.hypot(x1 - x0, z1 - z0);
		const steps = Math.max(2, Math.ceil(dist / this.cellSize));
		for (let i = 1; i < steps; i++) {
			const t = i / steps;
			const c = this.worldToCell(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t);
			const idx = c.gz * this.cols + c.gx;
			if (this.isRoad[idx] && this.baseCost[idx] > 2.5) return true;
		}
		return false;
	}
}
