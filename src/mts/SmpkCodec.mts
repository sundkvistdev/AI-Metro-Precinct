import HuffmanCodec from "./HuffmanCodec.mts";

const SMPK_MAGIC = [0x53, 0x4d, 0x50, 0x4b]; // "SMPK"
const SMPK_VERSION = 1;
const SMPK_HEADER_SIZE = 24;

const MAX_CODE_BITS = 15;
const WINDOW_SIZE = 65536;
const WINDOW_MASK = WINDOW_SIZE - 1;
const HASH_BITS = 15;
const HASH_SIZE = 1 << HASH_BITS;
const HASH_MASK = HASH_SIZE - 1;
const MIN_MATCH = 3;
const MAX_MATCH = 258;
const MAX_CHAIN = 40;

const BLOCK_METHOD_RAW = 0;
const BLOCK_METHOD_HUFFMAN = 1;
const BLOCK_METHOD_LZ77_HUFFMAN = 2;

export const SmpkPrefilter = {
	None: 0,
	JsonMinified: 1,
	WavDpcm: 2,
	BobjUnwrapped: 3,
	TextureRgba: 4,
	WavRice: 5,
} as const;

export type SmpkPrefilterKind = (typeof SmpkPrefilter)[keyof typeof SmpkPrefilter];

export const SmpkStreamKind = {
	Json: 0,
	Model: 1,
	Audio: 2,
	TextureRgba: 3,
	BinaryRaw: 4,
	AudioRice: 5,
} as const;

export interface SmpkInputFile {
	path: string;
	bytes: Uint8Array;
	kind?: "json" | "bobj" | "wav" | "texture" | "binary";
	rgba?: Uint8Array;
	width?: number;
	height?: number;
	mimeType?: string;
}

export interface SmpkTocEntry {
	p: string; // relative path
	k: "json" | "bobj" | "wav" | "texture" | "binary";
	f: SmpkPrefilterKind;
	s: number; // stream index
	o: number; // byte offset in decompressed stream
	l: number; // byte length in decompressed stream
	u: number; // original byte length (before prefilter/compress)
	c: number; // CRC32 of unpacked entry output
	w?: number;
	h?: number;
	m?: string;
}

export interface SmpkTocStream {
	id: number;
	method: number;
	rawSize: number;
	compSize: number;
	crc32: number;
}

export interface SmpkTocData {
	format: "smpk-v1";
	packName: string;
	formatVersion: string;
	totalRawBytes: number;
	streams: SmpkTocStream[];
	entries: SmpkTocEntry[];
}

export interface SmpkUnpackedEntry {
	path: string;
	kind: "json" | "bobj" | "wav" | "texture" | "binary";
	bytes: Uint8Array;
	rgba?: Uint8Array;
	width?: number;
	height?: number;
	mimeType?: string;
	origSize: number;
	crc32: number;
}

export interface SmpkUnpackedArchive {
	packName: string;
	formatVersion: string;
	totalRawBytes: number;
	compressedBytes: number;
	entries: Map<string, SmpkUnpackedEntry>;
	toc: SmpkTocData;
}

export interface SmpkPackResult {
	bytes: Uint8Array;
	totalRawBytes: number;
	compressedBytes: number;
	streamStats: Array<{
		id: number;
		name: string;
		rawBytes: number;
		compressedBytes: number;
		method: number;
	}>;
}

// Length codes 257..285 (29 symbols)
const LEN_BASE = new Uint16Array([
	3, 4, 5, 6, 7, 8, 9, 10,
	11, 13, 15, 17,
	19, 23, 27, 31,
	35, 43, 51, 59,
	67, 83, 99, 115,
	131, 163, 195, 227,
	258,
]);

const LEN_EXTRA = new Uint8Array([
	0, 0, 0, 0, 0, 0, 0, 0,
	1, 1, 1, 1,
	2, 2, 2, 2,
	3, 3, 3, 3,
	4, 4, 4, 4,
	5, 5, 5, 5,
	0,
]);

// Distance codes 0..31 covering 1..65536
const DIST_BASE = new Uint32Array([
	1, 2, 3, 4,
	5, 7, 9, 13,
	17, 25, 33, 49,
	65, 97, 129, 193,
	257, 385, 513, 769,
	1025, 1537, 2049, 3073,
	4097, 6145, 8193, 12289,
	16385, 24577, 32769, 49153,
]);

const DIST_EXTRA = new Uint8Array([
	0, 0, 0, 0,
	1, 1, 2, 2,
	3, 3, 4, 4,
	5, 5, 6, 6,
	7, 7, 8, 8,
	9, 9, 10, 10,
	11, 11, 12, 12,
	13, 13, 14, 14,
]);

const LEN_CODE_LUT = (() => {
	const lut = new Uint8Array(259);
	for (let len = 3; len <= 258; len++) {
		let codeIdx = 28;
		for (let i = 0; i < LEN_BASE.length - 1; i++) {
			if (len < LEN_BASE[i + 1]) {
				codeIdx = i;
				break;
			}
		}
		lut[len] = codeIdx;
	}
	return lut;
})();

