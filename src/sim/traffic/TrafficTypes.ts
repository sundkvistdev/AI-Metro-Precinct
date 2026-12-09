import { SimActorTypes } from "@/src/sim/simActor/SimActorTypes.ts";
import { DrivingAvoidanceTypes } from "@/src/sim/drivingAvoidance/DrivingAvoidanceTypes.ts";
import type { StaticObstacleBVH } from "@/src/sim/bvh/StaticObstacleBVH.ts";
import type { CustomMapAsset } from "@/src/assets/assetTypes.ts";
import { RoadGraphTypes } from "@/src/sim/roadGraph/RoadGraphTypes.ts";
import type { FootNavGrid } from "@/src/sim/footNav/FootNavGrid.ts";
import { HumanoidAnimTypes } from "@/src/sim/humanoidAnim/HumanoidAnimTypes.ts";

export namespace TrafficTypes {
	import PedestrianActor = SimActorTypes.PedestrianActor;
	import AvoidanceVehicleProxy = DrivingAvoidanceTypes.AvoidanceVehicleProxy;
	import AssailantActor = SimActorTypes.AssailantActor;
	import ActiveCrime = SimActorTypes.ActiveCrime;
	import PoliceUnit = SimActorTypes.PoliceUnit;
	import PersistentWreck = SimActorTypes.PersistentWreck;
	import WorldConfig = RoadGraphTypes.WorldConfig;
	import HumanoidAnimMode = HumanoidAnimTypes.HumanoidAnimMode;

	export interface PedGoalEvalContext {
		ped: PedestrianActor;
		pedsById: Map<string, PedestrianActor>;
		pedestrians: PedestrianActor[];
		allVehicles: AvoidanceVehicleProxy[];
		assailants: AssailantActor[];
		crimes: ActiveCrime[];
		units: PoliceUnit[];
		persistentWrecks: PersistentWreck[];
		staticBvh: StaticObstacleBVH;
		surfaceSource: CustomMapAsset | WorldConfig;
		footNav: FootNavGrid | null;
		rng: () => number;
		dt: number;
		nearestThreat: AssailantActor | null;
		evadeVec: { dirX: number; dirZ: number; bestTtc: number } | null;
		hurtCandidate: PedestrianActor | null;
	}

	export interface PedGoalAction {
		handled: boolean;
		stopFrame?: boolean;
		dirX: number;
		dirZ: number;
		speed: number;
		goalId: string;
		useNavPath?: boolean;
		navGoalX?: number;
		navGoalZ?: number;
		roadCostScale?: number;
		lookYaw?: number;
		animOverride?: HumanoidAnimMode;
		upperMode?: HumanoidAnimMode | null;
		upperWeight?: number;
		ignorePartnerId?: string | null;
	}

	export interface PedestrianGoalSpec {
		id: string;
		predicate: (ctx: PedGoalEvalContext, params: Record<string, number>) => boolean;
		execute: (ctx: PedGoalEvalContext, params: Record<string, number>) => PedGoalAction;
	}
}
