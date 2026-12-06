import type {
	CrashPartSpec,
	CustomBufferMeshSpec,
	ExtrudeMeshSpec,
	HingePartSpec,
	LatheMeshSpec,
	ModelPartDef,
	SeatPartSpec,
	UVTransformSpec,
} from "../assets/assetTypes.ts";

export interface TessellatedGeometryData {
	positions: Float32Array;
	normals: Float32Array;
	uvs: Float32Array;
	indices: Uint32Array;
}

export interface TessellatedMeshNode {
	id: string;
	tag?: string;
	kind: "group" | "mesh";
	position?: [number, number, number];
	rotation?: [number, number, number];
	materialRef?: string;
	castShadow?: boolean;
	receiveShadow?: boolean;
	visible?: boolean;
	crashPart?: CrashPartSpec;
	hinge?: HingePartSpec;
	seat?: SeatPartSpec;
	geometry?: TessellatedGeometryData;
	children?: TessellatedMeshNode[];
}

function applyUvTransform(uvs: Float32Array, uv?: UVTransformSpec): void {
	if (!uv) return;
	const repX = uv.repeat?.[0] ?? 1;
	const repY = uv.repeat?.[1] ?? 1;
	const offX = uv.offset?.[0] ?? 0;
	const offY = uv.offset?.[1] ?? 0;
	const rot = uv.rotation ?? 0;
	const cx = uv.center?.[0] ?? 0;
	const cy = uv.center?.[1] ?? 0;
	const cosR = Math.cos(rot);
	const sinR = Math.sin(rot);

	for (let i = 0; i < uvs.length; i += 2) {
		let u = uvs[i] * repX + offX;
		let v = uvs[i + 1] * repY + offY;
		if (rot !== 0) {
			const du = u - cx;
			const dv = v - cy;
			u = du * cosR - dv * sinR + cx;
			v = du * sinR + dv * cosR + cy;
		}
		uvs[i] = u;
		uvs[i + 1] = v;
	}
}

export function buildBoxGeometry(w: number, h: number, d: number): TessellatedGeometryData {
	const hx = w * 0.5;
	const hy = h * 0.5;
	const hz = d * 0.5;

	const faces: Array<{
		n: [number, number, number];
		v: Array<[number, number, number]>;
	}> = [
		// +X right
		{
			n: [1, 0, 0],
			v: [
				[hx, hy, hz],
				[hx, hy, -hz],
				[hx, -hy, hz],
				[hx, -hy, -hz],
			],
		},
		// -X left
		{
			n: [-1, 0, 0],
			v: [
				[-hx, hy, -hz],
				[-hx, hy, hz],
				[-hx, -hy, -hz],
				[-hx, -hy, hz],
			],
		},
		// +Y top
		{
			n: [0, 1, 0],
			v: [
				[-hx, hy, -hz],
				[hx, hy, -hz],
				[-hx, hy, hz],
				[hx, hy, hz],
			],
		},
		// -Y bottom
		{
			n: [0, -1, 0],
			v: [
				[-hx, -hy, hz],
				[hx, -hy, hz],
				[-hx, -hy, -hz],
				[hx, -hy, -hz],
			],
		},
		// +Z front
		{
			n: [0, 0, 1],
			v: [
				[-hx, hy, hz],
				[hx, hy, hz],
				[-hx, -hy, hz],
				[hx, -hy, hz],
			],
		},
		// -Z back
		{
			n: [0, 0, -1],
			v: [
				[hx, hy, -hz],
				[-hx, hy, -hz],
				[hx, -hy, -hz],
				[-hx, -hy, -hz],
			],
		},
	];

	const positions = new Float32Array(24 * 3);
	const normals = new Float32Array(24 * 3);
	const uvs = new Float32Array(24 * 2);
	const indices = new Uint32Array(36);

	const faceUvs: Array<[number, number]> = [
		[0, 1],
		[1, 1],
		[0, 0],
		[1, 0],
	];

	let vi = 0;
	let ii = 0;
	for (let f = 0; f < 6; f++) {
		const face = faces[f];
		const base = vi;
		for (let k = 0; k < 4; k++) {
			positions[vi * 3] = face.v[k][0];
			positions[vi * 3 + 1] = face.v[k][1];
			positions[vi * 3 + 2] = face.v[k][2];
			normals[vi * 3] = face.n[0];
			normals[vi * 3 + 1] = face.n[1];
			normals[vi * 3 + 2] = face.n[2];
			uvs[vi * 2] = faceUvs[k][0];
			uvs[vi * 2 + 1] = faceUvs[k][1];
			vi++;
		}
		indices[ii++] = base;
		indices[ii++] = base + 2;
		indices[ii++] = base + 1;
		indices[ii++] = base + 2;
		indices[ii++] = base + 3;
		indices[ii++] = base + 1;
	}

	return { positions, normals, uvs, indices };
}

