import type * as THREE from "three";
import type { EngineConfigAsset } from "@/src/assets/assetTypes.ts";

export namespace CombatTypes {
	export interface VehicleHumanoidCollider {
		id: string;
		kind: "police" | "civilian" | "getaway";
		pos: THREE.Vector3;
		yaw: number;
		speed: number;
		halfW: number;
		halfL: number;
	}

	export type WeaponsConfig = EngineConfigAsset["weapons"];
	export type ChassisConfigMap = EngineConfigAsset["vehicles"]["chassis"];
}
