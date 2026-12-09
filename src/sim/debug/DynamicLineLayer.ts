import * as THREE from "three";
import { DebugTypes } from "@/src/sim/debug/DebugTypes.ts";
import Vec3Pt = DebugTypes.Vec3Pt;

const MAX_LINE_VERTICES = 6144;

export class DynamicLineLayer {
	public readonly lineSegments: THREE.LineSegments;
	private readonly positions: Float32Array;
	private readonly attr: THREE.BufferAttribute;
	private readonly mat: THREE.LineBasicMaterial;
	private count = 0;

	constructor(colorHex: number, parent: THREE.Group, renderOrder = 10) {
		this.positions = new Float32Array(MAX_LINE_VERTICES * 3);
		this.attr = new THREE.BufferAttribute(this.positions, 3);
		this.attr.setUsage(THREE.DynamicDrawUsage);
		const geo = new THREE.BufferGeometry();
		geo.setAttribute("position", this.attr);
		geo.setDrawRange(0, 0);
		// Opaque basic raster lines (zero alpha-blend fade overhead)
		this.mat = new THREE.LineBasicMaterial({
			color: colorHex,
			transparent: false,
			depthTest: true,
		});
		this.lineSegments = new THREE.LineSegments(geo, this.mat);
		this.lineSegments.frustumCulled = false;
		this.lineSegments.renderOrder = renderOrder;
		parent.add(this.lineSegments);
	}

	public begin(): void {
		this.count = 0;
	}

	public addSegment(
		x1: number,
		y1: number,
		z1: number,
		x2: number,
		y2: number,
		z2: number,
	): void {
		if (this.count + 2 > MAX_LINE_VERTICES) return;
		if (
			!Number.isFinite(x1) ||
			!Number.isFinite(y1) ||
			!Number.isFinite(z1) ||
			!Number.isFinite(x2) ||
			!Number.isFinite(y2) ||
			!Number.isFinite(z2)
		) {
			return;
		}
		const base = this.count * 3;
		this.positions[base] = x1;
		this.positions[base + 1] = y1;
		this.positions[base + 2] = z1;
		this.positions[base + 3] = x2;
		this.positions[base + 4] = y2;
		this.positions[base + 5] = z2;
		this.count += 2;
	}

	public addPolyline(points: Vec3Pt[]): void {
		for (let i = 0; i < points.length - 1; i++) {
			const a = points[i];
			const b = points[i + 1];
			this.addSegment(a.x, a.y, a.z, b.x, b.y, b.z);
		}
	}

	public addObservationConeLines(
		ox: number,
		oy: number,
		oz: number,
		yaw: number,
		halfAngleRad: number,
		range: number,
	): void {
		const lx = ox + Math.sin(yaw - halfAngleRad) * range;
		const lz = oz + Math.cos(yaw - halfAngleRad) * range;
		const mx = ox + Math.sin(yaw) * range;
		const mz = oz + Math.cos(yaw) * range;
		const rx = ox + Math.sin(yaw + halfAngleRad) * range;
		const rz = oz + Math.cos(yaw + halfAngleRad) * range;
		this.addSegment(ox, oy, oz, lx, oy, lz);
		this.addSegment(ox, oy, oz, rx, oy, rz);
		this.addSegment(lx, oy, lz, mx, oy, mz);
		this.addSegment(mx, oy, mz, rx, oy, rz);
	}

	public addDiamondMarker(x: number, y: number, z: number, radius: number): void {
		this.addSegment(x, y, z - radius, x + radius, y, z);
		this.addSegment(x + radius, y, z, x, y, z + radius);
		this.addSegment(x, y, z + radius, x - radius, y, z);
		this.addSegment(x - radius, y, z, x, y, z - radius);
	}

	public addCrossMarker(x: number, y: number, z: number, radius: number): void {
		this.addSegment(x - radius, y, z - radius, x + radius, y, z + radius);
		this.addSegment(x - radius, y, z + radius, x + radius, y, z - radius);
	}

	public commit(forceVisible = true): void {
		this.lineSegments.visible = forceVisible && this.count > 0;
		this.lineSegments.geometry.setDrawRange(0, this.count);
		if (this.count > 0) {
			this.attr.needsUpdate = true;
		}
	}

	public dispose(): void {
		this.lineSegments.geometry.dispose();
		this.mat.dispose();
	}
}