export function buildPlaneGeometry(w: number, h: number): TessellatedGeometryData {
	const hx = w * 0.5;
	const hy = h * 0.5;
	const positions = new Float32Array([
		-hx, hy, 0,
		hx, hy, 0,
		-hx, -hy, 0,
		hx, -hy, 0,
	]);
	const normals = new Float32Array([
		0, 0, 1,
		0, 0, 1,
		0, 0, 1,
		0, 0, 1,
	]);
	const uvs = new Float32Array([
		0, 1,
		1, 1,
		0, 0,
		1, 0,
	]);
	const indices = new Uint32Array([0, 2, 1, 2, 3, 1]);
	return { positions, normals, uvs, indices };
}

export function buildCylinderGeometry(
	rTop: number,
	rBot: number,
	height: number,
	radialSegments = 16,
): TessellatedGeometryData {
	const segs = Math.max(3, Math.floor(radialSegments));
	const posList: number[] = [];
	const normList: number[] = [];
	const uvList: number[] = [];
	const idxList: number[] = [];

	const halfH = height * 0.5;
	const slope = rBot - rTop;

	// Torso / side walls: 2 rows of (segs + 1) vertices
	const torsoStart = 0;
	for (let yIdx = 0; yIdx <= 1; yIdx++) {
		const v = 1 - yIdx;
		const radius = yIdx === 0 ? rTop : rBot;
		const y = yIdx === 0 ? halfH : -halfH;
		for (let x = 0; x <= segs; x++) {
			const u = x / segs;
			const theta = u * Math.PI * 2;
			const sinT = Math.sin(theta);
			const cosT = Math.cos(theta);
			posList.push(radius * sinT, y, radius * cosT);

			const ny = slope / height;
			const len = Math.hypot(sinT, ny, cosT) || 1;
			normList.push(sinT / len, ny / len, cosT / len);
			uvList.push(u, v);
		}
	}

	const rowStride = segs + 1;
	for (let x = 0; x < segs; x++) {
		const a = torsoStart + x;
		const b = torsoStart + rowStride + x;
		const c = torsoStart + rowStride + x + 1;
		const d = torsoStart + x + 1;
		idxList.push(a, b, d);
		idxList.push(b, c, d);
	}

	const addCap = (isTop: boolean): void => {
		const radius = isTop ? rTop : rBot;
		if (radius <= 0.0001) return;
		const y = isTop ? halfH : -halfH;
		const sign = isTop ? 1 : -1;
		const centerIdx = posList.length / 3;
		posList.push(0, y, 0);
		normList.push(0, sign, 0);
		uvList.push(0.5, 0.5);

		const rimStart = posList.length / 3;
		for (let x = 0; x <= segs; x++) {
			const theta = (x / segs) * Math.PI * 2;
			const sinT = Math.sin(theta);
			const cosT = Math.cos(theta);
			posList.push(radius * sinT, y, radius * cosT);
			normList.push(0, sign, 0);
			uvList.push(cosT * 0.5 + 0.5, sinT * 0.5 * sign + 0.5);
		}

		for (let x = 0; x < segs; x++) {
			const i1 = rimStart + x;
			const i2 = rimStart + x + 1;
			if (isTop) {
				idxList.push(centerIdx, i1, i2);
			} else {
				idxList.push(centerIdx, i2, i1);
			}
		}
	};

	addCap(true);
	addCap(false);

	return {
		positions: new Float32Array(posList),
		normals: new Float32Array(normList),
		uvs: new Float32Array(uvList),
		indices: new Uint32Array(idxList),
	};
}

