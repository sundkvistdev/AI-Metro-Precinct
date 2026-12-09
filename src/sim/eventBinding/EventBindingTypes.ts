import type { SimEventId } from "@/src/assets/assetTypes.ts";

export namespace EventBindingTypes {
	export interface SimEventMeta {
		id: SimEventId;
		label: string;
		category: "Combat" | "Collision" | "Dispatch" | "Sirens";
		defaultAudioId: string;
	}
}
