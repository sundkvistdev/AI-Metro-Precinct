import * as THREE from "three";
import type { CustomMapAsset, MapRoadEdgeDef, MapRoadNodeDef, MapZoneDef } from "@/src/assets/assetTypes";
import type { StaticObstacleBVH } from "../bvh/StaticObstacleBVH";
import { RoadGraphTypes } from "@/src/sim/roadGraph/RoadGraphTypes.ts";

export namespace RoadGraphUtils {
	import WorldConfig = RoadGraphTypes.WorldConfig;

	export function isCustomMap(src: CustomMapAsset | WorldConfig): src is CustomMapAsset {
		return "roadNetwork" in src;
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

	export function distToSegmentSq2D(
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

	export function computeBezierArcLength(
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
					if (zDef.kind === "apron" && pointInZone(x, z, zDef)) {
						return surfaceHeights.apron;
					}
				}
				for (let i = 0; i < zones.length; i++) {
					const zDef = zones[i];
					if (zDef.kind === "park" && pointInZone(x, z, zDef)) {
						return surfaceHeights.park;
					}
				}
				for (let i = 0; i < zones.length; i++) {
					const zDef = zones[i];
					if (zDef.kind === "sidewalk" && pointInZone(x, z, zDef)) {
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

	export function round2(n: number): number {
		return Math.round(n * 100) / 100;
	}

	export function intersectLines2D(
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
			if (a.nodeType === "join" && incA.length === 1) {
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
			if (b.nodeType === "join" && incB.length === 1) {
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
			if (n.nodeType === "join" && inc.length === 2) {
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
			if (count >= 3 && n.nodeType === "join") {
				n.nodeType = "junction";
				adjustedCount += 1;
			} else if (count === 2 && n.nodeType === "join") {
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
}