export function buildSphereGeometry(
	radius: number,
	widthSegs = 16,
	heightSegs = 12,
): TessellatedGeometryData {
	const wSeg = Math.max(3, Math.floor(widthSegs));
	const hSeg = Math.max(2, Math.floor(heightSegs));
	const posList: number[] = [];
	const normList: number[] = [];
	const uvList: number[] = [];
	const idxList: number[] = [];

	const grid: number[][] = [];
	let vCount = 0;
	for (let iy = 0; iy <= hSeg; iy++) {
		const row: number[] = [];
		const v = iy / hSeg;
		const phi = v * Math.PI;
		for (let ix = 0; ix <= wSeg; ix++) {
			const u = ix / wSeg;
			const theta = u * Math.PI * 2;
			const nx = -Math.cos(theta) * Math.sin(phi);
			const ny = Math.cos(phi);
			const nz = Math.sin(theta) * Math.sin(phi);
			posList.push(radius * nx, radius * ny, radius * nz);
			normList.push(nx, ny, nz);
			uvList.push(u, 1 - v);
			row.push(vCount++);
		}
		grid.push(row);
	}

	for (let iy = 0; iy < hSeg; iy++) {
		for (let ix = 0; ix < wSeg; ix++) {
			const a = grid[iy][ix + 1];
			const b = grid[iy][ix];
			const c = grid[iy + 1][ix];
			const d = grid[iy + 1][ix + 1];
			if (iy !== 0) idxList.push(a, b, d);
			if (iy !== hSeg - 1) idxList.push(b, c, d);
		}
	}

	return {
		positions: new Float32Array(posList),
		normals: new Float32Array(normList),
		uvs: new Float32Array(uvList),
		indices: new Uint32Array(idxList),
	};
}

function triangulatePolygon2D(pts: Array<[number, number]>): number[] {
	const n = pts.length;
	if (n < 3) return [];
	if (n === 3) return [0, 1, 2];

	// Signed area to detect winding
	let area = 0;
	for (let i = 0; i < n; i++) {
		const [x1, y1] = pts[i];
		const [x2, y2] = pts[(i + 1) % n];
		area += x1 * y2 - x2 * y1;
	}
	const indices = Array.from({ length: n }, (_, i) => i);
	if (area < 0) indices.reverse();

	const tris: number[] = [];
	let guard = 0;
	while (indices.length > 3 && guard < n * n) {
		guard++;
		let earFound = false;
		for (let i = 0; i < indices.length; i++) {
			const iPrev = indices[(i - 1 + indices.length) % indices.length];
			const iCurr = indices[i];
			const iNext = indices[(i + 1) % indices.length];
			const a = pts[iPrev];
			const b = pts[iCurr];
			const c = pts[iNext];
			const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
			if (cross <= 1e-8) continue;

			let containsPoint = false;
			for (let j = 0; j < indices.length; j++) {
				const idx = indices[j];
				if (idx === iPrev || idx === iCurr || idx === iNext) continue;
				const p = pts[idx];
				const c1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
				const c2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]);
				const c3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
				if (c1 >= -1e-7 && c2 >= -1e-7 && c3 >= -1e-7) {
					containsPoint = true;
					break;
				}
			}
			if (containsPoint) continue;

			tris.push(iPrev, iCurr, iNext);
			indices.splice(i, 1);
			earFound = true;
			break;
		}
		if (!earFound) break;
	}
	if (indices.length === 3) {
		tris.push(indices[0], indices[1], indices[2]);
	}
	return tris;
}

