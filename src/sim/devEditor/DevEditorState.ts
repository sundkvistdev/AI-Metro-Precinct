import type {
	AIDebugFlags,
	AIDebugStats,
	DevAssetTab,
	DevEditorMode,
	DevWorldTab,
	WorldEntitySummary,
} from "@/src/sim/types.ts";
import { DevEditorTypes } from "@/src/sim/devEditor/DevEditorTypes.ts";
import type {
	AIGoalRuleDef,
	EngineConfigAsset,
	EventBindingDef,
	KeybindActionId,
	LightbarAssetDef,
	MapBuildingDef,
	MapDynamicObjectDef,
	MapRoadEdgeDef,
	MapRoadNodeDef,
	MapRoadSignDef,
	ModelMaterialDef,
	ModelPartDef,
	PhysicsConfigDef,
	ProceduralAudioAsset,
	ProceduralModelAsset,
	ProceduralTextureAsset,
	SimEventId,
} from "@/src/assets/assetTypes.ts";
import type { PackValidationIssue } from "@/src/assets/packValidator.ts";
import DevEditorTab = DevEditorTypes.DevEditorTab;
import DevGizmoMode = DevEditorTypes.DevGizmoMode;

export interface DevEditorState {
	active: boolean;
	devMode: DevEditorMode;
	worldTab: DevWorldTab;
	assetTab: DevAssetTab;
	tab: DevEditorTab;
	gizmoMode: DevGizmoMode;
	showRoadOverlay: boolean;

	// World Instance Editor
	worldEntities: WorldEntitySummary[];
	selectedWorldEntityUid: string | null;
	selectedWorldEntity: WorldEntitySummary | null;
	aiDebugFlags: AIDebugFlags;
	aiDebugStats: AIDebugStats;

	// Multi-Map Pack V3
	activeMapId: string;
	mapIds: string[];
	mapName: string;

	// Map: Buildings, Nodes, Curved Edges, Dynamic Objects, Road Signs
	selectedBuildingId: string | null;
	selectedBuilding: MapBuildingDef | null;
	buildingIds: string[];

	selectedNodeId: number | null;
	selectedNode: MapRoadNodeDef | null;
	linkFromNodeId: number | null;
	nodeList: Array<{
		id: number;
		x: number;
		y: number;
		z: number;
		label?: string;
		nodeType?: MapRoadNodeDef["nodeType"];
		hasCrosswalk?: boolean;
		priority?: MapRoadNodeDef["priority"];
	}>;

	edgeList: Array<{
		index: number;
		from: number;
		to: number;
		ctrlX?: number;
		ctrlZ?: number;
		roadWidth?: number;
		lanesForward?: number;
		lanesBackward?: number;
		oneWay?: boolean;
		isBridge?: boolean;
		bridgeStyle?: MapRoadEdgeDef["bridgeStyle"];
	}>;
	selectedEdgeIndex: number | null;
	selectedEdge: MapRoadEdgeDef | null;

	objectIds: string[];
	selectedObjectId: string | null;
	selectedObject: MapDynamicObjectDef | null;

	signIds: string[];
	selectedSignId: string | null;
	selectedSign: MapRoadSignDef | null;
	precinctDoors: {
		x: number;
		y: number;
		z: number;
		rotationY: number;
	};

	// Model & Hierarchy Studio
	selectedModelId: string;
	modelIds: string[];
	modelAsset: ProceduralModelAsset | null;
	partIds: string[];
	groupIds: string[];
	selectedPartId: string | null;
	selectedPart: ModelPartDef | null;
	selectedPartParentId: string | null;
	modelMaterialKeys: string[];

	// Shared Pack Materials
	materialIds: string[];
	selectedMaterialId: string;
	selectedMaterial: ModelMaterialDef | null;

	// Texture Studio & Media
	textureIds: string[];
	selectedTextureId: string;
	selectedTexture: ProceduralTextureAsset | null;
	mediaList: Array<{
		id: string;
		kind: "image" | "audio";
		path: string;
		width?: number;
		height?: number;
		objectUrl: string;
		filename?: string;
	}>;

	// Audio Studio
	audioIds: string[];
	selectedAudioId: string;
	selectedAudio: ProceduralAudioAsset | null;
	audioPreviewPlaying: boolean;
	audioPreviewAssetId: string | null;
	audioPreviewLoop: boolean;

	// Lightbars (Pack V3)
	lightbarIds: string[];
	selectedLightbarId: string;
	selectedLightbar: LightbarAssetDef | null;

	// Config template pools & Pack V3 settings
	civilianVariants: string[];
	pedestrianModels: string[];
	chassisIds: string[];
	liveryIds: string[];
	bayCount: number;
	experimentalComplexMeshes: boolean;
	configKeybinds: Partial<Record<KeybindActionId, string>>;
	configEventBindings: Partial<Record<SimEventId, EventBindingDef>>;
	configAiGoals: {
		police: AIGoalRuleDef[];
		pedestrian: AIGoalRuleDef[];
	};
	configPhysics: PhysicsConfigDef;
	worldBuildingModels: Record<string, string>;
	worldPropModels: NonNullable<EngineConfigAsset["world"]["propModels"]>;

	dirtyMap: boolean;
	dirtyModel: boolean;
	dirtyMaterials: boolean;
	dirtyTextures: boolean;
	dirtyAudio: boolean;
	dirtyLightbars: boolean;
	lastSavedStatus: string | null;
	validationIssues: PackValidationIssue[];
}
