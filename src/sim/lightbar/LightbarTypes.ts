export namespace LightbarTypes {
	export type LightbarStage =
		| "off"
		| "cruise"
		| "rear_amber"
		| "code2"
		| "code3"
		| "scene_flood";

	export interface LightbarStageOptions {
		stage?: LightbarStage;
		takedownsOn?: boolean;
		alleyOn?: boolean;
		advisorOn?: boolean;
	}
}
