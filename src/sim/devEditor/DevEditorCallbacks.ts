import type * as THREE from "three";
import type { DevEditorState } from "@/src/sim/devEditor/DevEditorState.ts";
import type { AIDebugFlags, AIDebugStats, WorldEntityKind, WorldEntitySummary } from "@/src/sim/types.ts";

export interface DevEditorCallbacks {
	onStateChange: (state: DevEditorState) => void;
	onRebuildMap: () => void;
	onRebuildModels: () => void;
	getBuildingMesh: (buildingId: string) => THREE.Object3D | undefined;
	getObjectMesh?: (objectId: string) => THREE.Object3D | undefined;
	getSignMesh?: (signId: string) => THREE.Object3D | undefined;
	getWorldEntities?: () => WorldEntitySummary[];
	spawnWorldEntity?: (
		kind:
			| "police_sedan"
			| "police_suv"
			| "police_van"
			| "police_apc"
			| "officer_patrol"
			| "officer_swat"
			| "assailant_pistol"
			| "assailant_rifle"
			| "civilian"
			| "pedestrian"
			| "crime"
			| "pursuit",
		pos?: { x: number; z: number },
	) => WorldEntitySummary | null;
	deleteWorldEntity?: (kind: WorldEntityKind, id: string) => boolean;
	modifyWorldEntity?: (
		kind: WorldEntityKind,
		id: string,
		action:
			| "repair_heal"
			| "toggle_lights"
			| "toggle_siren"
			| "toggle_mount"
			| "board_nearest_unit"
			| "eject_seat"
			| "clear_impatience"
			| "set_transform",
		transform?: { x?: number; y?: number; z?: number; yaw?: number },
	) => boolean;
	getWorldEntityObject?: (kind: WorldEntityKind, id: string) => THREE.Object3D | undefined;
	findWorldEntityByObject?: (
		obj: THREE.Object3D,
	) => { kind: WorldEntityKind; id: string } | null;
	focusWorldEntity?: (kind: WorldEntityKind, id: string) => void;
	getAIDebugFlags?: () => AIDebugFlags;
	setAIDebugFlags?: (patch: Partial<AIDebugFlags>) => void;
	getAIDebugStats?: () => AIDebugStats;
	onSwitchMap?: (mapId: string) => boolean;
}
