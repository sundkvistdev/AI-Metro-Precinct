const MAGIC = [0x53, 0x4d, 0x42, 0x46]; // "SMBF"
const VERSION = 1;
const FLAG_HUFFMAN = 1;
const MAX_CODE_BITS = 15;
const HEADER_SIZE = 14 + 128; // 4 magic + 1 ver + 1 flags + 4 rawLen + 4 bitLen + 128 nibble lengths

interface HuffmanNode {
	freq: number;
	symbol: number;
	left: HuffmanNode | null;
	right: HuffmanNode | null;
}

export class HuffmanCodec {
	public static buildCodeLengths(data: Uint8Array): Uint8Array {
		const lengths = new Uint8Array(256);
		if (data.length === 0) return lengths;

		const freqs = new Uint32Array(256);
		for (let i = 0; i < data.length; i++) {
			freqs[data[i]]++;
		}

		const leaves: HuffmanNode[] = [];
		for (let sym = 0; sym < 256; sym++) {
			if (freqs[sym] > 0) {
				leaves.push({
					freq: freqs[sym],
					symbol: sym,
					left: null,
					right: null,
				});
			}
		}

		if (leaves.length === 1) {
			lengths[leaves[0].symbol] = 1;
			return lengths;
		}

		const queue: HuffmanNode[] = [...leaves];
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

		const assignDepth = (node: HuffmanNode, depth: number): void => {
			if (node.symbol >= 0) {
				lengths[node.symbol] = Math.min(MAX_CODE_BITS, Math.max(1, depth));
				return;
			}
			if (node.left) assignDepth(node.left, depth + 1);
			if (node.right) assignDepth(node.right, depth + 1);
		};
		assignDepth(queue[0], 0);

		// Enforce Kraft inequality when any symbol had to be clamped to MAX_CODE_BITS
		const kraftLimit = 1 << MAX_CODE_BITS;
		let kraftSum = 0;
		for (let sym = 0; sym < 256; sym++) {
			if (lengths[sym] > 0) {
				kraftSum += 1 << (MAX_CODE_BITS - lengths[sym]);
			}
		}

		if (kraftSum > kraftLimit) {
			// Sort active symbols longest first, increment shorter ones or lengthen short codes to make room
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

	public static buildCanonicalCodes(lengths: Uint8Array): {
		codes: Uint16Array;
		maxLen: number;
	} {
		const codes = new Uint16Array(256);
		const blCount = new Uint16Array(MAX_CODE_BITS + 1);
		let maxLen = 0;

		for (let sym = 0; sym < 256; sym++) {
			const len = lengths[sym];
			if (len > 0) {
				blCount[len]++;
				if (len > maxLen) maxLen = len;
			}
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

		return { codes, maxLen };
	}

	public static encode(data: Uint8Array): Uint8Array {
		const rawLen = data.length;
		if (rawLen === 0) {
			const out = new Uint8Array(HEADER_SIZE);
			out.set(MAGIC, 0);
			out[4] = VERSION;
			out[5] = 0;
			return out;
		}

		const lengths = HuffmanCodec.buildCodeLengths(data);
		const { codes } = HuffmanCodec.buildCanonicalCodes(lengths);

		let totalBits = 0;
		for (let i = 0; i < rawLen; i++) {
			totalBits += lengths[data[i]];
		}

		const packedBytes = Math.ceil(totalBits / 8);
		if (HEADER_SIZE + packedBytes >= rawLen + 14) {
			// Store uncompressed fallback if data is too tiny or incompressible
			const out = new Uint8Array(14 + rawLen);
			const view = new DataView(out.buffer);
			out.set(MAGIC, 0);
			out[4] = VERSION;
			out[5] = 0;
			view.setUint32(6, rawLen, true);
			view.setUint32(10, rawLen * 8, true);
			out.set(data, 14);
			return out;
		}

		const out = new Uint8Array(HEADER_SIZE + packedBytes);
		const view = new DataView(out.buffer);
		out.set(MAGIC, 0);
		out[4] = VERSION;
		out[5] = FLAG_HUFFMAN;
		view.setUint32(6, rawLen, true);
		view.setUint32(10, totalBits, true);

		for (let i = 0; i < 128; i++) {
			const lo = lengths[i * 2] & 0x0f;
			const hi = lengths[i * 2 + 1] & 0x0f;
			out[14 + i] = lo | (hi << 4);
		}

		let bytePos = HEADER_SIZE;
		let bitBuf = 0;
		let bitCount = 0;

		for (let i = 0; i < rawLen; i++) {
			const sym = data[i];
			const code = codes[sym];
			const len = lengths[sym];
			for (let b = len - 1; b >= 0; b--) {
				bitBuf = (bitBuf << 1) | ((code >> b) & 1);
				bitCount++;
				if (bitCount === 8) {
					out[bytePos++] = bitBuf & 0xff;
					bitBuf = 0;
					bitCount = 0;
				}
			}
		}

		if (bitCount > 0) {
			out[bytePos] = (bitBuf << (8 - bitCount)) & 0xff;
		}

		return out;
	}

	public static decode(encoded: Uint8Array): Uint8Array {
		if (encoded.length < 14) {
			throw new Error("Invalid SMBF buffer: header truncated");
		}
		for (let i = 0; i < 4; i++) {
			if (encoded[i] !== MAGIC[i]) {
				throw new Error("Invalid SMBF magic header");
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

		const { codes } = HuffmanCodec.buildCanonicalCodes(lengths);

		// Build lookup trie for O(1)-per-bit traversal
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

		for (let byteIdx = HEADER_SIZE; byteIdx < encoded.length && outIdx < rawLen; byteIdx++) {
			const bVal = encoded[byteIdx];
			for (let bitIdx = 7; bitIdx >= 0 && bitsRead < totalBits && outIdx < rawLen; bitIdx--) {
				const bit = (bVal >> bitIdx) & 1;
				bitsRead++;
				node = bit === 0 ? node.c0! : node.c1!;
				if (!node) {
					throw new Error("Corrupt Huffman bitstream during SMBF decode");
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
}

export default HuffmanCodec;