function distToCode(dist: number): number {
	let lo = 0;
	let hi = DIST_BASE.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		if (DIST_BASE[mid] <= dist) {
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return Math.max(0, hi);
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

export function computeCrc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) {
		c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

class BitWriter {
	private buf: Uint8Array;
	private bytePos = 0;
	private bitBuf = 0;
	private bitCount = 0;

	constructor(initialCap = 4096) {
		this.buf = new Uint8Array(initialCap);
	}

	private ensure(extraBytes: number): void {
		const needed = this.bytePos + extraBytes;
		if (needed <= this.buf.length) return;
		let nextCap = this.buf.length * 2;
		while (nextCap < needed) nextCap *= 2;
		const next = new Uint8Array(nextCap);
		next.set(this.buf);
		this.buf = next;
	}

	public writeBits(val: number, nbits: number): void {
		if (nbits <= 0) return;
		const masked = val & ((1 << nbits) - 1);
		this.bitBuf = (this.bitBuf << nbits) | masked;
		this.bitCount += nbits;
		this.ensure(4);
		while (this.bitCount >= 8) {
			this.bitCount -= 8;
			this.buf[this.bytePos++] = (this.bitBuf >>> this.bitCount) & 0xff;
			this.bitBuf &= (1 << this.bitCount) - 1;
		}
	}

	public finish(): Uint8Array {
		this.ensure(2);
		if (this.bitCount > 0) {
			this.buf[this.bytePos++] = (this.bitBuf << (8 - this.bitCount)) & 0xff;
			this.bitBuf = 0;
			this.bitCount = 0;
		}
		return this.buf.slice(0, this.bytePos);
	}
}

class BitReader {
	private readonly data: Uint8Array;
	private bytePos: number;
	private readonly end: number;
	private bitBuf = 0;
	private bitCount = 0;

	constructor(data: Uint8Array, startOffset: number, endOffset: number) {
		this.data = data;
		this.bytePos = startOffset;
		this.end = endOffset;
	}

	private refill(minBits: number): void {
		while (this.bitCount < minBits && this.bytePos < this.end) {
			this.bitBuf = (this.bitBuf << 8) | this.data[this.bytePos++];
			this.bitCount += 8;
		}
	}

	public readBits(nbits: number): number {
		if (nbits <= 0) return 0;
		this.refill(nbits);
		if (this.bitCount < nbits) {
			throw new Error("Unexpected end of bitstream while reading extra bits");
		}
		this.bitCount -= nbits;
		const out = (this.bitBuf >>> this.bitCount) & ((1 << nbits) - 1);
		this.bitBuf &= (1 << this.bitCount) - 1;
		return out;
	}

	public readBit(): number {
		if (this.bitCount === 0) {
			if (this.bytePos >= this.end) {
				throw new Error("Unexpected end of bitstream in Huffman symbol");
			}
			this.bitBuf = this.data[this.bytePos++];
			this.bitCount = 8;
		}
		this.bitCount--;
		const bit = (this.bitBuf >>> this.bitCount) & 1;
		this.bitBuf &= (1 << this.bitCount) - 1;
		return bit;
	}
}

interface HuffTreeNode {
	freq: number;
	symbol: number;
	left: HuffTreeNode | null;
	right: HuffTreeNode | null;
}

function buildCodeLengths(freqs: Uint32Array): Uint8Array {
	const numSyms = freqs.length;
	const lengths = new Uint8Array(numSyms);
	const leaves: HuffTreeNode[] = [];

	for (let sym = 0; sym < numSyms; sym++) {
		if (freqs[sym] > 0) {
			leaves.push({
				freq: freqs[sym],
				symbol: sym,
				left: null,
				right: null,
			});
		}
	}

	if (leaves.length === 0) return lengths;
	if (leaves.length === 1) {
		lengths[leaves[0].symbol] = 1;
		return lengths;
	}

	const queue: HuffTreeNode[] = [...leaves];
	while (queue.length > 1) {
		queue.sort((a, b) => a.freq - b.freq);
		const left = queue.shift()!;
		const right = queue.shift()!;
		queue.push({
			freq: left.freq + right.freq,
			symbol: -1,
			left,
			right,
		});
	}

	const assignDepth = (node: HuffTreeNode, depth: number): void => {
		if (node.symbol >= 0) {
			lengths[node.symbol] = Math.min(MAX_CODE_BITS, Math.max(1, depth));
			return;
		}
		if (node.left) assignDepth(node.left, depth + 1);
		if (node.right) assignDepth(node.right, depth + 1);
	};
	assignDepth(queue[0], 0);

	const kraftLimit = 1 << MAX_CODE_BITS;
	let kraftSum = 0;
	for (let sym = 0; sym < numSyms; sym++) {
		if (lengths[sym] > 0) {
			kraftSum += 1 << (MAX_CODE_BITS - lengths[sym]);
		}
	}

	if (kraftSum > kraftLimit) {
		const active = leaves
			.map((l) => l.symbol)
			.sort((a, b) => lengths[a] - lengths[b] || freqs[b] - freqs[a]);
		while (kraftSum > kraftLimit) {
			let adjusted = false;
			for (let i = 0; i < active.length; i++) {
				const s = active[i];
				if (lengths[s] < MAX_CODE_BITS) {
					const oldW = 1 << (MAX_CODE_BITS - lengths[s]);
					lengths[s]++;
					const newW = 1 << (MAX_CODE_BITS - lengths[s]);
					kraftSum -= oldW - newW;
					adjusted = true;
					if (kraftSum <= kraftLimit) break;
				}
			}
			if (!adjusted) break;
		}
	}

	return lengths;
}

function buildCanonicalCodes(lengths: Uint8Array): Uint16Array {
	const numSyms = lengths.length;
	const codes = new Uint16Array(numSyms);
	const blCount = new Uint16Array(MAX_CODE_BITS + 1);

	for (let sym = 0; sym < numSyms; sym++) {
		const len = lengths[sym];
		if (len > 0) blCount[len]++;
	}

	const nextCode = new Uint32Array(MAX_CODE_BITS + 1);
	let code = 0;
	for (let bits = 1; bits <= MAX_CODE_BITS; bits++) {
		code = (code + blCount[bits - 1]) << 1;
		nextCode[bits] = code;
	}

	for (let sym = 0; sym < numSyms; sym++) {
		const len = lengths[sym];
		if (len > 0) {
			codes[sym] = nextCode[len];
			nextCode[len]++;
		}
	}

	return codes;
}

interface FlatHuffmanTable {
	left: Int16Array;
	right: Int16Array;
	sym: Int16Array;
}

function buildFlatHuffmanTable(lengths: Uint8Array): FlatHuffmanTable {
	const numSyms = lengths.length;
	const codes = buildCanonicalCodes(lengths);
	const maxNodes = Math.max(16, numSyms * (MAX_CODE_BITS + 2));
	const left = new Int16Array(maxNodes).fill(-1);
	const right = new Int16Array(maxNodes).fill(-1);
	const sym = new Int16Array(maxNodes).fill(-1);
	let nodeCount = 1;

	for (let s = 0; s < numSyms; s++) {
		const len = lengths[s];
		if (len === 0) continue;
		const code = codes[s];
		let cur = 0;
		for (let b = len - 1; b >= 0; b--) {
			const bit = (code >> b) & 1;
			if (bit === 0) {
				if (left[cur] < 0) left[cur] = nodeCount++;
				cur = left[cur];
			} else {
				if (right[cur] < 0) right[cur] = nodeCount++;
				cur = right[cur];
			}
		}
		sym[cur] = s;
	}

	return { left, right, sym };
}

function readFlatHuffmanSymbol(reader: BitReader, table: FlatHuffmanTable): number {
	let node = 0;
	while (table.sym[node] < 0) {
		const bit = reader.readBit();
		node = bit === 0 ? table.left[node] : table.right[node];
		if (node < 0) {
			throw new Error("Corrupt SMPK Huffman symbol");
		}
	}
	return table.sym[node];
}

function packNibbleLengths(lengths: Uint8Array): Uint8Array {
	const out = new Uint8Array(Math.ceil(lengths.length / 2));
	for (let i = 0; i < out.length; i++) {
		const lo = (lengths[i * 2] ?? 0) & 0x0f;
		const hi = (lengths[i * 2 + 1] ?? 0) & 0x0f;
		out[i] = lo | (hi << 4);
	}
	return out;
}

function unpackNibbleLengths(packed: Uint8Array, offset: number, count: number): Uint8Array {
	const lengths = new Uint8Array(count);
	const byteCount = Math.ceil(count / 2);
	for (let i = 0; i < byteCount; i++) {
		const b = packed[offset + i];
		if (i * 2 < count) lengths[i * 2] = b & 0x0f;
		if (i * 2 + 1 < count) lengths[i * 2 + 1] = (b >> 4) & 0x0f;
	}
	return lengths;
}

function encodePureHuffmanPayload(data: Uint8Array): Uint8Array {
	const freqs = new Uint32Array(256);
	for (let i = 0; i < data.length; i++) {
		freqs[data[i]]++;
	}
	const lengths = buildCodeLengths(freqs);
	const codes = buildCanonicalCodes(lengths);
	const writer = new BitWriter(Math.max(256, data.length));
	for (let i = 0; i < data.length; i++) {
		const s = data[i];
		writer.writeBits(codes[s], lengths[s]);
	}
	const bits = writer.finish();
	const packedLens = packNibbleLengths(lengths);
	const out = new Uint8Array(1 + 4 + packedLens.length + bits.length);
	const view = new DataView(out.buffer);
	out[0] = BLOCK_METHOD_HUFFMAN;
	view.setUint32(1, data.length, true);
	out.set(packedLens, 5);
	out.set(bits, 5 + packedLens.length);
	return out;
}

function encodeLz77HuffmanPayload(data: Uint8Array): Uint8Array {
	const n = data.length;
	const head = new Int32Array(HASH_SIZE).fill(-1);
	const prev = new Int32Array(n).fill(-1);

	const hashAt = (pos: number): number => {
		return ((data[pos] << 10) ^ (data[pos + 1] << 5) ^ data[pos + 2]) & HASH_MASK;
	};

	const findBestMatch = (pos: number, maxLen: number): { len: number; dist: number } => {
		if (pos + MIN_MATCH > n) return { len: 0, dist: 0 };
		const h = hashAt(pos);
		let matchPos = head[h];
		let bestLen = MIN_MATCH - 1;
		let bestDist = 0;
		let steps = 0;
		const minPos = Math.max(0, pos - WINDOW_SIZE);

		while (matchPos >= minPos && steps < MAX_CHAIN) {
			steps++;
			if (data[matchPos + bestLen] === data[pos + bestLen]) {
				let l = 0;
				while (l < maxLen && data[matchPos + l] === data[pos + l]) {
					l++;
				}
				if (l > bestLen) {
					bestLen = l;
					bestDist = pos - matchPos;
					if (bestLen >= maxLen) break;
				}
			}
			matchPos = prev[matchPos];
		}

		return bestLen >= MIN_MATCH ? { len: bestLen, dist: bestDist } : { len: 0, dist: 0 };
	};

	const insertHash = (pos: number): void => {
		if (pos + MIN_MATCH > n) return;
		const h = hashAt(pos);
		prev[pos] = head[h];
		head[h] = pos;
	};

	// Token buffer: high bit 0x80000000 = match (len in bits 0..8, dist in bits 9..25), else literal byte
	const tokens = new Uint32Array(n + 1);
	let tokenCount = 0;
	const litLenFreqs = new Uint32Array(286);
	const distFreqs = new Uint32Array(32);

	let pos = 0;
	while (pos < n) {
		const maxHere = Math.min(MAX_MATCH, n - pos);
		const cur = findBestMatch(pos, maxHere);

		if (cur.len >= MIN_MATCH) {
			// Lazy match check at pos + 1 for better compression
			const maxNext = Math.min(MAX_MATCH, n - (pos + 1));
			if (cur.len < MAX_MATCH && pos + 1 + MIN_MATCH <= n) {
				insertHash(pos);
				const next = findBestMatch(pos + 1, maxNext);
				if (next.len > cur.len + 1) {
					const lit = data[pos];
					tokens[tokenCount++] = lit;
					litLenFreqs[lit]++;
					pos++;
					continue;
				}
			}

			const lCodeIdx = LEN_CODE_LUT[cur.len];
			const dCodeIdx = distToCode(cur.dist);
			litLenFreqs[257 + lCodeIdx]++;
			distFreqs[dCodeIdx]++;
			tokens[tokenCount++] = 0x80000000 | (cur.len & 0x1ff) | ((cur.dist & 0x1ffff) << 9);

			// Insert skipped positions into hash table
			const endMatch = pos + cur.len;
			insertHash(pos);
			for (let p = pos + 1; p < endMatch; p++) {
				insertHash(p);
			}
			pos = endMatch;
		} else {
			insertHash(pos);
			const lit = data[pos];
			tokens[tokenCount++] = lit;
			litLenFreqs[lit]++;
			pos++;
		}
	}

	litLenFreqs[256]++; // EOS

	const litLenLengths = buildCodeLengths(litLenFreqs);
	const distLengths = buildCodeLengths(distFreqs);
	const litLenCodes = buildCanonicalCodes(litLenLengths);
	const distCodes = buildCanonicalCodes(distLengths);

	const writer = new BitWriter(Math.max(512, Math.floor(n * 0.75)));
	for (let i = 0; i < tokenCount; i++) {
		const tok = tokens[i];
		if ((tok & 0x80000000) === 0) {
			const lit = tok & 0xff;
			writer.writeBits(litLenCodes[lit], litLenLengths[lit]);
		} else {
			const len = tok & 0x1ff;
			const dist = (tok >>> 9) & 0x1ffff;
			const lIdx = LEN_CODE_LUT[len];
			const lSym = 257 + lIdx;
			writer.writeBits(litLenCodes[lSym], litLenLengths[lSym]);
			const lExtra = LEN_EXTRA[lIdx];
			if (lExtra > 0) {
				writer.writeBits(len - LEN_BASE[lIdx], lExtra);
			}

			const dIdx = distToCode(dist);
			writer.writeBits(distCodes[dIdx], distLengths[dIdx]);
			const dExtra = DIST_EXTRA[dIdx];
			if (dExtra > 0) {
				writer.writeBits(dist - DIST_BASE[dIdx], dExtra);
			}
		}
	}
	writer.writeBits(litLenCodes[256], litLenLengths[256]); // EOS
	const bitstream = writer.finish();

	const packedLitLen = packNibbleLengths(litLenLengths); // 143 bytes
	const packedDist = packNibbleLengths(distLengths); // 16 bytes
	const headerLen = 1 + 4 + packedLitLen.length + packedDist.length;
	const out = new Uint8Array(headerLen + bitstream.length);
	const view = new DataView(out.buffer);

	out[0] = BLOCK_METHOD_LZ77_HUFFMAN;
	view.setUint32(1, n, true);
	out.set(packedLitLen, 5);
	out.set(packedDist, 5 + packedLitLen.length);
	out.set(bitstream, headerLen);
	return out;
}

export function compressBlock(raw: Uint8Array): {
	bytes: Uint8Array;
	method: number;
} {
	if (raw.length === 0) {
		const empty = new Uint8Array(5);
		empty[0] = BLOCK_METHOD_RAW;
		return { bytes: empty, method: BLOCK_METHOD_RAW };
	}

	const rawFallback = new Uint8Array(5 + raw.length);
	const view = new DataView(rawFallback.buffer);
	rawFallback[0] = BLOCK_METHOD_RAW;
	view.setUint32(1, raw.length, true);
	rawFallback.set(raw, 5);

	let best: Uint8Array = rawFallback;
	let bestMethod = BLOCK_METHOD_RAW;

	if (raw.length >= 16) {
		const huff = encodePureHuffmanPayload(raw);
		if (huff.length < best.length) {
			best = huff;
			bestMethod = BLOCK_METHOD_HUFFMAN;
		}
	}

	if (raw.length >= 32) {
		const lz = encodeLz77HuffmanPayload(raw);
		if (lz.length < best.length) {
			best = lz;
			bestMethod = BLOCK_METHOD_LZ77_HUFFMAN;
		}
	}

	return { bytes: best, method: bestMethod };
}

export function decompressBlock(block: Uint8Array): Uint8Array {
	if (block.length < 5) {
		throw new Error("SMPK compressed block truncated");
	}
	const method = block[0];
	const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
	const rawLen = view.getUint32(1, true);

	if (rawLen === 0) return new Uint8Array(0);
	if (method === BLOCK_METHOD_RAW) {
		return block.slice(5, 5 + rawLen);
	}

	if (method === BLOCK_METHOD_HUFFMAN) {
		const lengths = unpackNibbleLengths(block, 5, 256);
		const table = buildFlatHuffmanTable(lengths);
		const reader = new BitReader(block, 5 + 128, block.length);
		const out = new Uint8Array(rawLen);
		for (let i = 0; i < rawLen; i++) {
			out[i] = readFlatHuffmanSymbol(reader, table);
		}
		return out;
	}

	if (method === BLOCK_METHOD_LZ77_HUFFMAN) {
		const litLenLengths = unpackNibbleLengths(block, 5, 286);
		const distLengths = unpackNibbleLengths(block, 5 + 143, 32);
		const litTable = buildFlatHuffmanTable(litLenLengths);
		const distTable = buildFlatHuffmanTable(distLengths);
		const reader = new BitReader(block, 5 + 143 + 16, block.length);

		const out = new Uint8Array(rawLen);
		let outPos = 0;
		while (true) {
			const sym = readFlatHuffmanSymbol(reader, litTable);
			if (sym === 256) break;
			if (sym < 256) {
				if (outPos >= rawLen) {
					throw new Error("SMPK LZ77 decode overflow on literal");
				}
				out[outPos++] = sym;
			} else {
				const lIdx = sym - 257;
				if (lIdx < 0 || lIdx >= LEN_BASE.length) {
					throw new Error(`Invalid SMPK length code: ${sym}`);
				}
				const extraL = LEN_EXTRA[lIdx];
				const len = LEN_BASE[lIdx] + (extraL > 0 ? reader.readBits(extraL) : 0);

				const dIdx = readFlatHuffmanSymbol(reader, distTable);
				if (dIdx < 0 || dIdx >= DIST_BASE.length) {
					throw new Error(`Invalid SMPK distance code: ${dIdx}`);
				}
				const extraD = DIST_EXTRA[dIdx];
				const dist = DIST_BASE[dIdx] + (extraD > 0 ? reader.readBits(extraD) : 0);

				if (dist <= 0 || dist > outPos || outPos + len > rawLen) {
					throw new Error(`Invalid SMPK backreference dist=${dist}, len=${len}, outPos=${outPos}`);
				}
				for (let k = 0; k < len; k++) {
					out[outPos] = out[outPos - dist];
					outPos++;
				}
			}
		}
		if (outPos !== rawLen) {
			throw new Error(`SMPK LZ77 length mismatch: expected ${rawLen}, got ${outPos}`);
		}
		return out;
	}

	throw new Error(`Unsupported SMPK compression method: ${method}`);
}

// ---------- Domain-Specific Lossless Pre-Filters ----------

interface ParsedPcm16Wav {
	numChannels: number;
	prefix: Uint8Array;
	dataOffset: number;
	dataSize: number;
	suffix: Uint8Array;
}

function tryParsePcm16Wav(bytes: Uint8Array): ParsedPcm16Wav | null {
	if (bytes.length < 44) return null;
	if (
		bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
		bytes[8] !== 0x57 || bytes[9] !== 0x41 || bytes[10] !== 0x56 || bytes[11] !== 0x45
	) {
		return null;
	}

	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let pos = 12;
	let numChannels = 0;
	let bitsPerSample = 0;
	let audioFormat = 0;

	while (pos + 8 <= bytes.length) {
		const chunkId = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
		const chunkSize = view.getUint32(pos + 4, true);
		const bodyStart = pos + 8;
		if (bodyStart + chunkSize > bytes.length) break;

		if (chunkId === "fmt " && chunkSize >= 16) {
			audioFormat = view.getUint16(bodyStart, true);
			numChannels = view.getUint16(bodyStart + 2, true);
			bitsPerSample = view.getUint16(bodyStart + 14, true);
		} else if (chunkId === "data") {
			if (
				audioFormat === 1 &&
				bitsPerSample === 16 &&
				numChannels >= 1 &&
				numChannels <= 8 &&
				chunkSize > 0 &&
				chunkSize % (numChannels * 2) === 0
			) {
				return {
					numChannels,
					prefix: bytes.subarray(0, bodyStart),
					dataOffset: bodyStart,
					dataSize: chunkSize,
					suffix: bytes.subarray(bodyStart + chunkSize),
				};
			}
			return null;
		}
		pos = bodyStart + chunkSize + (chunkSize & 1);
	}
	return null;
}

function encodeWavDpcmPayload(wavBytes: Uint8Array, parsed: ParsedPcm16Wav, order: 1 | 2 | 3): Uint8Array {
	const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
	const sampleCount = parsed.dataSize >> 1;
	const chCount = parsed.numChannels;
	const frameCount = Math.floor(sampleCount / chCount);

	const hiPlane = new Uint8Array(sampleCount);
	const loPlane = new Uint8Array(sampleCount);
	const prev1 = new Int32Array(chCount);
	const prev2 = new Int32Array(chCount);
	const prev3 = new Int32Array(chCount);

	let sIdx = 0;
	for (let f = 0; f < frameCount; f++) {
		for (let ch = 0; ch < chCount; ch++) {
			const sample = view.getInt16(parsed.dataOffset + sIdx * 2, true);
			let pred = prev1[ch];
			if (order === 2) {
				pred = ((2 * prev1[ch] - prev2[ch]) << 16) >> 16;
			} else if (order === 3) {
				pred = ((3 * prev1[ch] - 3 * prev2[ch] + prev3[ch]) << 16) >> 16;
			}
			const delta = ((sample - pred) << 16) >> 16;
			const zz = ((delta << 1) ^ (delta >> 15)) & 0xffff;
			hiPlane[sIdx] = (zz >>> 8) & 0xff;
			loPlane[sIdx] = zz & 0xff;
			prev3[ch] = prev2[ch];
			prev2[ch] = prev1[ch];
			prev1[ch] = sample;
			sIdx++;
		}
	}

	const headerSize = 15;
	const totalLen = headerSize + parsed.prefix.length + parsed.suffix.length + sampleCount * 2;
	const out = new Uint8Array(totalLen);
	const outView = new DataView(out.buffer);
	outView.setUint16(0, chCount, true);
	out[2] = order;
	outView.setUint32(3, parsed.prefix.length, true);
	outView.setUint32(7, sampleCount, true);
	outView.setUint32(11, parsed.suffix.length, true);

	let p = headerSize;
	out.set(parsed.prefix, p);
	p += parsed.prefix.length;
	out.set(parsed.suffix, p);
	p += parsed.suffix.length;
	out.set(hiPlane, p);
	p += sampleCount;
	out.set(loPlane, p);
	return out;
}

function decodeWavDpcmPayload(encoded: Uint8Array): Uint8Array {
	const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
	const chCount = view.getUint16(0, true);
	const order = encoded[2];
	const prefixLen = view.getUint32(3, true);
	const sampleCount = view.getUint32(7, true);
	const suffixLen = view.getUint32(11, true);

	let p = 15;
	const prefix = encoded.subarray(p, p + prefixLen);
	p += prefixLen;
	const suffix = encoded.subarray(p, p + suffixLen);
	p += suffixLen;
	const hiPlane = encoded.subarray(p, p + sampleCount);
	p += sampleCount;
	const loPlane = encoded.subarray(p, p + sampleCount);

	const out = new Uint8Array(prefixLen + sampleCount * 2 + suffixLen);
	out.set(prefix, 0);
	const outView = new DataView(out.buffer);
	const frameCount = Math.floor(sampleCount / Math.max(1, chCount));
	const prev1 = new Int32Array(chCount);
	const prev2 = new Int32Array(chCount);
	const prev3 = new Int32Array(chCount);

	let sIdx = 0;
	for (let f = 0; f < frameCount; f++) {
		for (let ch = 0; ch < chCount; ch++) {
			const zz = (hiPlane[sIdx] << 8) | loPlane[sIdx];
			const delta = ((zz >>> 1) ^ -(zz & 1)) << 16 >> 16;
			let pred = prev1[ch];
			if (order === 2) {
				pred = ((2 * prev1[ch] - prev2[ch]) << 16) >> 16;
			} else if (order === 3) {
				pred = ((3 * prev1[ch] - 3 * prev2[ch] + prev3[ch]) << 16) >> 16;
			}
			const sample = ((pred + delta) << 16) >> 16;
			outView.setInt16(prefixLen + sIdx * 2, sample, true);
			prev3[ch] = prev2[ch];
			prev2[ch] = prev1[ch];
			prev1[ch] = sample;
			sIdx++;
		}
	}

	out.set(suffix, prefixLen + sampleCount * 2);
	return out;
}

const RICE_BLOCK_SIZE = 512;
const RICE_ESCAPE_Q = 31;

function encodeWavRicePayload(wavBytes: Uint8Array, parsed: ParsedPcm16Wav): Uint8Array {
	const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
	const sampleCount = parsed.dataSize >> 1;
	const chCount = parsed.numChannels;
	const frameCount = Math.floor(sampleCount / chCount);

	// De-interleave per channel so multi-channel audio predicts smoothly
	const channels: Int16Array[] = [];
	for (let ch = 0; ch < chCount; ch++) {
		channels.push(new Int16Array(frameCount));
	}
	let sIdx = 0;
	for (let f = 0; f < frameCount; f++) {
		for (let ch = 0; ch < chCount; ch++) {
			channels[ch][f] = view.getInt16(parsed.dataOffset + sIdx * 2, true);
			sIdx++;
		}
	}

	const writer = new BitWriter(Math.max(512, parsed.dataSize));
	const candRes = [
		new Uint16Array(RICE_BLOCK_SIZE),
		new Uint16Array(RICE_BLOCK_SIZE),
		new Uint16Array(RICE_BLOCK_SIZE),
		new Uint16Array(RICE_BLOCK_SIZE),
	];

	for (let ch = 0; ch < chCount; ch++) {
		const samples = channels[ch];
		let prev1 = 0;
		let prev2 = 0;
		let prev3 = 0;

		for (let start = 0; start < frameCount; start += RICE_BLOCK_SIZE) {
			const count = Math.min(RICE_BLOCK_SIZE, frameCount - start);
			let p1 = prev1;
			let p2 = prev2;
			let p3 = prev3;

			for (let i = 0; i < count; i++) {
				const s = samples[start + i];
				const d0 = s;
				const d1 = ((s - p1) << 16) >> 16;
				const d2 = ((s - ((2 * p1 - p2) << 16 >> 16)) << 16) >> 16;
				const d3 = ((s - ((3 * p1 - 3 * p2 + p3) << 16 >> 16)) << 16) >> 16;

				candRes[0][i] = ((d0 << 1) ^ (d0 >> 15)) & 0xffff;
				candRes[1][i] = ((d1 << 1) ^ (d1 >> 15)) & 0xffff;
				candRes[2][i] = ((d2 << 1) ^ (d2 >> 15)) & 0xffff;
				candRes[3][i] = ((d3 << 1) ^ (d3 >> 15)) & 0xffff;

				p3 = p2;
				p2 = p1;
				p1 = s;
			}
			prev1 = p1;
			prev2 = p2;
			prev3 = p3;

			let bestOrder = 0;
			let bestK = 8;
			let bestBits = 0x7fffffff;

			for (let order = 0; order <= 3; order++) {
				const arr = candRes[order];
				let sum = 0;
				for (let i = 0; i < count; i++) sum += arr[i];
				const estK = Math.max(0, Math.min(15, Math.floor(Math.log2(Math.max(1, sum / count)))));
				const kMin = Math.max(0, estK - 1);
				const kMax = Math.min(15, estK + 2);
				for (let k = kMin; k <= kMax; k++) {
					let bits = 6; // 2b order + 4b k
					for (let i = 0; i < count; i++) {
						const q = arr[i] >>> k;
						bits += q >= RICE_ESCAPE_Q ? RICE_ESCAPE_Q + 16 : q + 1 + k;
					}
					if (bits < bestBits) {
						bestBits = bits;
						bestOrder = order;
						bestK = k;
					}
				}
			}

			writer.writeBits(bestOrder, 2);
			writer.writeBits(bestK, 4);
			const chosen = candRes[bestOrder];
			const kMask = (1 << bestK) - 1;
			for (let i = 0; i < count; i++) {
				const zz = chosen[i];
				const q = zz >>> bestK;
				if (q >= RICE_ESCAPE_Q) {
					// 31 one-bits escape + raw 16-bit zz
					writer.writeBits(0x7fff, 15);
					writer.writeBits(0xffff, 16);
					writer.writeBits(zz, 16);
				} else {
					for (let z = 0; z < q; z++) writer.writeBits(1, 1);
					writer.writeBits(0, 1);
					if (bestK > 0) writer.writeBits(zz & kMask, bestK);
				}
			}
		}
	}

	const riceBits = writer.finish();
	const headerSize = 14;
	const out = new Uint8Array(headerSize + parsed.prefix.length + parsed.suffix.length + riceBits.length);
	const outView = new DataView(out.buffer);
	outView.setUint16(0, chCount, true);
	outView.setUint32(2, parsed.prefix.length, true);
	outView.setUint32(6, frameCount, true);
	outView.setUint32(10, parsed.suffix.length, true);
	let p = headerSize;
	out.set(parsed.prefix, p);
	p += parsed.prefix.length;
	out.set(parsed.suffix, p);
	p += parsed.suffix.length;
	out.set(riceBits, p);
	return out;
}

function decodeWavRicePayload(encoded: Uint8Array): Uint8Array {
	const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
	const chCount = view.getUint16(0, true);
	const prefixLen = view.getUint32(2, true);
	const frameCount = view.getUint32(6, true);
	const suffixLen = view.getUint32(10, true);

	let p = 14;
	const prefix = encoded.subarray(p, p + prefixLen);
	p += prefixLen;
	const suffix = encoded.subarray(p, p + suffixLen);
	p += suffixLen;

	const reader = new BitReader(encoded, p, encoded.length);
	const channels: Int16Array[] = [];
	for (let ch = 0; ch < chCount; ch++) {
		const samples = new Int16Array(frameCount);
		let p1 = 0;
		let p2 = 0;
		let p3 = 0;

		for (let start = 0; start < frameCount; start += RICE_BLOCK_SIZE) {
			const count = Math.min(RICE_BLOCK_SIZE, frameCount - start);
			const order = reader.readBits(2);
			const k = reader.readBits(4);

			for (let i = 0; i < count; i++) {
				let q = 0;
				while (q < RICE_ESCAPE_Q && reader.readBit() === 1) {
					q++;
				}
				let zz: number;
				if (q >= RICE_ESCAPE_Q) {
					zz = reader.readBits(16);
				} else {
					const low = k > 0 ? reader.readBits(k) : 0;
					zz = (q << k) | low;
				}
				const delta = ((zz >>> 1) ^ -(zz & 1)) << 16 >> 16;
				let pred = 0;
				if (order === 1) pred = p1;
				else if (order === 2) pred = ((2 * p1 - p2) << 16) >> 16;
				else if (order === 3) pred = ((3 * p1 - 3 * p2 + p3) << 16) >> 16;

				const s = ((pred + delta) << 16) >> 16;
				samples[start + i] = s;
				p3 = p2;
				p2 = p1;
				p1 = s;
			}
		}
		channels.push(samples);
	}

	const sampleCount = frameCount * chCount;
	const out = new Uint8Array(prefixLen + sampleCount * 2 + suffixLen);
	out.set(prefix, 0);
	const outView = new DataView(out.buffer);
	let sIdx = 0;
	for (let f = 0; f < frameCount; f++) {
		for (let ch = 0; ch < chCount; ch++) {
			outView.setInt16(prefixLen + sIdx * 2, channels[ch][f], true);
			sIdx++;
		}
	}
	out.set(suffix, prefixLen + sampleCount * 2);
	return out;
}

function paethPredictor(a: number, b: number, c: number): number {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	if (pb <= pc) return b;
	return c;
}

function tryEncodeTexturePalette(rgba: Uint8Array, width: number, height: number): Uint8Array | null {
	const pxCount = width * height;
	const palette: number[] = [];
	const map = new Map<number, number>();
	const indices = new Uint8Array(pxCount);

	for (let i = 0; i < pxCount; i++) {
		const px = i * 4;
		const key = ((rgba[px] << 24) | (rgba[px + 1] << 16) | (rgba[px + 2] << 8) | rgba[px + 3]) >>> 0;
		let idx = map.get(key);
		if (idx === undefined) {
			if (palette.length >= 256) return null;
			idx = palette.length;
			palette.push(key);
			map.set(key, idx);
		}
		indices[i] = idx;
	}

	const palCount = palette.length;
	const use4Bit = palCount <= 16;
	const dataLen = use4Bit ? Math.ceil(pxCount / 2) : pxCount;
	const headerLen = 12 + palCount * 4;
	const out = new Uint8Array(headerLen + dataLen);
	const view = new DataView(out.buffer);

	out[0] = 0; // Mode 0 = Palette
	out[1] = use4Bit ? 4 : 8;
	view.setUint16(2, palCount, true);
	view.setUint32(4, width, true);
	view.setUint32(8, height, true);

	let p = 12;
	for (let i = 0; i < palCount; i++) {
		const k = palette[i];
		out[p++] = (k >>> 24) & 0xff;
		out[p++] = (k >>> 16) & 0xff;
		out[p++] = (k >>> 8) & 0xff;
		out[p++] = k & 0xff;
	}

	if (use4Bit) {
		for (let i = 0; i < pxCount; i += 2) {
			const hi = indices[i] & 0x0f;
			const lo = i + 1 < pxCount ? indices[i + 1] & 0x0f : 0;
			out[p++] = (hi << 4) | lo;
		}
	} else {
		out.set(indices, p);
	}
	return out;
}

function encodeTextureSubGreenPlanes(rgba: Uint8Array, width: number, height: number, usePaeth: boolean): Uint8Array {
	const pxCount = width * height;
	const out = new Uint8Array(9 + pxCount * 4);
	const view = new DataView(out.buffer);
	out[0] = usePaeth ? 2 : 1; // Mode 1 = SubGreen None, Mode 2 = SubGreen Paeth
	view.setUint32(1, width, true);
	view.setUint32(5, height, true);

	const p0 = 9;
	const p1 = p0 + pxCount;
	const p2 = p1 + pxCount;
	const p3 = p2 + pxCount;

	if (!usePaeth) {
		for (let i = 0; i < pxCount; i++) {
			const idx = i * 4;
			const g = rgba[idx + 1];
			out[p0 + i] = g;
			out[p1 + i] = (rgba[idx] - g) & 0xff;
			out[p2 + i] = (rgba[idx + 2] - g) & 0xff;
			out[p3 + i] = rgba[idx + 3];
		}
		return out;
	}

	for (let y = 0; y < height; y++) {
		const rowStart = y * width;
		for (let x = 0; x < width; x++) {
			const idx = (rowStart + x) * 4;
			const g = rgba[idx + 1];
			const c0 = g;
			const c1 = (rgba[idx] - g) & 0xff;
			const c2 = (rgba[idx + 2] - g) & 0xff;
			const c3 = rgba[idx + 3];

			const leftIdx = x > 0 ? idx - 4 : -1;
			const upIdx = y > 0 ? idx - width * 4 : -1;
			const ulIdx = x > 0 && y > 0 ? idx - width * 4 - 4 : -1;

			const lg = leftIdx >= 0 ? rgba[leftIdx + 1] : 0;
			const ug = upIdx >= 0 ? rgba[upIdx + 1] : 0;
			const ulg = ulIdx >= 0 ? rgba[ulIdx + 1] : 0;

			const lr = leftIdx >= 0 ? (rgba[leftIdx] - lg) & 0xff : 0;
			const ur = upIdx >= 0 ? (rgba[upIdx] - ug) & 0xff : 0;
			const ulr = ulIdx >= 0 ? (rgba[ulIdx] - ulg) & 0xff : 0;

			const lb = leftIdx >= 0 ? (rgba[leftIdx + 2] - lg) & 0xff : 0;
			const ub = upIdx >= 0 ? (rgba[upIdx + 2] - ug) & 0xff : 0;
			const ulb = ulIdx >= 0 ? (rgba[ulIdx + 2] - ulg) & 0xff : 0;

			const la = leftIdx >= 0 ? rgba[leftIdx + 3] : 0;
			const ua = upIdx >= 0 ? rgba[upIdx + 3] : 0;
			const ula = ulIdx >= 0 ? rgba[ulIdx + 3] : 0;

			const flatIdx = rowStart + x;
			out[p0 + flatIdx] = (c0 - paethPredictor(lg, ug, ulg)) & 0xff;
			out[p1 + flatIdx] = (c1 - paethPredictor(lr, ur, ulr)) & 0xff;
			out[p2 + flatIdx] = (c2 - paethPredictor(lb, ub, ulb)) & 0xff;
			out[p3 + flatIdx] = (c3 - paethPredictor(la, ua, ula)) & 0xff;
		}
	}
	return out;
}

function encodeTextureRgbaBest(
	rgba: Uint8Array,
	width: number,
	height: number,
): { payload: Uint8Array; compressedSize: number } {
	const candidates: Uint8Array[] = [];
	const pal = tryEncodeTexturePalette(rgba, width, height);
	if (pal) candidates.push(pal);
	candidates.push(encodeTextureSubGreenPlanes(rgba, width, height, false));
	candidates.push(encodeTextureSubGreenPlanes(rgba, width, height, true));

	let bestPayload = candidates[0];
	let bestCompSize = compressBlock(bestPayload).bytes.length;
	for (let i = 1; i < candidates.length; i++) {
		const size = compressBlock(candidates[i]).bytes.length;
		if (size < bestCompSize) {
			bestCompSize = size;
			bestPayload = candidates[i];
		}
	}
	return { payload: bestPayload, compressedSize: bestCompSize };
}

function decodeTextureRgbaPayload(encoded: Uint8Array): {
	width: number;
	height: number;
	rgba: Uint8Array;
} {
	const mode = encoded[0];
	const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);

	if (mode === 0) {
		const bpp = encoded[1];
		const palCount = view.getUint16(2, true);
		const width = view.getUint32(4, true);
		const height = view.getUint32(8, true);
		const pxCount = width * height;
		const palOffset = 12;
		const idxOffset = palOffset + palCount * 4;
		const rgba = new Uint8Array(pxCount * 4);

		if (bpp === 4) {
			for (let i = 0; i < pxCount; i++) {
				const packed = encoded[idxOffset + (i >> 1)];
				const palIdx = (i & 1) === 0 ? (packed >>> 4) & 0x0f : packed & 0x0f;
				const po = palOffset + palIdx * 4;
				const dst = i * 4;
				rgba[dst] = encoded[po];
				rgba[dst + 1] = encoded[po + 1];
				rgba[dst + 2] = encoded[po + 2];
				rgba[dst + 3] = encoded[po + 3];
			}
		} else {
			for (let i = 0; i < pxCount; i++) {
				const palIdx = encoded[idxOffset + i];
				const po = palOffset + palIdx * 4;
				const dst = i * 4;
				rgba[dst] = encoded[po];
				rgba[dst + 1] = encoded[po + 1];
				rgba[dst + 2] = encoded[po + 2];
				rgba[dst + 3] = encoded[po + 3];
			}
		}
		return { width, height, rgba };
	}

	const width = view.getUint32(1, true);
	const height = view.getUint32(5, true);
	const pxCount = width * height;
	const p0 = 9;
	const p1 = p0 + pxCount;
	const p2 = p1 + pxCount;
	const p3 = p2 + pxCount;
	const rgba = new Uint8Array(pxCount * 4);

	if (mode === 1) {
		for (let i = 0; i < pxCount; i++) {
			const g = encoded[p0 + i];
			const px = i * 4;
			rgba[px] = (encoded[p1 + i] + g) & 0xff;
			rgba[px + 1] = g;
			rgba[px + 2] = (encoded[p2 + i] + g) & 0xff;
			rgba[px + 3] = encoded[p3 + i];
		}
		return { width, height, rgba };
	}

	const dec0 = new Uint8Array(pxCount);
	const dec1 = new Uint8Array(pxCount);
	const dec2 = new Uint8Array(pxCount);
	const dec3 = new Uint8Array(pxCount);

	for (let y = 0; y < height; y++) {
		const row = y * width;
		for (let x = 0; x < width; x++) {
			const i = row + x;
			const lIdx = x > 0 ? i - 1 : -1;
			const uIdx = y > 0 ? i - width : -1;
			const ulIdx = x > 0 && y > 0 ? i - width - 1 : -1;

			const v0 = (encoded[p0 + i] + paethPredictor(lIdx >= 0 ? dec0[lIdx] : 0, uIdx >= 0 ? dec0[uIdx] : 0, ulIdx >= 0 ? dec0[ulIdx] : 0)) & 0xff;
			const v1 = (encoded[p1 + i] + paethPredictor(lIdx >= 0 ? dec1[lIdx] : 0, uIdx >= 0 ? dec1[uIdx] : 0, ulIdx >= 0 ? dec1[ulIdx] : 0)) & 0xff;
			const v2 = (encoded[p2 + i] + paethPredictor(lIdx >= 0 ? dec2[lIdx] : 0, uIdx >= 0 ? dec2[uIdx] : 0, ulIdx >= 0 ? dec2[ulIdx] : 0)) & 0xff;
			const v3 = (encoded[p3 + i] + paethPredictor(lIdx >= 0 ? dec3[lIdx] : 0, uIdx >= 0 ? dec3[uIdx] : 0, ulIdx >= 0 ? dec3[ulIdx] : 0)) & 0xff;

			dec0[i] = v0;
			dec1[i] = v1;
			dec2[i] = v2;
			dec3[i] = v3;

			const px = i * 4;
			rgba[px] = (v1 + v0) & 0xff;
			rgba[px + 1] = v0;
			rgba[px + 2] = (v2 + v0) & 0xff;
			rgba[px + 3] = v3;
		}
	}

	return { width, height, rgba };
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
	let total = 0;
	for (const c of chunks) total += c.length;
	const out = new Uint8Array(total);
	let pos = 0;
	for (const c of chunks) {
		out.set(c, pos);
		pos += c.length;
	}
	return out;
}

function inferInputKind(file: SmpkInputFile): "json" | "bobj" | "wav" | "texture" | "binary" {
	if (file.kind) return file.kind;
	const lower = file.path.toLowerCase();
	if (lower.endsWith(".json")) return "json";
	if (lower.endsWith(".bobj")) return "bobj";
	if (lower.endsWith(".wav")) return "wav";
	if (lower.endsWith(".png") || lower.endsWith(".webp") || lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
		return "texture";
	}
	return "binary";
}

function startsWithMagic(bytes: Uint8Array, magic: readonly number[]): boolean {
	if (bytes.length < magic.length) return false;
	for (let i = 0; i < magic.length; i++) {
		if (bytes[i] !== magic[i]) return false;
	}
	return true;
}

const SMBF_MAGIC = [0x53, 0x4d, 0x42, 0x46]; // "SMBF"
const BOBJ_MAGIC = [0x42, 0x4f, 0x42, 0x4a]; // "BOBJ"

export class SmpkCodec {
	public static isSmpkBuffer(bytes: Uint8Array): boolean {
		return startsWithMagic(bytes, SMPK_MAGIC);
	}

	public static pack(
		files: SmpkInputFile[],
		options: { packName: string; formatVersion: string },
	): SmpkPackResult {
		const encoder = new TextEncoder();
		const decoder = new TextDecoder();

		interface PreparedItem {
			path: string;
			kind: "json" | "bobj" | "wav" | "texture" | "binary";
			prefilter: SmpkPrefilterKind;
			streamIdx: number;
			payload: Uint8Array;
			origSize: number;
			crc32: number;
			width?: number;
			height?: number;
			mimeType?: string;
		}

		const jsonChunks: Uint8Array[] = [];
		const bobjChunks: Uint8Array[] = [];
		const wavChunks: Uint8Array[] = [];
		const texRgbaChunks: Uint8Array[] = [];
		const rawBinChunks: Uint8Array[] = [];
		const wavRiceChunks: Uint8Array[] = [];

		const streamOffsets = [0, 0, 0, 0, 0, 0];
		const prepared: PreparedItem[] = [];
		let totalRawBytes = 0;

		const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));

		for (const file of sorted) {
			const kind = inferInputKind(file);
			const origSize = file.bytes.length;
			totalRawBytes += origSize;

			if (kind === "json") {
				let minBytes = file.bytes;
				try {
					const parsed = JSON.parse(decoder.decode(file.bytes)) as unknown;
					minBytes = encoder.encode(JSON.stringify(parsed));
				} catch {
					minBytes = file.bytes;
				}
				streamOffsets[SmpkStreamKind.Json] += minBytes.length;
				jsonChunks.push(minBytes);
				prepared.push({
					path: file.path,
					kind,
					prefilter: minBytes.length !== origSize ? SmpkPrefilter.JsonMinified : SmpkPrefilter.None,
					streamIdx: SmpkStreamKind.Json,
					payload: minBytes,
					origSize,
					crc32: computeCrc32(minBytes),
					mimeType: file.mimeType,
				});
				continue;
			}

			if (kind === "bobj") {
				let payload = file.bytes;
				let prefilter: SmpkPrefilterKind = SmpkPrefilter.None;
				if (startsWithMagic(file.bytes, SMBF_MAGIC)) {
					payload = HuffmanCodec.decode(file.bytes);
					prefilter = SmpkPrefilter.BobjUnwrapped;
				} else if (startsWithMagic(file.bytes, BOBJ_MAGIC)) {
					payload = file.bytes;
					prefilter = SmpkPrefilter.BobjUnwrapped;
				}
				streamOffsets[SmpkStreamKind.Model] += payload.length;
				bobjChunks.push(payload);
				prepared.push({
					path: file.path,
					kind,
					prefilter,
					streamIdx: SmpkStreamKind.Model,
					payload,
					origSize,
					crc32: computeCrc32(payload),
					mimeType: file.mimeType,
				});
				continue;
			}

			if (kind === "wav") {
				const parsedWav = tryParsePcm16Wav(file.bytes);
				if (parsedWav) {
					const p1 = encodeWavDpcmPayload(file.bytes, parsedWav, 1);
					const p2 = encodeWavDpcmPayload(file.bytes, parsedWav, 2);
					const p3 = encodeWavDpcmPayload(file.bytes, parsedWav, 3);
					const c1 = compressBlock(p1);
					const c2 = compressBlock(p2);
					const c3 = compressBlock(p3);
					let bestDpcm = p1;
					let bestDpcmSize = c1.bytes.length;
					if (c2.bytes.length < bestDpcmSize) {
						bestDpcmSize = c2.bytes.length;
						bestDpcm = p2;
					}
					if (c3.bytes.length < bestDpcmSize) {
						bestDpcmSize = c3.bytes.length;
						bestDpcm = p3;
					}

					const rice = encodeWavRicePayload(file.bytes, parsedWav);
					if (rice.length < bestDpcmSize) {
						streamOffsets[SmpkStreamKind.AudioRice] += rice.length;
						wavRiceChunks.push(rice);
						prepared.push({
							path: file.path,
							kind,
							prefilter: SmpkPrefilter.WavRice,
							streamIdx: SmpkStreamKind.AudioRice,
							payload: rice,
							origSize,
							crc32: computeCrc32(file.bytes),
							mimeType: file.mimeType,
						});
					} else {
						streamOffsets[SmpkStreamKind.Audio] += bestDpcm.length;
						wavChunks.push(bestDpcm);
						prepared.push({
							path: file.path,
							kind,
							prefilter: SmpkPrefilter.WavDpcm,
							streamIdx: SmpkStreamKind.Audio,
							payload: bestDpcm,
							origSize,
							crc32: computeCrc32(file.bytes),
							mimeType: file.mimeType,
						});
					}
					continue;
				}
			}

			if (kind === "texture" && file.rgba && file.width && file.height) {
				const { payload: texPayload, compressedSize } = encodeTextureRgbaBest(
					file.rgba,
					file.width,
					file.height,
				);
				if (compressedSize + 24 < file.bytes.length) {
					streamOffsets[SmpkStreamKind.TextureRgba] += texPayload.length;
					texRgbaChunks.push(texPayload);
					prepared.push({
						path: file.path,
						kind,
						prefilter: SmpkPrefilter.TextureRgba,
						streamIdx: SmpkStreamKind.TextureRgba,
						payload: texPayload,
						origSize,
						crc32: computeCrc32(file.rgba),
						width: file.width,
						height: file.height,
						mimeType: file.mimeType,
					});
					continue;
				}
			}

			// Fallback: raw binary (e.g., already-optimal WebP/PNG or binary media)
			streamOffsets[SmpkStreamKind.BinaryRaw] += file.bytes.length;
			rawBinChunks.push(file.bytes);
			prepared.push({
				path: file.path,
				kind,
				prefilter: SmpkPrefilter.None,
				streamIdx: SmpkStreamKind.BinaryRaw,
				payload: file.bytes,
				origSize,
				crc32: computeCrc32(file.bytes),
				width: file.width,
				height: file.height,
				mimeType: file.mimeType,
			});
		}

		const streamRawList: Array<{ id: number; name: string; raw: Uint8Array }> = [
			{ id: SmpkStreamKind.Json, name: "solid-json", raw: concatUint8Arrays(jsonChunks) },
			{ id: SmpkStreamKind.Model, name: "solid-bobj", raw: concatUint8Arrays(bobjChunks) },
			{ id: SmpkStreamKind.Audio, name: "solid-audio-dpcm", raw: concatUint8Arrays(wavChunks) },
			{ id: SmpkStreamKind.TextureRgba, name: "solid-tex-rgba", raw: concatUint8Arrays(texRgbaChunks) },
			{ id: SmpkStreamKind.BinaryRaw, name: "solid-raw-bin", raw: concatUint8Arrays(rawBinChunks) },
			{ id: SmpkStreamKind.AudioRice, name: "solid-audio-rice", raw: concatUint8Arrays(wavRiceChunks) },
		];

		const runningOffset = [0, 0, 0, 0, 0, 0];
		const entries: SmpkTocEntry[] = prepared.map((item) => {
			const offset = runningOffset[item.streamIdx];
			runningOffset[item.streamIdx] += item.payload.length;
			return {
				p: item.path,
				k: item.kind,
				f: item.prefilter,
				s: item.streamIdx,
				o: offset,
				l: item.payload.length,
				u: item.origSize,
				c: item.crc32,
				...(item.width !== undefined ? { w: item.width } : {}),
				...(item.height !== undefined ? { h: item.height } : {}),
				...(item.mimeType !== undefined ? { m: item.mimeType } : {}),
			};
		});

		const compressedStreams: Uint8Array[] = [];
		const tocStreams: SmpkTocStream[] = [];
		const streamStats: SmpkPackResult["streamStats"] = [];

		for (const s of streamRawList) {
			const comp = compressBlock(s.raw);
			compressedStreams.push(comp.bytes);
			tocStreams.push({
				id: s.id,
				method: comp.method,
				rawSize: s.raw.length,
				compSize: comp.bytes.length,
				crc32: computeCrc32(s.raw),
			});
			streamStats.push({
				id: s.id,
				name: s.name,
				rawBytes: s.raw.length,
				compressedBytes: comp.bytes.length,
				method: comp.method,
			});
		}

		const toc: SmpkTocData = {
			format: "smpk-v1",
			packName: options.packName,
			formatVersion: options.formatVersion,
			totalRawBytes,
			streams: tocStreams,
			entries,
		};

		const tocRawBytes = encoder.encode(JSON.stringify(toc));
		const tocCompressed = compressBlock(tocRawBytes).bytes;
		const tocCrc = computeCrc32(tocRawBytes);

		const totalStreamsBytes = compressedStreams.reduce((acc, s) => acc + s.length, 0);
		const out = new Uint8Array(SMPK_HEADER_SIZE + tocCompressed.length + totalStreamsBytes);
		const view = new DataView(out.buffer);

		out.set(SMPK_MAGIC, 0);
		view.setUint16(4, SMPK_VERSION, true);
		view.setUint16(6, 0, true);
		view.setUint32(8, totalRawBytes, true);
		view.setUint32(12, tocCompressed.length, true);
		view.setUint32(16, tocCrc, true);
		view.setUint32(20, compressedStreams.length, true);

		let pos = SMPK_HEADER_SIZE;
		out.set(tocCompressed, pos);
		pos += tocCompressed.length;

		for (const compBytes of compressedStreams) {
			out.set(compBytes, pos);
			pos += compBytes.length;
		}

		return {
			bytes: out,
			totalRawBytes,
			compressedBytes: out.length,
			streamStats,
		};
	}

	public static unpack(smpkBytes: Uint8Array): SmpkUnpackedArchive {
		if (smpkBytes.length < SMPK_HEADER_SIZE || !SmpkCodec.isSmpkBuffer(smpkBytes)) {
			throw new Error("Invalid SMPK package header");
		}
		const view = new DataView(smpkBytes.buffer, smpkBytes.byteOffset, smpkBytes.byteLength);
		const version = view.getUint16(4, true);
		if (version !== SMPK_VERSION) {
			throw new Error(`Unsupported SMPK package version: ${version}`);
		}
		const totalRawBytes = view.getUint32(8, true);
		const tocCompLen = view.getUint32(12, true);
		const tocCrcExpected = view.getUint32(16, true);
		const streamCount = view.getUint32(20, true);

		let pos = SMPK_HEADER_SIZE;
		if (pos + tocCompLen > smpkBytes.length) {
			throw new Error("Truncated SMPK TOC block");
		}
		const tocRaw = decompressBlock(smpkBytes.subarray(pos, pos + tocCompLen));
		pos += tocCompLen;
		const tocCrcActual = computeCrc32(tocRaw);
		if (tocCrcActual !== tocCrcExpected) {
			throw new Error("SMPK TOC CRC32 verification failed");
		}

		const toc = JSON.parse(new TextDecoder().decode(tocRaw)) as SmpkTocData;
		if (!toc || toc.format !== "smpk-v1" || toc.streams.length !== streamCount) {
			throw new Error("Invalid SMPK table of contents");
		}

		const rawStreams: Uint8Array[] = [];
		for (let i = 0; i < streamCount; i++) {
			const sMeta = toc.streams[i];
			if (pos + sMeta.compSize > smpkBytes.length) {
				throw new Error(`Truncated SMPK stream #${i}`);
			}
			const decompressed = decompressBlock(smpkBytes.subarray(pos, pos + sMeta.compSize));
			pos += sMeta.compSize;
			if (decompressed.length !== sMeta.rawSize) {
				throw new Error(`SMPK stream #${i} size mismatch`);
			}
			if (computeCrc32(decompressed) !== sMeta.crc32) {
				throw new Error(`SMPK stream #${i} CRC32 verification failed`);
			}
			rawStreams.push(decompressed);
		}

		const entries = new Map<string, SmpkUnpackedEntry>();
		for (const item of toc.entries) {
			const stream = rawStreams[item.s];
			if (!stream || item.o + item.l > stream.length) {
				throw new Error(`Invalid SMPK slice for ${item.p}`);
			}
			const slice = stream.subarray(item.o, item.o + item.l);

			if (item.f === SmpkPrefilter.WavDpcm || item.f === SmpkPrefilter.WavRice) {
				const wavBytes =
					item.f === SmpkPrefilter.WavRice
						? decodeWavRicePayload(slice)
						: decodeWavDpcmPayload(slice);
				if (computeCrc32(wavBytes) !== item.c) {
					throw new Error(`CRC32 mismatch restoring WAV ${item.p}`);
				}
				entries.set(item.p, {
					path: item.p,
					kind: item.k,
					bytes: wavBytes,
					mimeType: item.m,
					origSize: item.u,
					crc32: item.c,
				});
			} else if (item.f === SmpkPrefilter.TextureRgba) {
				const decodedTex = decodeTextureRgbaPayload(slice);
				if (computeCrc32(decodedTex.rgba) !== item.c) {
					throw new Error(`CRC32 mismatch restoring RGBA texture ${item.p}`);
				}
				entries.set(item.p, {
					path: item.p,
					kind: item.k,
					bytes: new Uint8Array(0),
					rgba: decodedTex.rgba,
					width: item.w ?? decodedTex.width,
					height: item.h ?? decodedTex.height,
					mimeType: item.m,
					origSize: item.u,
					crc32: item.c,
				});
			} else {
				const copy = new Uint8Array(slice.length);
				copy.set(slice);
				if (computeCrc32(copy) !== item.c) {
					throw new Error(`CRC32 mismatch restoring ${item.p}`);
				}
				entries.set(item.p, {
					path: item.p,
					kind: item.k,
					bytes: copy,
					width: item.w,
					height: item.h,
					mimeType: item.m,
					origSize: item.u,
					crc32: item.c,
				});
			}
		}

		return {
			packName: toc.packName,
			formatVersion: toc.formatVersion,
			totalRawBytes,
			compressedBytes: smpkBytes.length,
			entries,
			toc,
		};
	}
}

export default SmpkCodec;
