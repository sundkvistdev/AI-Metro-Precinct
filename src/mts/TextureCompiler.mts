import { spawnSync } from "node:child_process";
import { deflateSync } from "node:zlib";
import type { ProceduralTextureAsset, TextureLayerOp } from "../assets/assetTypes.ts";

function mulberry32(seed: number): () => number {
	let a = seed | 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

interface RgbaColor {
	r: number;
	g: number;
	b: number;
	a: number;
}

const NAMED_COLORS: Record<string, RgbaColor> = {
	white: { r: 255, g: 255, b: 255, a: 1 },
	black: { r: 0, g: 0, b: 0, a: 1 },
	red: { r: 255, g: 0, b: 0, a: 1 },
	green: { r: 0, g: 128, b: 0, a: 1 },
	blue: { r: 0, g: 0, b: 255, a: 1 },
	yellow: { r: 255, g: 255, b: 0, a: 1 },
	transparent: { r: 0, g: 0, b: 0, a: 0 },
};

function parseColor(input: string | undefined, opacityOverride?: number): RgbaColor {
	if (!input) return { r: 0, g: 0, b: 0, a: opacityOverride ?? 1 };
	const s = input.trim().toLowerCase();
	if (NAMED_COLORS[s]) {
		const c = NAMED_COLORS[s];
		return { ...c, a: opacityOverride !== undefined ? c.a * opacityOverride : c.a };
	}
	if (s.startsWith("#")) {
		const hex = s.slice(1);
		if (hex.length === 3 || hex.length === 4) {
			const r = parseInt(hex[0] + hex[0], 16);
			const g = parseInt(hex[1] + hex[1], 16);
			const b = parseInt(hex[2] + hex[2], 16);
			const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
			return { r, g, b, a: opacityOverride !== undefined ? a * opacityOverride : a };
		}
		if (hex.length === 6 || hex.length === 8) {
			const r = parseInt(hex.slice(0, 2), 16);
			const g = parseInt(hex.slice(2, 4), 16);
			const b = parseInt(hex.slice(4, 6), 16);
			const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
			return { r, g, b, a: opacityOverride !== undefined ? a * opacityOverride : a };
		}
	}
	const rgbaMatch = s.match(/rgba?\(([^)]+)\)/);
	if (rgbaMatch) {
		const parts = rgbaMatch[1].split(",").map((p) => Number(p.trim()));
		const r = Math.max(0, Math.min(255, parts[0] ?? 0));
		const g = Math.max(0, Math.min(255, parts[1] ?? 0));
		const b = Math.max(0, Math.min(255, parts[2] ?? 0));
		const a = parts.length >= 4 && !Number.isNaN(parts[3]) ? parts[3] : 1;
		return { r, g, b, a: opacityOverride !== undefined ? a * opacityOverride : a };
	}
	return { r: 255, g: 255, b: 255, a: opacityOverride ?? 1 };
}

