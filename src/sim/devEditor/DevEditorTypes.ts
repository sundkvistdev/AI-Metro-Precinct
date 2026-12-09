import type { DevAssetTab } from "@/src/sim/types.ts";
import type { ModelPartDef } from "@/src/assets/assetTypes.ts";

export namespace DevEditorTypes {
	export type DevEditorTab = DevAssetTab;
	export type DevGizmoMode = "translate" | "rotate" | "scale";

	export interface FoundPartInfo {
		part: ModelPartDef;
		parentList: ModelPartDef[];
		parentGroup: ModelPartDef | null;
		index: number;
	}
}
