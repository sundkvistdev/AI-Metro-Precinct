import type {
	CompiledBinaryMeshNode,
	CompiledBinaryModelData,
	CrashPartSpec,
	HingePartSpec,
	ModelFlagsDef,
	ModelMaterialDef,
	ProceduralModelAsset,
	SeatPartSpec,
} from "../assets/assetTypes.ts";
import HuffmanCodec from "./HuffmanCodec.mts";
import {
	type TessellatedGeometryData,
	type TessellatedMeshNode,
	tessellateModelParts,
} from "./proceduralMeshTessellator.mts";

const BOBJ_MAGIC = [0x42, 0x4f, 0x42, 0x4a]; // "BOBJ"
const BOBJ_VERSION = 1;

interface SerializedMeshNodeMeta {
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
	geoIndex?: number;
	children?: SerializedMeshNodeMeta[];
}

interface SerializedModelHeader {
	id: string;
	seed: number;
	flags?: ModelFlagsDef;
	materials: Record<string, ModelMaterialDef>;
	nodes: SerializedMeshNodeMeta[];
}

class BinaryWriter {
	private buf: Uint8Array;
	private view: DataView;
	private pos = 0;

	constructor(initialCapacity = 4096) {
		this.buf = new Uint8Array(initialCapacity);
		this.view = new DataView(this.buf.buffer);
	}

	public writeUint8(v: number): void {
		this.ensure(1);
		this.buf[this.pos++] = v & 0xff;
	}

	public writeInt8(v: number): void {
		this.ensure(1);
		this.view.setInt8(this.pos, v);
		this.pos += 1;
	}

	public writeUint16(v: number): void {
		this.ensure(2);
		this.view.setUint16(this.pos, v, true);
		this.pos += 2;
	}

	public writeUint32(v: number): void {
		this.ensure(4);
		this.view.setUint32(this.pos, v, true);
		this.pos += 4;
	}

	public writeFloat32(v: number): void {
		this.ensure(4);
		this.view.setFloat32(this.pos, v, true);
		this.pos += 4;
	}

	public writeBytes(bytes: Uint8Array): void {
		this.ensure(bytes.length);
		this.buf.set(bytes, this.pos);
		this.pos += bytes.length;
	}

	public finish(): Uint8Array {
		return this.buf.slice(0, this.pos);
	}

	private ensure(extra: number): void {
		const needed = this.pos + extra;
		if (needed <= this.buf.length) return;
		let newCap = this.buf.length * 2;
		while (newCap < needed) newCap *= 2;
		const next = new Uint8Array(newCap);
		next.set(this.buf);
		this.buf = next;
		this.view = new DataView(this.buf.buffer);
	}
}

export interface EncodedModelResult {
	bytes: Uint8Array;
	rawBytes: number;
	compressedBytes: number;
	vertexCount: number;
	triangleCount: number;
}

