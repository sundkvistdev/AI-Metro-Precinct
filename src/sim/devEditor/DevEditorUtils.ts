import type { ModelPartDef, RoadSignStyle } from "@/src/assets/assetTypes.ts";
import type { WorldEntityKind } from "@/src/sim/types.ts";
import { DevEditorTypes } from "@/src/sim/devEditor/DevEditorTypes.ts";

export namespace DevEditorUtils {
	import FoundPartInfo = DevEditorTypes.FoundPartInfo;

	export function round2(n: number): number {
		return Math.round(n * 100) / 100;
	}

	export function round3(n: number): number {
		return Math.round(n * 1000) / 1000;
	}

	export function deepClone<T>(val: T): T {
		return JSON.parse(JSON.stringify(val)) as T;
	}

	export function parseWorldUid(uid: string | null): { kind: WorldEntityKind; id: string } | null {
		if (!uid) return null;
		const sep = uid.indexOf(":");
		if (sep <= 0) return null;
		return {
			kind: uid.slice(0, sep) as WorldEntityKind,
			id: uid.slice(sep + 1),
		};
	}

	export function flattenParts(parts: ModelPartDef[]): ModelPartDef[] {
		const out: ModelPartDef[] = [];
		const walk = (list: ModelPartDef[]) => {
			for (const p of list) {
				out.push(p);
				if (p.children && p.children.length > 0) {
					walk(p.children);
				}
			}
		};
		walk(parts);
		return out;
	}

	export function collectGroupIds(parts: ModelPartDef[]): string[] {
		const out: string[] = [];
		const walk = (list: ModelPartDef[]) => {
			for (const p of list) {
				if (p.kind === "group") {
					out.push(p.id);
				}
				if (p.children && p.children.length > 0) {
					walk(p.children);
				}
			}
		};
		walk(parts);
		return out;
	}

	export function findPartInTree(
		parts: ModelPartDef[],
		id: string,
		parentGroup: ModelPartDef | null = null,
	): FoundPartInfo | null {
		for (let i = 0; i < parts.length; i++) {
			const p = parts[i];
			if (p.id === id) return { part: p, parentList: parts, parentGroup, index: i };
			if (p.children) {
				const nested = findPartInTree(p.children, id, p);
				if (nested) return nested;
			}
		}
		return null;
	}

	export function isDescendantOrSelf(candidate: ModelPartDef, targetId: string): boolean {
		if (candidate.id === targetId) return true;
		if (!candidate.children) return false;
		for (const child of candidate.children) {
			if (isDescendantOrSelf(child, targetId)) return true;
		}
		return false;
	}

	export function ensureUniquePartId(parts: ModelPartDef[], desired: string): string {
		const existing = new Set(flattenParts(parts).map((p) => p.id));
		if (!existing.has(desired)) return desired;
		let counter = 2;
		while (existing.has(`${desired}_${counter}`)) {
			counter++;
		}
		return `${desired}_${counter}`;
	}

	export function clonePartDef(
		part: ModelPartDef,
		suffix: string,
		rootParts: ModelPartDef[],
	): ModelPartDef {
		const nextId = ensureUniquePartId(rootParts, `${part.id}_${suffix}`);
		return {
			...part,
			id: nextId,
			position: part.position
				? [part.position[0] + 0.2, part.position[1], part.position[2]]
				: [0.2, 0, 0],
			rotation: part.rotation ? [...part.rotation] : undefined,
			dimensions: part.dimensions ? [...part.dimensions] : undefined,
			crashPart: part.crashPart ? { ...part.crashPart } : undefined,
			hinge: part.hinge ? { ...part.hinge } : undefined,
			seat: part.seat ? deepClone(part.seat) : undefined,
			uv: part.uv ? deepClone(part.uv) : undefined,
			extrude: part.extrude ? deepClone(part.extrude) : undefined,
			lathe: part.lathe ? deepClone(part.lathe) : undefined,
			customMesh: part.customMesh ? deepClone(part.customMesh) : undefined,
			children: part.children?.map((c) => clonePartDef(c, suffix, rootParts)),
		};
	}

	export function defaultSignTexts(style: RoadSignStyle): {
		text: string;
		subtext?: string;
		bgColor?: string;
		textColor?: string;
		borderColor?: string;
	} {
		switch (style) {
			case "stop":
				return { text: "STOP" };
			case "yield":
				return { text: "YIELD" };
			case "speed_limit":
				return { text: "35", subtext: "SPEED LIMIT" };
			case "one_way":
				return { text: "ONE WAY", subtext: "--->" };
			case "street_name":
				return { text: "METRO AVE", subtext: "BLOCK 100" };
			case "precinct":
				return { text: "PRECINCT", subtext: "METRO PD" };
			case "custom":
			default:
				return {
					text: "CAUTION",
					subtext: "CITY ZONE",
					bgColor: "#facc15",
					textColor: "#111827",
					borderColor: "#111827",
				};
		}
	}

	export function uniqueKeyOrNext(record: Record<string, unknown>, base: string): string {
		if (!record[base]) return base;
		let i = 2;
		while (record[`${base}_${i}`]) {
			i++;
		}
		return `${base}_${i}`;
	}
}