export function buildExtrudeGeometry(spec: ExtrudeMeshSpec): TessellatedGeometryData {
	const pts = spec.points;
	if (pts.length < 3) return buildBoxGeometry(1, 1, Math.max(0.1, spec.depth));

	let minX = Infinity;
	let maxX = -Infinity;
	let minY = Infinity;
	let maxY = -Infinity;
	for (const [x, y] of pts) {
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
	}
	const spanX = Math.max(1e-4, maxX - minX);
	const spanY = Math.max(1e-4, maxY - minY);
	const depth = spec.depth;

	const capTris = triangulatePolygon2D(pts);
	const posList: number[] = [];
	const normList: number[] = [];
	const uvList: number[] = [];
	const idxList: number[] = [];

	// Back cap z = 0 (-Z)
	const backBase = 0;
	for (const [x, y] of pts) {
		posList.push(x, y, 0);
		normList.push(0, 0, -1);
		uvList.push((x - minX) / spanX, (y - minY) / spanY);
	}
	for (let i = 0; i < capTris.length; i += 3) {
		idxList.push(backBase + capTris[i], backBase + capTris[i + 2], backBase + capTris[i + 1]);
	}

	// Front cap z = depth (+Z)
	const frontBase = posList.length / 3;
	for (const [x, y] of pts) {
		posList.push(x, y, depth);
		normList.push(0, 0, 1);
		uvList.push((x - minX) / spanX, (y - minY) / spanY);
	}
	for (let i = 0; i < capTris.length; i += 3) {
		idxList.push(frontBase + capTris[i], frontBase + capTris[i + 1], frontBase + capTris[i + 2]);
	}

	// Side walls
	let area = 0;
	for (let i = 0; i < pts.length; i++) {
		const [x1, y1] = pts[i];
		const [x2, y2] = pts[(i + 1) % pts.length];
		area += x1 * y2 - x2 * y1;
	}
	const ccw = area >= 0;

	for (let i = 0; i < pts.length; i++) {
		const [x1, y1] = pts[i];
		const [x2, y2] = pts[(i + 1) % pts.length];
		const dx = x2 - x1;
		const dy = y2 - y1;
		const len = Math.hypot(dx, dy) || 1;
		const nx = ccw ? dy / len : -dy / len;
		const ny = ccw ? -dx / len : dx / len;

		const sideBase = posList.length / 3;
		posList.push(x1, y1, 0, x2, y2, 0, x2, y2, depth, x1, y1, depth);
		for (let k = 0; k < 4; k++) normList.push(nx, ny, 0);
		uvList.push(0, 0, 1, 0, 1, 1, 0, 1);
		if (ccw) {
			idxList.push(sideBase, sideBase + 1, sideBase + 2, sideBase, sideBase + 2, sideBase + 3);
		} else {
			idxList.push(sideBase, sideBase + 2, sideBase + 1, sideBase, sideBase + 3, sideBase + 2);
		}
	}

	return {
		positions: new Float32Array(posList),
		normals: new Float32Array(normList),
		uvs: new Float32Array(uvList),
		indices: new Uint32Array(idxList),
	};
}

export function buildLatheGeometry(spec: LatheMeshSpec): TessellatedGeometryData {
	const pts = spec.points;
	const segs = Math.max(4, Math.floor(spec.segments ?? 16));
	if (pts.length < 2) return buildCylinderGeometry(0.5, 0.5, 1, segs);

	const posList: number[] = [];
	const normList: number[] = [];
	const uvList: number[] = [];
	const idxList: number[] = [];

	for (let i = 0; i <= segs; i++) {
		const u = i / segs;
		const phi = u * Math.PI * 2;
		const sinPhi = Math.sin(phi);
		const cosPhi = Math.cos(phi);
		for (let j = 0; j < pts.length; j++) {
			const [r, y] = pts[j];
			posList.push(r * sinPhi, y, r * cosPhi);
			const prev = pts[Math.max(0, j - 1)];
			const next = pts[Math.min(pts.length - 1, j + 1)];
			const dr = next[0] - prev[0];
			const dy = next[1] - prev[1];
			const len = Math.hypot(dy, -dr) || 1;
			const nr = dy / len;
			const ny = -dr / len;
			normList.push(nr * sinPhi, ny, nr * cosPhi);
			uvList.push(u, j / (pts.length - 1));
		}
	}

	const stride = pts.length;
	for (let i = 0; i < segs; i++) {
		for (let j = 0; j < stride - 1; j++) {
			const a = i * stride + j;
			const b = (i + 1) * stride + j;
			const c = (i + 1) * stride + j + 1;
			const d = i * stride + j + 1;
			idxList.push(a, b, d);
			idxList.push(b, c, d);
		}
	}

	return {
		positions: new Float32Array(posList),
		normals: new Float32Array(normList),
		uvs: new Float32Array(uvList),
		indices: new Uint32Array(idxList),
	};
}