// 5x7 crisp pixel bitmap font for clean decal/sign rendering without OS font dependencies
const FONT_5X7: Record<string, number[]> = {
	" ": [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	"A": [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
	"B": [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
	"C": [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
	"D": [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
	"E": [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
	"F": [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
	"G": [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
	"H": [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
	"I": [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
	"J": [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
	"K": [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
	"L": [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
	"M": [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
	"N": [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
	"O": [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
	"P": [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
	"Q": [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
	"R": [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
	"S": [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
	"T": [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
	"U": [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
	"V": [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
	"W": [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
	"X": [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
	"Y": [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
	"Z": [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
	"0": [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
	"1": [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
	"2": [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
	"3": [0x1e, 0x01, 0x01, 0x0e, 0x01, 0x01, 0x1e],
	"4": [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
	"5": [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
	"6": [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
	"7": [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
	"8": [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
	"9": [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
	"-": [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
	".": [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
	":": [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
	"/": [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
	"!": [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
	"+": [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
	"&": [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
	"#": [0x0a, 0x0a, 0x1f, 0x0a, 0x1f, 0x0a, 0x0a],
};

class SoftwareCanvas {
	public readonly width: number;
	public readonly height: number;
	public readonly data: Uint8ClampedArray;

	constructor(width: number, height: number) {
		this.width = width;
		this.height = height;
		this.data = new Uint8ClampedArray(width * height * 4);
	}

	public clear(): void {
		this.data.fill(0);
	}

	public blendPixel(x: number, y: number, r: number, g: number, b: number, a: number): void {
		if (x < 0 || y < 0 || x >= this.width || y >= this.height || a <= 0) return;
		const idx = (y * this.width + x) * 4;
		if (a >= 0.999) {
			this.data[idx] = r;
			this.data[idx + 1] = g;
			this.data[idx + 2] = b;
			this.data[idx + 3] = 255;
			return;
		}
		const dstA = this.data[idx + 3] / 255;
		const outA = a + dstA * (1 - a);
		if (outA <= 1e-5) {
			this.data[idx + 3] = 0;
			return;
		}
		this.data[idx] = Math.round((r * a + this.data[idx] * dstA * (1 - a)) / outA);
		this.data[idx + 1] = Math.round((g * a + this.data[idx + 1] * dstA * (1 - a)) / outA);
		this.data[idx + 2] = Math.round((b * a + this.data[idx + 2] * dstA * (1 - a)) / outA);
		this.data[idx + 3] = Math.round(outA * 255);
	}

	public multiplyPixel(x: number, y: number, factor: number): void {
		if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
		const idx = (y * this.width + x) * 4;
		this.data[idx] = Math.round(this.data[idx] * factor);
		this.data[idx + 1] = Math.round(this.data[idx + 1] * factor);
		this.data[idx + 2] = Math.round(this.data[idx + 2] * factor);
	}

	public fillAll(c: RgbaColor): void {
		const a255 = Math.round(c.a * 255);
		for (let i = 0; i < this.data.length; i += 4) {
			this.data[i] = c.r;
			this.data[i + 1] = c.g;
			this.data[i + 2] = c.b;
			this.data[i + 3] = a255;
		}
	}

	public fillRect(x: number, y: number, w: number, h: number, c: RgbaColor): void {
		const x0 = Math.max(0, Math.floor(x));
		const y0 = Math.max(0, Math.floor(y));
		const x1 = Math.min(this.width, Math.ceil(x + w));
		const y1 = Math.min(this.height, Math.ceil(y + h));
		for (let py = y0; py < y1; py++) {
			for (let px = x0; px < x1; px++) {
				this.blendPixel(px, py, c.r, c.g, c.b, c.a);
			}
		}
	}

	public strokeRect(x: number, y: number, w: number, h: number, lineW: number, c: RgbaColor): void {
		const lw = Math.max(1, lineW);
		this.fillRect(x, y, w, lw, c);
		this.fillRect(x, y + h - lw, w, lw, c);
		this.fillRect(x, y, lw, h, c);
		this.fillRect(x + w - lw, y, lw, h, c);
	}

	public fillCircle(cx: number, cy: number, r: number, c: RgbaColor): void {
		this.fillEllipse(cx, cy, r, r, 0, c);
	}

	public fillEllipse(cx: number, cy: number, rx: number, ry: number, rot: number, c: RgbaColor): void {
		if (rx <= 0 || ry <= 0) return;
		const maxR = Math.max(rx, ry) + 1;
		const x0 = Math.max(0, Math.floor(cx - maxR));
		const y0 = Math.max(0, Math.floor(cy - maxR));
		const x1 = Math.min(this.width - 1, Math.ceil(cx + maxR));
		const y1 = Math.min(this.height - 1, Math.ceil(cy + maxR));
		const cosR = Math.cos(-rot);
		const sinR = Math.sin(-rot);

		for (let py = y0; py <= y1; py++) {
			for (let px = x0; px <= x1; px++) {
				const dx = px + 0.5 - cx;
				const dy = py + 0.5 - cy;
				const lx = dx * cosR - dy * sinR;
				const ly = dx * sinR + dy * cosR;
				const dist = (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry);
				if (dist <= 1) {
					this.blendPixel(px, py, c.r, c.g, c.b, c.a);
				}
			}
		}
	}

	public strokeEllipse(
		cx: number,
		cy: number,
		rx: number,
		ry: number,
		rot: number,
		lineW: number,
		c: RgbaColor,
	): void {
		const outerRx = rx + lineW * 0.5;
		const outerRy = ry + lineW * 0.5;
		const innerRx = Math.max(0, rx - lineW * 0.5);
		const innerRy = Math.max(0, ry - lineW * 0.5);
		const maxR = Math.max(outerRx, outerRy) + 1;
		const x0 = Math.max(0, Math.floor(cx - maxR));
		const y0 = Math.max(0, Math.floor(cy - maxR));
		const x1 = Math.min(this.width - 1, Math.ceil(cx + maxR));
		const y1 = Math.min(this.height - 1, Math.ceil(cy + maxR));
		const cosR = Math.cos(-rot);
		const sinR = Math.sin(-rot);

		for (let py = y0; py <= y1; py++) {
			for (let px = x0; px <= x1; px++) {
				const dx = px + 0.5 - cx;
				const dy = py + 0.5 - cy;
				const lx = dx * cosR - dy * sinR;
				const ly = dx * sinR + dy * cosR;
				const dOut = (lx * lx) / (outerRx * outerRx) + (ly * ly) / (outerRy * outerRy);
				const dIn = innerRx > 0 && innerRy > 0
					? (lx * lx) / (innerRx * innerRx) + (ly * ly) / (innerRy * innerRy)
					: 2;
				if (dOut <= 1 && dIn >= 1) {
					this.blendPixel(px, py, c.r, c.g, c.b, c.a);
				}
			}
		}
	}

	public drawLine(x1: number, y1: number, x2: number, y2: number, width: number, c: RgbaColor): void {
		const r = Math.max(0.5, width * 0.5);
		const minX = Math.max(0, Math.floor(Math.min(x1, x2) - r - 1));
		const maxX = Math.min(this.width - 1, Math.ceil(Math.max(x1, x2) + r + 1));
		const minY = Math.max(0, Math.floor(Math.min(y1, y2) - r - 1));
		const maxY = Math.min(this.height - 1, Math.ceil(Math.max(y1, y2) + r + 1));

		const dx = x2 - x1;
		const dy = y2 - y1;
		const lenSq = dx * dx + dy * dy || 1;
		const rSq = r * r;

		for (let py = minY; py <= maxY; py++) {
			for (let px = minX; px <= maxX; px++) {
				const t = Math.max(0, Math.min(1, ((px + 0.5 - x1) * dx + (py + 0.5 - y1) * dy) / lenSq));
				const projX = x1 + t * dx;
				const projY = y1 + t * dy;
				const distSq = (px + 0.5 - projX) ** 2 + (py + 0.5 - projY) ** 2;
				if (distSq <= rSq) {
					this.blendPixel(px, py, c.r, c.g, c.b, c.a);
				}
			}
		}
	}

	public fillPolygon(points: Array<[number, number]>, c: RgbaColor): void {
		if (points.length < 3) return;
		let minX = this.width;
		let minY = this.height;
		let maxX = 0;
		let maxY = 0;
		for (const [x, y] of points) {
			if (x < minX) minX = x;
			if (y < minY) minY = y;
			if (x > maxX) maxX = x;
			if (y > maxY) maxY = y;
		}
		const x0 = Math.max(0, Math.floor(minX));
		const y0 = Math.max(0, Math.floor(minY));
		const x1 = Math.min(this.width - 1, Math.ceil(maxX));
		const y1 = Math.min(this.height - 1, Math.ceil(maxY));

		for (let py = y0; py <= y1; py++) {
			const sy = py + 0.5;
			for (let px = x0; px <= x1; px++) {
				const sx = px + 0.5;
				let inside = false;
				for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
					const xi = points[i][0];
					const yi = points[i][1];
					const xj = points[j][0];
					const yj = points[j][1];
					const intersect = yi > sy !== yj > sy && sx < ((xj - xi) * (sy - yi)) / (yj - yi + 1e-9) + xi;
					if (intersect) inside = !inside;
				}
				if (inside) {
					this.blendPixel(px, py, c.r, c.g, c.b, c.a);
				}
			}
		}
	}

	public strokePolygon(points: Array<[number, number]>, lineW: number, c: RgbaColor): void {
		if (points.length < 2) return;
		for (let i = 0; i < points.length; i++) {
			const a = points[i];
			const b = points[(i + 1) % points.length];
			this.drawLine(a[0], a[1], b[0], b[1], lineW, c);
		}
	}

	public fillRadialGradient(
		cx: number,
		cy: number,
		rx: number,
		ry: number,
		rInner: number,
		rOuter: number,
		stops: Array<{ offset: number; color: RgbaColor }>,
	): void {
		const sorted = [...stops].sort((a, b) => a.offset - b.offset);
		if (sorted.length === 0) return;
		const span = Math.max(1e-4, rOuter - rInner);
		const aspectY = ry / Math.max(1e-4, rx);

		const x0 = Math.max(0, Math.floor(cx - rOuter - 1));
		const y0 = Math.max(0, Math.floor(cy - rOuter * aspectY - 1));
		const x1 = Math.min(this.width - 1, Math.ceil(cx + rOuter + 1));
		const y1 = Math.min(this.height - 1, Math.ceil(cy + rOuter * aspectY + 1));

		for (let py = y0; py <= y1; py++) {
			for (let px = x0; px <= x1; px++) {
				const dx = px + 0.5 - cx;
				const dy = (py + 0.5 - cy) / aspectY;
				const dist = Math.hypot(dx, dy);
				if (dist > rOuter) continue;
				const t = Math.max(0, Math.min(1, (dist - rInner) / span));

				let c0 = sorted[0];
				let c1 = sorted[sorted.length - 1];
				for (let k = 0; k < sorted.length - 1; k++) {
					if (t >= sorted[k].offset && t <= sorted[k + 1].offset) {
						c0 = sorted[k];
						c1 = sorted[k + 1];
						break;
					}
				}
				const localT = c1.offset > c0.offset ? (t - c0.offset) / (c1.offset - c0.offset) : 0;
				const r = Math.round(c0.color.r + (c1.color.r - c0.color.r) * localT);
				const g = Math.round(c0.color.g + (c1.color.g - c0.color.g) * localT);
				const b = Math.round(c0.color.b + (c1.color.b - c0.color.b) * localT);
				const a = c0.color.a + (c1.color.a - c0.color.a) * localT;
				this.blendPixel(px, py, r, g, b, a);
			}
		}
	}

	public drawText(
		text: string,
		x: number,
		y: number,
		fontSize: number,
		align: CanvasTextAlign,
		baseline: CanvasTextBaseline,
		color: RgbaColor,
		strokeColor?: RgbaColor,
		strokeWidth?: number,
	): void {
		const upper = text.toUpperCase();
		const cellSize = Math.max(1, fontSize / 7);
		const charAdvance = Math.max(1, Math.round(cellSize * 6));
		const totalW = upper.length * charAdvance - Math.round(cellSize);
		const totalH = Math.round(cellSize * 7);

		let startX = x;
		if (align === "center") startX = x - totalW * 0.5;
		else if (align === "right" || align === "end") startX = x - totalW;

		let startY = y - totalH * 0.8;
		if (baseline === "middle") startY = y - totalH * 0.5;
		else if (baseline === "top") startY = y;

		const renderGlyphs = (pad: number, col: RgbaColor): void => {
			for (let ci = 0; ci < upper.length; ci++) {
				const ch = upper[ci];
				const rows = FONT_5X7[ch] ?? FONT_5X7[" "];
				const gx = startX + ci * charAdvance;
				for (let row = 0; row < 7; row++) {
					const bits = rows[row];
					for (let colBit = 0; colBit < 5; colBit++) {
						if ((bits & (1 << (4 - colBit))) !== 0) {
							this.fillRect(
								gx + colBit * cellSize - pad,
								startY + row * cellSize - pad,
								Math.ceil(cellSize) + pad * 2,
								Math.ceil(cellSize) + pad * 2,
								col,
							);
						}
					}
				}
			}
		};

		if (strokeColor && strokeWidth && strokeWidth > 0) {
			renderGlyphs(Math.max(1, Math.round(strokeWidth * 0.35)), strokeColor);
		}
		renderGlyphs(0, color);
	}
}

function renderLayer(canvas: SoftwareCanvas, asset: ProceduralTextureAsset, layer: TextureLayerOp): void {
	const { width, height, seed } = asset;
	switch (layer.op) {
		case "fill": {
			canvas.fillAll(parseColor(layer.color));
			break;
		}
		case "rect": {
			canvas.fillRect(layer.x, layer.y, layer.w, layer.h, parseColor(layer.color, layer.opacity));
			if (layer.strokeColor && (layer.strokeWidth ?? 0) > 0) {
				canvas.strokeRect(
					layer.x,
					layer.y,
					layer.w,
					layer.h,
					layer.strokeWidth!,
					parseColor(layer.strokeColor, layer.opacity),
				);
			}
			break;
		}
		case "circle": {
			canvas.fillCircle(layer.cx, layer.cy, layer.r, parseColor(layer.color, layer.opacity));
			if (layer.strokeColor && (layer.strokeWidth ?? 0) > 0) {
				canvas.strokeEllipse(
					layer.cx,
					layer.cy,
					layer.r,
					layer.r,
					0,
					layer.strokeWidth!,
					parseColor(layer.strokeColor, layer.opacity),
				);
			}
			break;
		}
		case "ellipse": {
			canvas.fillEllipse(
				layer.cx,
				layer.cy,
				layer.rx,
				layer.ry,
				layer.rotation ?? 0,
				parseColor(layer.color, layer.opacity),
			);
			if (layer.strokeColor && (layer.strokeWidth ?? 0) > 0) {
				canvas.strokeEllipse(
					layer.cx,
					layer.cy,
					layer.rx,
					layer.ry,
					layer.rotation ?? 0,
					layer.strokeWidth!,
					parseColor(layer.strokeColor, layer.opacity),
				);
			}
			break;
		}
		case "line": {
			canvas.drawLine(
				layer.x1,
				layer.y1,
				layer.x2,
				layer.y2,
				layer.width,
				parseColor(layer.color, layer.opacity),
			);
			break;
		}
		case "polygon": {
			canvas.fillPolygon(layer.points, parseColor(layer.color, layer.opacity));
			if (layer.strokeColor && (layer.strokeWidth ?? 0) > 0) {
				canvas.strokePolygon(
					layer.points,
					layer.strokeWidth!,
					parseColor(layer.strokeColor, layer.opacity),
				);
			}
			break;
		}
		case "text": {
			canvas.drawText(
				layer.text,
				layer.x,
				layer.y,
				layer.fontSize,
				layer.align ?? "left",
				"alphabetic",
				parseColor(layer.color, layer.opacity),
				layer.strokeColor ? parseColor(layer.strokeColor, layer.opacity) : undefined,
				layer.strokeWidth,
			);
			break;
		}
		case "image_stamp": {
			canvas.fillRect(layer.x, layer.y, layer.w, layer.h, { r: 217, g: 70, b: 239, a: layer.opacity ?? 1 });
			break;
		}
		case "noise_speckle": {
			const rand = mulberry32((seed + (layer.seedOffset ?? 0)) >>> 0);
			const alpha = layer.alpha ?? 1;
			for (let i = 0; i < layer.count; i++) {
				const x = rand() * width;
				const y = rand() * height;
				const r = Math.floor(layer.minRgb[0] + rand() * (layer.maxRgb[0] - layer.minRgb[0]));
				const g = Math.floor(layer.minRgb[1] + rand() * (layer.maxRgb[1] - layer.minRgb[1]));
				const b = Math.floor(layer.minRgb[2] + rand() * (layer.maxRgb[2] - layer.minRgb[2]));
				canvas.fillRect(x, y, layer.size, layer.size, { r, g, b, a: alpha });
			}
			break;
		}
		case "dashed_line": {
			const c = parseColor(layer.color);
			const start = layer.start ?? 0;
			const end = layer.end ?? (layer.orientation === "horizontal" ? width : height);
			const step = layer.dashLength + layer.gapLength;
			for (let p = start; p < end; p += step) {
				if (layer.orientation === "horizontal") {
					canvas.fillRect(p, layer.position, layer.dashLength, layer.thickness, c);
				} else {
					canvas.fillRect(layer.position, p, layer.thickness, layer.dashLength, c);
				}
			}
			break;
		}
		case "crosswalk_ring": {
			const c = parseColor(layer.color);
			const limit = width - layer.margin - layer.stripeLength;
			for (let i = 54; i < width - 54; i += layer.step) {
				canvas.fillRect(i, layer.margin, layer.stripeWidth, layer.stripeLength, c);
				canvas.fillRect(i, limit, layer.stripeWidth, layer.stripeLength, c);
				canvas.fillRect(layer.margin, i, layer.stripeLength, layer.stripeWidth, c);
				canvas.fillRect(limit, i, layer.stripeLength, layer.stripeWidth, c);
			}
			break;
		}
		case "grid_lines": {
			const c = parseColor(layer.color);
			for (let x = 0; x <= width; x += layer.stepX) {
				canvas.fillRect(x - layer.lineWidth * 0.5, 0, layer.lineWidth, height, c);
			}
			for (let y = 0; y <= height; y += layer.stepY) {
				canvas.fillRect(0, y - layer.lineWidth * 0.5, width, layer.lineWidth, c);
			}
			break;
		}
		case "radial_gradient": {
			const stops = layer.stops.map((s) => ({ offset: s.offset, color: parseColor(s.color) }));
			canvas.fillRadialGradient(layer.cx, layer.cy, layer.rOuter, layer.rOuter, layer.rInner, layer.rOuter, stops);
			break;
		}
		case "light_cookie_lobe": {
			canvas.fillAll({ r: 0, g: 0, b: 0, a: 1 });
			canvas.fillRadialGradient(
				layer.cx,
				layer.cy,
				layer.rx,
				layer.ry,
				layer.hotRadius * 0.25,
				layer.rx,
				[
					{ offset: 0, color: { r: 255, g: 255, b: 255, a: 1 } },
					{ offset: 0.28, color: { r: 245, g: 248, b: 255, a: 0.85 } },
					{ offset: 0.62, color: { r: 180, g: 200, b: 220, a: 0.32 } },
					{ offset: 1, color: { r: 0, g: 0, b: 0, a: 0 } },
				],
			);
			if (layer.fluteCount > 0) {
				const fluteW = width / layer.fluteCount;
				for (let py = 0; py < height; py++) {
					for (let px = 0; px < width; px++) {
						const local = ((px % fluteW) / fluteW) * 2 - 1;
						const factor = 1 - Math.abs(local) * (1 - 168 / 255);
						canvas.multiplyPixel(px, py, factor);
					}
				}
			}
			break;
		}
		case "roughness_grain": {
			const rand = mulberry32((seed + (layer.seedOffset ?? 0)) >>> 0);
			const base = Math.round(layer.baseValue * 255);
			canvas.fillAll({ r: base, g: base, b: base, a: 1 });
			for (let i = 0; i < layer.patchCount; i++) {
				const px = rand() * width;
				const py = rand() * height;
				const pr = (0.4 + rand() * 0.8) * layer.patchRadius;
				const delta = (rand() * 2 - 1) * layer.variance * 255;
				const v = Math.max(20, Math.min(250, Math.round(base + delta)));
				canvas.fillRadialGradient(px, py, pr, pr, 0, pr, [
					{ offset: 0, color: { r: v, g: v, b: v, a: 0.45 } },
					{ offset: 1, color: { r: v, g: v, b: v, a: 0 } },
				]);
			}
			break;
		}
		case "facade_windows": {
			const rand = mulberry32((seed + (layer.seedOffset ?? 0)) >>> 0);
			const rowH = height / layer.rows;
			const colW = width / layer.cols;
			const trim = parseColor(layer.trimColor);
			const frame = parseColor(layer.frameColor);
			const lit = parseColor(layer.litColor);
			const cool0 = parseColor(layer.coolColors[0]);
			const cool1 = parseColor(layer.coolColors[1]);
			const divider: RgbaColor = { r: 15, g: 20, b: 26, a: 0.55 };

			for (let r = 0; r < layer.rows; r++) {
				canvas.fillRect(0, r * rowH, width, 6, trim);
				for (let c = 0; c < layer.cols; c++) {
					const wx = c * colW + colW * 0.18;
					const wy = r * rowH + rowH * 0.22;
					const ww = colW * 0.64;
					const wh = rowH * 0.56;
					canvas.fillRect(wx - 2, wy - 2, ww + 4, wh + 4, frame);

					const roll = rand();
					const paneColor =
						roll < layer.litChance ? lit : roll < layer.litChance + 0.35 ? cool0 : cool1;
					canvas.fillRect(wx, wy, ww, wh, paneColor);
					canvas.fillRect(wx + ww * 0.48, wy, 2, wh, divider);
				}
			}
			break;
		}
		case "storefront_bays": {
			const bayWidth = Math.floor(width / Math.max(1, layer.bays.length));
			layer.bays.forEach((bay, i) => {
				const bx = i * bayWidth + 10;
				const innerW = bayWidth - 20;
				canvas.fillRect(bx, 78, innerW, 152, { r: 36, g: 52, b: 71, a: 1 });
				canvas.fillRect(bx + 8, 92, innerW - 16, 126, { r: 251, g: 191, b: 36, a: 0.22 });
				canvas.fillRect(bx - 2, 28, innerW + 4, 42, parseColor(bay.awningColor));
				canvas.drawText(
					bay.name,
					bx + innerW * 0.5,
					54,
					14,
					"center",
					"alphabetic",
					{ r: 248, g: 250, b: 252, a: 1 },
				);
			});
			break;
		}
		case "police_door_emblem": {
			canvas.clear();
			const badgePts: Array<[number, number]> = [
				[38, 22],
				[60, 29],
				[56, 62],
				[38, 76],
				[20, 62],
				[16, 29],
			];
			canvas.fillPolygon(badgePts, parseColor(layer.badgeColor ?? "#1e3a8a"));
			canvas.strokePolygon(badgePts, 3.5, { r: 9, g: 13, b: 20, a: 1 });
			canvas.fillCircle(38, 47, 8.5, parseColor(layer.badgeCenterColor ?? "#fbbf24"));

			canvas.drawText(
				layer.title,
				72,
				50,
				26,
				"left",
				"alphabetic",
				{ r: 248, g: 250, b: 252, a: 1 },
				{ r: 9, g: 13, b: 20, a: 0.92 },
				5,
			);
			canvas.drawText(
				layer.subtitle,
				74,
				72,
				13,
				"left",
				"alphabetic",
				parseColor(layer.accentColor ?? "#fbbf24"),
				{ r: 9, g: 13, b: 20, a: 0.92 },
				3.5,
			);
			break;
		}
		case "precinct_sign_plate": {
			canvas.fillAll(parseColor(layer.bgColor ?? "#0f172a"));
			canvas.strokeRect(6, 6, width - 12, height - 12, 6, parseColor(layer.borderColor ?? "#3b82f6"));
			const textCenterX = layer.medicalCross ? width * 0.55 : width * 0.5;
			if (layer.medicalCross) {
				const cx = 62;
				const cy = height * 0.5;
				canvas.fillCircle(cx, cy, 38, { r: 255, g: 255, b: 255, a: 1 });
				canvas.fillRect(cx - 11, cy - 27, 22, 54, { r: 220, g: 38, b: 38, a: 1 });
				canvas.fillRect(cx - 27, cy - 11, 54, 22, { r: 220, g: 38, b: 38, a: 1 });
			}
			canvas.drawText(
				layer.title,
				textCenterX,
				66,
				36,
				"center",
				"alphabetic",
				parseColor(layer.titleColor ?? "#f8fafc"),
			);
			canvas.drawText(
				layer.subtitle,
				textCenterX,
				100,
				16,
				"center",
				"alphabetic",
				parseColor(layer.subtitleColor ?? "#93c5fd"),
			);
			break;
		}
		case "road_sign_plate": {
			canvas.clear();
			const bg = parseColor(layer.bgColor ?? "#dc2626");
			const border = parseColor(layer.borderColor ?? "#ffffff");
			const fg = parseColor(layer.textColor ?? "#ffffff");
			const cx = width * 0.5;
			const cy = height * 0.5;
			const r = Math.min(width, height) * 0.44;
			const lineW = Math.max(6, Math.round(Math.min(width, height) * 0.045));

			if (layer.shape === "octagon") {
				const pts: Array<[number, number]> = [];
				for (let i = 0; i < 8; i++) {
					const ang = (i * Math.PI) / 4 + Math.PI / 8;
					pts.push([cx + Math.cos(ang) * r, cy + Math.sin(ang) * r]);
				}
				canvas.fillPolygon(pts, bg);
				canvas.strokePolygon(pts, lineW, border);
			} else if (layer.shape === "triangle") {
				const pts: Array<[number, number]> = [
					[cx - r, cy - r * 0.78],
					[cx + r, cy - r * 0.78],
					[cx, cy + r * 0.92],
				];
				canvas.fillPolygon(pts, bg);
				canvas.strokePolygon(pts, lineW, border);
			} else if (layer.shape === "circle") {
				canvas.fillCircle(cx, cy, r, bg);
				canvas.strokeEllipse(cx, cy, r, r, 0, lineW, border);
			} else {
				canvas.fillRect(8, 8, width - 16, height - 16, bg);
				canvas.strokeRect(8, 8, width - 16, height - 16, lineW, border);
			}

			const hasSub = Boolean(layer.subtitle && layer.subtitle.trim().length > 0);
			const titleFontSize = Math.round(
				Math.min(width, height) * (layer.title.length > 7 ? 0.16 : 0.24),
			);
			canvas.drawText(
				layer.title,
				cx,
				hasSub ? cy - titleFontSize * 0.38 : cy,
				titleFontSize,
				"center",
				"middle",
				fg,
			);
			if (hasSub && layer.subtitle) {
				const subFontSize = Math.max(14, Math.round(titleFontSize * 0.58));
				canvas.drawText(layer.subtitle, cx, cy + subFontSize * 0.95, subFontSize, "center", "middle", fg);
			}
			break;
		}
	}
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

function crc32(bytes: Uint8Array): number {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) {
		c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
	const chunk = Buffer.allocUnsafe(12 + data.length);
	chunk.writeUInt32BE(data.length, 0);
	chunk.write(type, 4, 4, "ascii");
	if (data.length > 0) Buffer.from(data).copy(chunk, 8);
	const crc = crc32(chunk.subarray(4, 8 + data.length));
	chunk.writeUInt32BE(crc, 8 + data.length);
	return chunk;
}

function paethPred(a: number, b: number, c: number): number {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	if (pb <= pc) return b;
	return c;
}

function encodePngRgba(width: number, height: number, rgba: Uint8ClampedArray): Uint8Array {
	const rowBytes = width * 4;
	const stride = rowBytes + 1;
	const rawNone = Buffer.allocUnsafe(stride * height);
	const rawAdaptive = Buffer.allocUnsafe(stride * height);
	const candidates = [
		Buffer.allocUnsafe(rowBytes),
		Buffer.allocUnsafe(rowBytes),
		Buffer.allocUnsafe(rowBytes),
		Buffer.allocUnsafe(rowBytes),
	];

	for (let y = 0; y < height; y++) {
		const srcOff = y * rowBytes;
		const outRowOffset = y * stride;
		rawNone[outRowOffset] = 0;
		Buffer.from(rgba.buffer, rgba.byteOffset + srcOff, rowBytes).copy(rawNone, outRowOffset + 1);

		const prevOff = y > 0 ? (y - 1) * rowBytes : -1;
		let sad0 = 0;
		let sad1 = 0;
		let sad2 = 0;
		let sad4 = 0;

		for (let i = 0; i < rowBytes; i++) {
			const x = rgba[srcOff + i];
			const a = i >= 4 ? rgba[srcOff + i - 4] : 0;
			const b = prevOff >= 0 ? rgba[prevOff + i] : 0;
			const c = prevOff >= 0 && i >= 4 ? rgba[prevOff + i - 4] : 0;

			const f0 = x;
			const f1 = (x - a) & 0xff;
			const f2 = (x - b) & 0xff;
			const f4 = (x - paethPred(a, b, c)) & 0xff;

			candidates[0][i] = f0;
			candidates[1][i] = f1;
			candidates[2][i] = f2;
			candidates[3][i] = f4;

			sad0 += f0 < 128 ? f0 : 256 - f0;
			sad1 += f1 < 128 ? f1 : 256 - f1;
			sad2 += f2 < 128 ? f2 : 256 - f2;
			sad4 += f4 < 128 ? f4 : 256 - f4;
		}

		let bestFilter = 0;
		let bestBuf = candidates[0];
		let bestSad = sad0;
		if (sad1 < bestSad) {
			bestSad = sad1;
			bestFilter = 1;
			bestBuf = candidates[1];
		}
		if (sad2 < bestSad) {
			bestSad = sad2;
			bestFilter = 2;
			bestBuf = candidates[2];
		}
		if (sad4 < bestSad) {
			bestFilter = 4;
			bestBuf = candidates[3];
		}

		rawAdaptive[outRowOffset] = bestFilter;
		bestBuf.copy(rawAdaptive, outRowOffset + 1);
	}

	const ihdr = Buffer.allocUnsafe(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // Bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	const idatNone = deflateSync(rawNone, { level: 9 });
	const idatAdaptive = deflateSync(rawAdaptive, { level: 9 });
	const idat = idatNone.length <= idatAdaptive.length ? idatNone : idatAdaptive;
	const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

	return new Uint8Array(
		Buffer.concat([
			sig,
			makePngChunk("IHDR", ihdr),
			makePngChunk("IDAT", idat),
			makePngChunk("IEND", new Uint8Array(0)),
		]),
	);
}

export interface CompiledTextureOutput {
	bytes: Uint8Array;
	rgba: Uint8Array;
	format: "png" | "webp";
	width: number;
	height: number;
}

export class TextureCompiler {
	public static compile(asset: ProceduralTextureAsset): CompiledTextureOutput {
		const w = Math.max(16, Math.min(2048, asset.width));
		const h = Math.max(16, Math.min(2048, asset.height));
		const canvas = new SoftwareCanvas(w, h);

		for (const layer of asset.layers) {
			renderLayer(canvas, asset, layer);
		}

		const rgbaCopy = new Uint8Array(canvas.data);
		const pngBytes = encodePngRgba(w, h, canvas.data);
		if (asset.targetFormat === "webp") {
			const res = spawnSync(
				"ffmpeg",
				["-y", "-loglevel", "error", "-f", "png_pipe", "-i", "pipe:0", "-c:v", "libwebp", "-lossless", "1", "-f", "webp", "pipe:1"],
				{ input: Buffer.from(pngBytes), maxBuffer: 16 * 1024 * 1024 },
			);
			if (res.status === 0 && res.stdout && res.stdout.length > 0) {
				return {
					bytes: new Uint8Array(res.stdout),
					rgba: rgbaCopy,
					format: "webp",
					width: w,
					height: h,
				};
			}
		}

		return {
			bytes: pngBytes,
			rgba: rgbaCopy,
			format: "png",
			width: w,
			height: h,
		};
	}
}

export default TextureCompiler;
