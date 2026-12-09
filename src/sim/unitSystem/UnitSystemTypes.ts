import type { PoliceUnitGoalId } from "../types";
import { SimActorTypes } from "@/src/sim/simActor/SimActorTypes.ts";

export namespace UnitSystemTypes {
	import PoliceUnit = SimActorTypes.PoliceUnit;
	import OfficerActor = SimActorTypes.OfficerActor;
	import ActiveCrime = SimActorTypes.ActiveCrime;
	import AssailantActor = SimActorTypes.AssailantActor;

	export interface PoliceGoalEvalContext {
		unit: PoliceUnit;
		crew: OfficerActor[];
		livingCrew: OfficerActor[];
		crime: ActiveCrime | undefined;
		primarySuspect: AssailantActor | undefined;
		suspectAlive: boolean;
		anyActiveThreat: boolean;
		anyFleeing: boolean;
		allDead: boolean;
		anyUnseatedLiving: boolean;
		anyExitingPrecinct: boolean;
		anyEnteringPrecinct: boolean;
		anyInPrecinctLiving: boolean;
		allLivingInPrecinct: boolean;
		arrivedAtBay: boolean;
		onApron: boolean;
		hasSeatedPrisoner: boolean;
		hasCuffedPrisoner: boolean;
		hasDriverOrCandidate: boolean;
		shouldSearchArea: boolean;
		shouldInvestigateScene: boolean;
	}

	export interface PoliceGoalSpec {
		id: string;
		defaultPriority: number;
		predicate: (ctx: PoliceGoalEvalContext, params: Record<string, number>) => boolean;
		resolve: (
			ctx: PoliceGoalEvalContext,
			params: Record<string, number>,
		) => { goal: PoliceUnitGoalId; reason: string };
	}
}