export function buildCustomBufferGeometry(spec: CustomBufferMeshSpec): TessellatedGeometryData {
	const vCount = Math.floor(spec.positions.length / 3);
	const positions = new Float32Array(spec.positions);
	const indices = spec.indices && spec.indices.length > 0
		? new Uint32Array(spec.indices)
		: Uint32Array.from({ length: vCount }, (_, i) => i);

	const uvs = spec.uvs && spec.uvs.length >= vCount * 2
		? new Float32Array(spec.uvs.slice(0, vCount * 2))
		: new Float32Array(vCount * 2);

	let normals: Float32Array;
	if (spec.normals && spec.normals.length >= vCount * 3) {
		normals = new Float32Array(spec.normals.slice(0, vCount * 3));
	} else {
		normals = new Float32Array(vCount * 3);
		for (let i = 0; i + 2 < indices.length; i += 3) {
			const ia = indices[i] * 3;
			const ib = indices[i + 1] * 3;
			const ic = indices[i + 2] * 3;
			const ux = positions[ib] - positions[ia];
			const uy = positions[ib + 1] - positions[ia + 1];
			const uz = positions[ib + 2] - positions[ia + 2];
			const vx = positions[ic] - positions[ia];
			const vy = positions[ic + 1] - positions[ia + 1];
			const vz = positions[ic + 2] - positions[ia + 2];
			const nx = uy * vz - uz * vy;
			const ny = uz * vx - ux * vz;
			const nz = ux * vy - uy * vx;
			normals[ia] += nx;
			normals[ia + 1] += ny;
			normals[ia + 2] += nz;
			normals[ib] += nx;
			normals[ib + 1] += ny;
			normals[ib + 2] += nz;
			normals[ic] += nx;
			normals[ic + 1] += ny;
			normals[ic + 2] += nz;
		}
		for (let v = 0; v < vCount; v++) {
			const o = v * 3;
			const len = Math.hypot(normals[o], normals[o + 1], normals[o + 2]) || 1;
			normals[o] /= len;
			normals[o + 1] /= len;
			normals[o + 2] /= len;
		}
	}

	return { positions, normals, uvs, indices };
}

export function tessellatePart(part: ModelPartDef): TessellatedMeshNode {
	const dims = part.dimensions ?? [1, 1, 1];

	if (part.kind === "group") {
		return {
			id: part.id,
			tag: part.tag,
			kind: "group",
			position: part.position,
			rotation: part.rotation,
			materialRef: part.materialRef,
			castShadow: part.castShadow,
			receiveShadow: part.receiveShadow,
			visible: part.visible,
			crashPart: part.crashPart,
			hinge: part.hinge,
			seat: part.seat,
			children: (part.children ?? []).map((child) => tessellatePart(child)),
		};
	}

	let geometry: TessellatedGeometryData;
	switch (part.kind) {
		case "box":
			geometry = buildBoxGeometry(dims[0], dims[1], dims[2]);
			break;
		case "cylinder":
			geometry = buildCylinderGeometry(dims[0], dims[1], dims[2], part.radiusSegments ?? 16);
			break;
		case "sphere":
			geometry = buildSphereGeometry(
				dims[0],
				part.radiusSegments ?? 16,
				Math.max(8, Math.round((part.radiusSegments ?? 16) * 0.75)),
			);
			break;
		case "plane":
			geometry = buildPlaneGeometry(dims[0], dims[1]);
			break;
		case "extrude":
			geometry = part.extrude
				? buildExtrudeGeometry(part.extrude)
				: buildBoxGeometry(dims[0], dims[1], dims[2]);
			break;
		case "lathe":
			geometry = part.lathe
				? buildLatheGeometry(part.lathe)
				: buildCylinderGeometry(dims[0], dims[1], dims[2], part.radiusSegments ?? 16);
			break;
		case "mesh":
			geometry = part.customMesh
				? buildCustomBufferGeometry(part.customMesh)
				: buildBoxGeometry(dims[0], dims[1], dims[2]);
			break;
		default:
			geometry = buildBoxGeometry(dims[0], dims[1], dims[2]);
			break;
	}

	applyUvTransform(geometry.uvs, part.uv);

	return {
		id: part.id,
		tag: part.tag,
		kind: "mesh",
		position: part.position,
		rotation: part.rotation,
		materialRef: part.materialRef,
		castShadow: part.castShadow,
		receiveShadow: part.receiveShadow,
		visible: part.visible,
		crashPart: part.crashPart,
		hinge: part.hinge,
		seat: part.seat,
		geometry,
		children: part.children ? part.children.map((child) => tessellatePart(child)) : undefined,
	};
}

export function tessellateModelParts(parts: ModelPartDef[]): TessellatedMeshNode[] {
	return parts.map((part) => tessellatePart(part));
}