export class BinaryModelCodec {
	public static encodeAsset(asset: ProceduralModelAsset): EncodedModelResult {
		const tessellated = tessellateModelParts(asset.parts);
		const geometries: TessellatedGeometryData[] = [];
		let totalVertices = 0;
		let totalTriangles = 0;

		const collectNode = (node: TessellatedMeshNode): SerializedMeshNodeMeta => {
			let geoIndex: number | undefined;
			if (node.geometry) {
				geoIndex = geometries.length;
				geometries.push(node.geometry);
				totalVertices += Math.floor(node.geometry.positions.length / 3);
				totalTriangles += Math.floor(node.geometry.indices.length / 3);
			}
			return {
				id: node.id,
				tag: node.tag,
				kind: node.kind,
				position: node.position,
				rotation: node.rotation,
				materialRef: node.materialRef,
				castShadow: node.castShadow,
				receiveShadow: node.receiveShadow,
				visible: node.visible,
				crashPart: node.crashPart,
				hinge: node.hinge,
				seat: node.seat,
				geoIndex,
				children: node.children ? node.children.map((c) => collectNode(c)) : undefined,
			};
		};

		const header: SerializedModelHeader = {
			id: asset.id,
			seed: asset.seed,
			flags: asset.flags,
			materials: asset.materials,
			nodes: tessellated.map((n) => collectNode(n)),
		};

		const encoder = new TextEncoder();
		const headerBytes = encoder.encode(JSON.stringify(header));
		const writer = new BinaryWriter(4096 + geometries.length * 512);

		for (const b of BOBJ_MAGIC) writer.writeUint8(b);
		writer.writeUint8(BOBJ_VERSION);
		writer.writeUint32(headerBytes.length);
		writer.writeBytes(headerBytes);
		writer.writeUint16(geometries.length);

		for (const geo of geometries) {
			const vCount = Math.floor(geo.positions.length / 3);
			const iCount = geo.indices.length;
			writer.writeUint32(vCount);
			writer.writeUint32(iCount);

			let minX = Infinity;
			let minY = Infinity;
			let minZ = Infinity;
			let maxX = -Infinity;
			let maxY = -Infinity;
			let maxZ = -Infinity;
			for (let v = 0; v < vCount; v++) {
				const x = geo.positions[v * 3];
				const y = geo.positions[v * 3 + 1];
				const z = geo.positions[v * 3 + 2];
				if (x < minX) minX = x;
				if (y < minY) minY = y;
				if (z < minZ) minZ = z;
				if (x > maxX) maxX = x;
				if (y > maxY) maxY = y;
				if (z > maxZ) maxZ = z;
			}
			if (vCount === 0) {
				minX = minY = minZ = maxX = maxY = maxZ = 0;
			}
			const spanX = Math.max(1e-6, maxX - minX);
			const spanY = Math.max(1e-6, maxY - minY);
			const spanZ = Math.max(1e-6, maxZ - minZ);

			let minU = Infinity;
			let minV = Infinity;
			let maxU = -Infinity;
			let maxV = -Infinity;
			for (let v = 0; v < vCount; v++) {
				const pu = geo.uvs[v * 2];
				const pv = geo.uvs[v * 2 + 1];
				if (pu < minU) minU = pu;
				if (pv < minV) minV = pv;
				if (pu > maxU) maxU = pu;
				if (pv > maxV) maxV = pv;
			}
			if (vCount === 0) {
				minU = minV = maxU = maxV = 0;
			}
			const spanU = Math.max(1e-6, maxU - minU);
			const spanV = Math.max(1e-6, maxV - minV);

			writer.writeFloat32(minX);
			writer.writeFloat32(minY);
			writer.writeFloat32(minZ);
			writer.writeFloat32(spanX);
			writer.writeFloat32(spanY);
			writer.writeFloat32(spanZ);
			writer.writeFloat32(minU);
			writer.writeFloat32(minV);
			writer.writeFloat32(spanU);
			writer.writeFloat32(spanV);

			// Compact quantized OBJ vertices (v)
			for (let v = 0; v < vCount; v++) {
				const qx = Math.round(((geo.positions[v * 3] - minX) / spanX) * 65535);
				const qy = Math.round(((geo.positions[v * 3 + 1] - minY) / spanY) * 65535);
				const qz = Math.round(((geo.positions[v * 3 + 2] - minZ) / spanZ) * 65535);
				writer.writeUint16(Math.max(0, Math.min(65535, qx)));
				writer.writeUint16(Math.max(0, Math.min(65535, qy)));
				writer.writeUint16(Math.max(0, Math.min(65535, qz)));
			}

			// Compact quantized vertex normals (vn)
			for (let v = 0; v < vCount; v++) {
				const nx = Math.round(Math.max(-1, Math.min(1, geo.normals[v * 3])) * 127);
				const ny = Math.round(Math.max(-1, Math.min(1, geo.normals[v * 3 + 1])) * 127);
				const nz = Math.round(Math.max(-1, Math.min(1, geo.normals[v * 3 + 2])) * 127);
				writer.writeInt8(nx);
				writer.writeInt8(ny);
				writer.writeInt8(nz);
			}

			// Compact quantized UVs (vt)
			for (let v = 0; v < vCount; v++) {
				const qu = Math.round(((geo.uvs[v * 2] - minU) / spanU) * 65535);
				const qv = Math.round(((geo.uvs[v * 2 + 1] - minV) / spanV) * 65535);
				writer.writeUint16(Math.max(0, Math.min(65535, qu)));
				writer.writeUint16(Math.max(0, Math.min(65535, qv)));
			}

			// Compact triangle face indices (f)
			const useUint32 = vCount > 65535 ? 1 : 0;
			writer.writeUint8(useUint32);
			for (let i = 0; i < iCount; i++) {
				if (useUint32) {
					writer.writeUint32(geo.indices[i]);
				} else {
					writer.writeUint16(geo.indices[i]);
				}
			}
		}

		const rawPayload = writer.finish();
		const huffmanEncoded = HuffmanCodec.encode(rawPayload);

		return {
			bytes: huffmanEncoded,
			rawBytes: rawPayload.length,
			compressedBytes: huffmanEncoded.length,
			vertexCount: totalVertices,
			triangleCount: totalTriangles,
		};
	}

