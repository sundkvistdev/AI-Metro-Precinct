import type * as THREE from "three";
import type { CameraMode } from "@/src/sim/types.ts";
import type { EngineConfigAsset } from "@/src/assets/assetTypes.ts";

export type CameraConfig = EngineConfigAsset["camera"];

export interface CameraControllerCallbacks {
	onSelectUnit: (unitId: string) => void;
	onUnlockAudio: () => void;
	onModeAutoFallback: (mode: CameraMode) => void;
	getClickables: () => THREE.Object3D[];
}
