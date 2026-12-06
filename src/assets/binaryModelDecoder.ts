import { CompiledBinaryMeshNode, CompiledBinaryModelData, CrashPartSpec, HingePartSpec, ModelFlagsDef, ModelMaterialDef, SeatPartSpec } from './assetTypes';

const SMBF_MAGIC = [0x53, 0x4d, 0x42, 0x46]; // "SMBF"
const BOBJ_MAGIC = [0x42, 0x4f, 0x42, 0x4a]; // "BOBJ"
const FLAG_HUFFMAN = 1;
const MAX_CODE_BITS = 15;
const SMBF_HEADER_SIZE = 14 + 128;

interface SerializedMeshNodeMeta {
  id: string;
  tag?: string;
  kind: 'group' | 'mesh';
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

function buildCanonicalCodes(lengths: Uint8Array): Uint16Array {
  const codes = new Uint16Array(256);
  const blCount = new Uint16Array(MAX_CODE_BITS + 1);
  for (let sym = 0; sym < 256; sym++) {
    const len = lengths[sym];
    if (len > 0) blCount[len]++;
  }
  const nextCode = new Uint32Array(MAX_CODE_BITS + 1);
  let code = 0;
  for (let bits = 1; bits <= MAX_CODE_BITS; bits++) {
    code = (code + blCount[bits - 1]) << 1;
    nextCode[bits] = code;
  }
  for (let sym = 0; sym < 256; sym++) {
    const len = lengths[sym];
    if (len > 0) {
      codes[sym] = nextCode[len];
      nextCode[len]++;
    }
  }
  return codes;
}

export function decodeHuffmanSmbf(encoded: Uint8Array): Uint8Array {
  if (encoded.length < 14) {
    throw new Error('Invalid SMBF buffer: header truncated');
  }
  for (let i = 0; i < 4; i++) {
    if (encoded[i] !== SMBF_MAGIC[i]) {
      throw new Error('Invalid SMBF magic header');
    }
  }
  const flags = encoded[5];
  const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  const rawLen = view.getUint32(6, true);
  const totalBits = view.getUint32(10, true);

  if (rawLen === 0) return new Uint8Array(0);
  if ((flags & FLAG_HUFFMAN) === 0) {
    return encoded.slice(14, 14 + rawLen);
  }

  const lengths = new Uint8Array(256);
  for (let i = 0; i < 128; i++) {
    const packed = encoded[14 + i];
    lengths[i * 2] = packed & 0x0f;
    lengths[i * 2 + 1] = (packed >> 4) & 0x0f;
  }

  const codes = buildCanonicalCodes(lengths);

  interface TrieNode {
    sym: number;
    c0: TrieNode | null;
    c1: TrieNode | null;
  }
  const root: TrieNode = { sym: -1, c0: null, c1: null };
  for (let sym = 0; sym < 256; sym++) {
    const len = lengths[sym];
    if (len === 0) continue;
    const code = codes[sym];
    let node = root;
    for (let b = len - 1; b >= 0; b--) {
      const bit = (code >> b) & 1;
      if (bit === 0) {
        if (!node.c0) node.c0 = { sym: -1, c0: null, c1: null };
        node = node.c0;
      } else {
        if (!node.c1) node.c1 = { sym: -1, c0: null, c1: null };
        node = node.c1;
      }
    }
    node.sym = sym;
  }

  const out = new Uint8Array(rawLen);
  let outIdx = 0;
  let node = root;
  let bitsRead = 0;

  for (let byteIdx = SMBF_HEADER_SIZE; byteIdx < encoded.length && outIdx < rawLen; byteIdx++) {
    const bVal = encoded[byteIdx];
    for (let bitIdx = 7; bitIdx >= 0 && bitsRead < totalBits && outIdx < rawLen; bitIdx--) {
      const bit = (bVal >> bitIdx) & 1;
      bitsRead++;
      node = bit === 0 ? node.c0! : node.c1!;
      if (!node) {
        throw new Error('Corrupt Huffman bitstream in .bobj model');
      }
      if (node.sym >= 0) {
        out[outIdx++] = node.sym;
        node = root;
      }
    }
  }

  if (outIdx !== rawLen) {
    throw new Error(`SMBF decode length mismatch: expected ${rawLen}, got ${outIdx}`);
  }
  return out;
}

export function decodeBobjBinaryModel(encoded: Uint8Array): CompiledBinaryModelData {
  const isRawBobj =
    encoded.length >= 4 &&
    encoded[0] === BOBJ_MAGIC[0] &&
    encoded[1] === BOBJ_MAGIC[1] &&
    encoded[2] === BOBJ_MAGIC[2] &&
    encoded[3] === BOBJ_MAGIC[3];
  const raw = isRawBobj ? encoded : decodeHuffmanSmbf(encoded);
  if (raw.length < 11) {
    throw new Error('Invalid BOBJ buffer');
  }
  for (let i = 0; i < 4; i++) {
    if (raw[i] !== BOBJ_MAGIC[i]) {
      throw new Error('Invalid BOBJ magic header');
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

  const geometries: Array<{
    positions: Float32Array;
    normals: Float32Array;
    uvs: Float32Array;
    indices: Uint32Array;
  }> = [];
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
    format: 'smbf-v1',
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