	public static decode(encoded: Uint8Array): CompiledBinaryModelData {
		const raw = HuffmanCodec.decode(encoded);
		if (raw.length < 11) {
			throw new Error("Invalid BOBJ buffer");
		}
		for (let i = 0; i < 4; i++) {
			if (raw[i] !== BOBJ_MAGIC[i]) {
				throw new Error("Invalid BOBJ magic header");
			}
		}

		const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
		let pos = 5;
		const headerLen = view.getUint32(pos, true);
		pos += 4;
		const headerJson = new TextDecoder().decode(raw.subarray(pos, pos + headerLen));
		pos += headerLen;
		const header = JSON.parse(headerJson) as SerializedModelHeader;

		const geoCount = view.getUint16(pos, true);
		pos += 2;

		const geometries: TessellatedGeometryData[] = [];
		let totalVertices = 0;
		let totalTriangles = 0;

		for (let g = 0; g < geoCount; g++) {
			const vCount = view.getUint32(pos, true);
			pos += 4;
			const iCount = view.getUint32(pos, true);
			pos += 4;
			totalVertices += vCount;
			totalTriangles += Math.floor(iCount / 3);

			const minX = view.getFloat32(pos, true);
			pos += 4;
			const minY = view.getFloat32(pos, true);
			pos += 4;
			const minZ = view.getFloat32(pos, true);
			pos += 4;
			const spanX = view.getFloat32(pos, true);
			pos += 4;
			const spanY = view.getFloat32(pos, true);
			pos += 4;
			const spanZ = view.getFloat32(pos, true);
			pos += 4;
			const minU = view.getFloat32(pos, true);
			pos += 4;
			const minV = view.getFloat32(pos, true);
			pos += 4;
			const spanU = view.getFloat32(pos, true);
			pos += 4;
			const spanV = view.getFloat32(pos, true);
			pos += 4;

			const positions = new Float32Array(vCount * 3);
			for (let v = 0; v < vCount; v++) {
				const qx = view.getUint16(pos, true);
				const qy = view.getUint16(pos + 2, true);
				const qz = view.getUint16(pos + 4, true);
				pos += 6;
				positions[v * 3] = minX + (qx / 65535) * spanX;
				positions[v * 3 + 1] = minY + (qy / 65535) * spanY;
				positions[v * 3 + 2] = minZ + (qz / 65535) * spanZ;
			}

			const normals = new Float32Array(vCount * 3);
			for (let v = 0; v < vCount; v++) {
				const nx = view.getInt8(pos++) / 127;
				const ny = view.getInt8(pos++) / 127;
				const nz = view.getInt8(pos++) / 127;
				const len = Math.hypot(nx, ny, nz) || 1;
				normals[v * 3] = nx / len;
				normals[v * 3 + 1] = ny / len;
				normals[v * 3 + 2] = nz / len;
			}

			const uvs = new Float32Array(vCount * 2);
			for (let v = 0; v < vCount; v++) {
				const qu = view.getUint16(pos, true);
				const qv = view.getUint16(pos + 2, true);
				pos += 4;
				uvs[v * 2] = minU + (qu / 65535) * spanU;
				uvs[v * 2 + 1] = minV + (qv / 65535) * spanV;
			}

			const useUint32 = raw[pos++];
			const indices = new Uint32Array(iCount);
			for (let i = 0; i < iCount; i++) {
				if (useUint32) {
					indices[i] = view.getUint32(pos, true);
					pos += 4;
				} else {
					indices[i] = view.getUint16(pos, true);
					pos += 2;
				}
			}

			geometries.push({ positions, normals, uvs, indices });
		}

		const rebuildNode = (meta: SerializedMeshNodeMeta): CompiledBinaryMeshNode => {
			const geo = meta.geoIndex !== undefined ? geometries[meta.geoIndex] : undefined;
			return {
				id: meta.id,
				tag: meta.tag,
				kind: meta.kind,
				position: meta.position,
				rotation: meta.rotation,
				materialRef: meta.materialRef,
				castShadow: meta.castShadow,
				receiveShadow: meta.receiveShadow,
				visible: meta.visible,
				crashPart: meta.crashPart,
				hinge: meta.hinge,
				seat: meta.seat,
				positions: geo?.positions,
				normals: geo?.normals,
				uvs: geo?.uvs,
				indices: geo?.indices,
				children: meta.children ? meta.children.map((c) => rebuildNode(c)) : undefined,
			};
		};

		return {
			format: "smbf-v1",
			id: header.id,
			seed: header.seed,
			flags: header.flags,
			materials: header.materials,
			rootNodes: header.nodes.map((n) => rebuildNode(n)),
			stats: {
				rawBytes: raw.length,
				compressedBytes: encoded.length,
				vertexCount: totalVertices,
				triangleCount: totalTriangles,
			},
		};
	}
}

export default BinaryModelCodec;
