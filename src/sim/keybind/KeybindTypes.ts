import type { KeybindActionId } from "@/src/assets/assetTypes.ts";

export namespace KeybindTypes {
	export interface KeybindMeta {
		id: KeybindActionId;
		label: string;
		category: "Simulation" | "Camera Mode" | "Camera Movement";
		defaultCode: string;
	}
}
