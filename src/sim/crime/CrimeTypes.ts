import type { SceneWorldHierarchy } from "@/src/sim/sceneHierarchy/SceneWorldHierarchy.ts";
import type { TownRoadGraph } from "@/src/sim/roadGraph/TownRoadGraph.ts";
import type { StaticObstacleBVH } from "@/src/sim/bvh/StaticObstacleBVH.ts";
import type { AssetIssue, CustomMapAsset, EngineConfigAsset, LoadedJsonAssets } from "@/src/assets/assetTypes.ts";
import type { TextureRegistry } from "@/src/assets/textureRegistry.ts";
import type { DrivingMode, WeatherCondition } from "@/src/sim/types.ts";
import type { JsonAudioSynth } from "@/src/assets/jsonAudioSynth.ts";
import type { FootNavGrid } from "@/src/sim/footNav/FootNavGrid.ts";
import type { CombatSystem } from "@/src/sim/combat/CombatSystem.ts";
import { SimActorTypes } from "@/src/sim/simActor/SimActorTypes.ts";
import { DrivingAvoidanceTypes } from "@/src/sim/drivingAvoidance/DrivingAvoidanceTypes.ts";
import type { SimVfxManager } from "@/src/sim/effect/SimVfxManager.ts";

export namespace CrimeTypes {
	import ActiveCrime = SimActorTypes.ActiveCrime;
	import PoliceUnit = SimActorTypes.PoliceUnit;
	import OfficerActor = SimActorTypes.OfficerActor;
	import AssailantActor = SimActorTypes.AssailantActor;
	import CivilianVehicle = SimActorTypes.CivilianVehicle;
	import PedestrianActor = SimActorTypes.PedestrianActor;
	import AvoidanceVehicleProxy = DrivingAvoidanceTypes.AvoidanceVehicleProxy;
	import NailMatActor = SimActorTypes.NailMatActor;
	import PersistentWreck = SimActorTypes.PersistentWreck;
	import PersistentCorpse = SimActorTypes.PersistentCorpse;

	export interface SpawnCrimeParams {
		forcePursuit: boolean;
		crimes: ActiveCrime[];
		crimeCounter: number;
		units: PoliceUnit[];
		officersById: Map<string, OfficerActor>;
		assailants: AssailantActor[];
		civilianCars?: CivilianVehicle[];
		pedestrians?: PedestrianActor[];
		hierarchy: SceneWorldHierarchy;
		roadGraph: TownRoadGraph;
		staticBvh: StaticObstacleBVH;
		config: EngineConfigAsset;
		assets: LoadedJsonAssets;
		textures: TextureRegistry;
		drivingMode: DrivingMode;
		audio: JsonAudioSynth | null;
		rng: () => number;
		map?: CustomMapAsset;
		onAssetIssue?: (issue: AssetIssue) => void;
	}

	export interface PromoteCivilianPursuitParams {
		civilian: CivilianVehicle;
		civilianCars: CivilianVehicle[];
		crimeCounter: number;
		crimes: ActiveCrime[];
		units: PoliceUnit[];
		officersById: Map<string, OfficerActor>;
		assailants: AssailantActor[];
		hierarchy: SceneWorldHierarchy;
		roadGraph: TownRoadGraph;
		staticBvh: StaticObstacleBVH;
		config: EngineConfigAsset;
		assets: LoadedJsonAssets;
		textures: TextureRegistry;
		drivingMode: DrivingMode;
		audio: JsonAudioSynth | null;
		rng: () => number;
		reason: string;
		map?: CustomMapAsset;
		onAssetIssue?: (issue: AssetIssue) => void;
		initiallySpotted?: boolean;
	}

	export interface UpdateCrimesParams {
		crimes: ActiveCrime[];
		units: PoliceUnit[];
		officers: OfficerActor[];
		officersById: Map<string, OfficerActor>;
		assailants: AssailantActor[];
		assailantsById: Map<string, AssailantActor>;
		pedestrians: PedestrianActor[];
		allVehicles: AvoidanceVehicleProxy[];
		nailMats: NailMatActor[];
		persistentWrecks?: PersistentWreck[];
		persistentCorpses?: PersistentCorpse[];
		hierarchy: SceneWorldHierarchy;
		roadGraph: TownRoadGraph;
		staticBvh: StaticObstacleBVH;
		footNav?: FootNavGrid | null;
		config: EngineConfigAsset;
		combat: CombatSystem;
		vfx: SimVfxManager;
		audio: JsonAudioSynth | null;
		weather: WeatherCondition;
		cowardiceLevel: number;
		simTime: number;
		rng: () => number;
		map?: CustomMapAsset;
		onCrimeCleared: () => void;
	}
}
