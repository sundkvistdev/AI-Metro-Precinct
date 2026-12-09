import { UnitSystemTypes } from "@/src/sim/unitSystem/UnitSystemTypes.ts";
import { UnitStatus } from "@/src/sim/types.ts";
import PoliceGoalSpec = UnitSystemTypes.PoliceGoalSpec;

export const POLICE_GOAL_SPECS: PoliceGoalSpec[] = [
	{
		id: "AWAIT_TOW",
		defaultPriority: 100,
		predicate: (ctx) => ctx.unit.immobilized || ctx.allDead,
		resolve: (ctx) => {
			if (ctx.unit.immobilized && !ctx.unit.mounted && ctx.anyFleeing && !ctx.hasCuffedPrisoner) {
				return {
					goal: "RETREAT_TO_STATION",
					reason: "Vehicle disabled — fleeing officers retreating to precinct on foot",
				};
			}
			if (
				ctx.unit.immobilized &&
				!ctx.unit.mounted &&
				ctx.crime &&
				ctx.suspectAlive &&
				!ctx.crime.inVehiclePursuit &&
				ctx.crew.some((o) => o.hp > 0 && o.cowardiceState !== "fleeing")
			) {
				return {
					goal: "ENGAGE_ON_FOOT",
					reason: `Vehicle disabled — engaging Case #${ctx.crime.caseNumber} on foot`,
				};
			}
			return {
				goal: "IMMOBILIZED_HOLD",
				reason: ctx.allDead
					? "Crew incapacitated — unit out of service"
					: "Vehicle disabled / awaiting recovery",
			};
		},
	},
	{
		id: "RETREAT_TO_PRECINCT",
		defaultPriority: 90,
		predicate: (ctx) =>
			!ctx.hasCuffedPrisoner &&
			(((ctx.anyFleeing || Boolean(ctx.unit.retreatingToStation)) &&
					ctx.unit.status !== UnitStatus.AtStation) ||
				(ctx.unit.status === UnitStatus.Retreating &&
					ctx.livingCrew.some((o) => o.cowardiceState === "fleeing" || o.morale < 58))),
		resolve: (ctx) =>
			!ctx.unit.mounted || ctx.anyUnseatedLiving
				? {
					goal: "MOUNT_CREW",
					reason: "Squad retreating — waiting for officers to board",
				}
				: {
					goal: "RETREAT_TO_STATION",
					reason: "Squad morale broken — retreating to station",
				},
	},
	{
		id: "DEPLOY_NAIL_MAT",
		defaultPriority: 85,
		predicate: (ctx) =>
			ctx.unit.pursuitRole === "nail_mat" &&
			Boolean(ctx.crime && ctx.suspectAlive && ctx.crime.inVehiclePursuit) &&
			ctx.unit.status === UnitStatus.DeployingSpikes,
		resolve: (ctx) => ({
			goal: "DEPLOY_SPIKES",
			reason: `Staging spike strip ahead of Case #${ctx.crime!.caseNumber}`,
		}),
	},
	{
		id: "ESCORT_PRISONER",
		defaultPriority: 84,
		predicate: (ctx) => ctx.hasCuffedPrisoner && (!ctx.anyActiveThreat || ctx.onApron),
		resolve: () => ({
			goal: "ESCORT_PRISONER",
			reason: "Escorting handcuffed suspect to cruiser / precinct",
		}),
	},
	{
		id: "TRANSPORT_PRISONER",
		defaultPriority: 82,
		predicate: (ctx) => ctx.hasSeatedPrisoner,
		resolve: (ctx) =>
			!ctx.unit.mounted || ctx.anyUnseatedLiving
				? {
					goal: "MOUNT_CREW",
					reason: "Prisoner secured in rear — mounting cruiser for transport",
				}
				: {
					goal: "TRANSPORT_PRISONER",
					reason: ctx.arrivedAtBay
						? "At precinct — booking prisoner inside"
						: "Transporting prisoner in rear compartment to precinct",
				},
	},
	{
		id: "DISMOUNT_COMBAT",
		defaultPriority: 75,
		predicate: (ctx, params) => {
			if (!ctx.crime || !ctx.suspectAlive || ctx.crime.inVehiclePursuit) return false;
			if (ctx.shouldSearchArea) return false;
			const dismountDist = params.dismountDist ?? 22.0;
			const targetRef =
				ctx.crime.hasLineOfSight && ctx.primarySuspect
					? ctx.primarySuspect.pos
					: ctx.crime.everSpotted
						? ctx.crime.predictedPos
						: ctx.crime.reportedPos;
			if (
				!ctx.unit.mounted &&
				!ctx.anyExitingPrecinct &&
				ctx.unit.status !== UnitStatus.Mounting &&
				!ctx.anyInPrecinctLiving
			) {
				if (!ctx.unit.immobilized) {
					const dSq = ctx.unit.pos.distanceToSquared(targetRef);
					if ((!ctx.crime.hasLineOfSight && dSq > 54 * 54) || dSq > 68 * 68) {
						return false;
					}
				}
				return true;
			}
			return (
				ctx.unit.mounted &&
				(ctx.unit.status === UnitStatus.Pursuing || ctx.unit.status === UnitStatus.Responding) &&
				Boolean(ctx.primarySuspect) &&
				ctx.unit.pos.distanceToSquared(targetRef) < dismountDist * dismountDist
			);
		},
		resolve: (ctx) => ({
			goal:
				ctx.primarySuspect &&
				(ctx.primarySuspect.custodyState === "surrendering" ||
					ctx.primarySuspect.arsenal === "unarmed" ||
					((ctx.primarySuspect.arsenal === "knife" || ctx.primarySuspect.arsenal === "bat") &&
						ctx.primarySuspect.hp < 52))
					? "ARREST_SUSPECT"
					: "ENGAGE_ON_FOOT",
			reason:
				ctx.primarySuspect?.custodyState === "surrendering" ||
				ctx.primarySuspect?.arsenal === "unarmed"
					? `Moving to arrest suspect (Case #${ctx.crime!.caseNumber})`
					: ctx.unit.status === UnitStatus.Pursuing
						? `Suspect bailed out — dismounting (Case #${ctx.crime!.caseNumber})`
						: `Engaging suspect on foot (Case #${ctx.crime!.caseNumber})`,
		}),
	},
	{
		id: "PURSUE_INTERCEPT",
		defaultPriority: 70,
		predicate: (ctx) => Boolean(ctx.crime && ctx.suspectAlive && ctx.crime.inVehiclePursuit),
		resolve: (ctx) =>
			!ctx.unit.mounted || ctx.anyUnseatedLiving
				? {
					goal: "MOUNT_CREW",
					reason: ctx.anyExitingPrecinct
						? `Waiting for crew from precinct (Case #${ctx.crime!.caseNumber})`
						: `Mounting crew for pursuit (Case #${ctx.crime!.caseNumber})`,
				}
				: {
					goal: "PURSUE_VEHICLE",
					reason: `Intercepting getaway vehicle (Case #${ctx.crime!.caseNumber})`,
				},
	},
	{
		id: "RESPOND_TO_CALL",
		defaultPriority: 65,
		predicate: (ctx) => Boolean(ctx.crime && ctx.suspectAlive && !ctx.shouldSearchArea),
		resolve: (ctx) =>
			!ctx.unit.mounted || ctx.anyUnseatedLiving
				? {
					goal: "MOUNT_CREW",
					reason: ctx.anyExitingPrecinct
						? `Waiting for crew from precinct (Case #${ctx.crime!.caseNumber})`
						: `Mounting crew to respond (Case #${ctx.crime!.caseNumber})`,
				}
				: {
					goal: "RESPOND_TO_CALL",
					reason: `Responding to Case #${ctx.crime!.caseNumber}`,
				},
	},
	{
		id: "SEARCH_AREA",
		defaultPriority: 60,
		predicate: (ctx) => ctx.shouldSearchArea,
		resolve: (ctx) => ({
			goal: "SEARCH_AREA",
			reason: `Searching last known area on foot (Case #${ctx.crime!.caseNumber})`,
		}),
	},
	{
		id: "INVESTIGATE_SCENE",
		defaultPriority: 55,
		predicate: (ctx) =>
			ctx.shouldInvestigateScene &&
			!ctx.anyActiveThreat &&
			!ctx.hasCuffedPrisoner &&
			!ctx.hasSeatedPrisoner &&
			ctx.unit.status !== UnitStatus.AtStation &&
			ctx.unit.status !== UnitStatus.Mounting,
		resolve: () => ({
			goal: "INVESTIGATE_SCENE",
			reason: "Sweeping & investigating cleared incident scene",
		}),
	},
	{
		id: "BOARD_CRUISER",
		defaultPriority: 50,
		predicate: (ctx) =>
			ctx.hasDriverOrCandidate &&
			!ctx.unit.immobilized &&
			(!ctx.unit.mounted || ctx.anyUnseatedLiving) &&
			(ctx.unit.status === UnitStatus.Mounting ||
				((ctx.unit.dismountCooldown ?? 0) <= 0 &&
					(ctx.unit.sceneSecureTimer ?? 0) <= 0 &&
					(ctx.unit.patrolPauseTimer ?? 0) <= 0)) &&
			!ctx.unit.freeRoam &&
			ctx.unit.status !== UnitStatus.AtStation &&
			!ctx.anyEnteringPrecinct &&
			!ctx.allLivingInPrecinct,
		resolve: () => ({
			goal: "MOUNT_CREW",
			reason: "Scene clear — remounting cruiser",
		}),
	},
	{
		id: "MANUAL_FOOT_PATROL",
		defaultPriority: 40,
		predicate: (ctx) =>
			!ctx.unit.mounted &&
			(ctx.unit.freeRoam || (ctx.unit.sceneSecureTimer ?? 0) > 0 || (ctx.unit.patrolPauseTimer ?? 0) > 0) &&
			ctx.unit.status !== UnitStatus.AtStation &&
			ctx.unit.status !== UnitStatus.Mounting &&
			!ctx.anyEnteringPrecinct,
		resolve: (ctx) => ({
			goal: "MANUAL_FOOT_PATROL",
			reason:
				(ctx.unit.sceneSecureTimer ?? 0) > 0
					? "Securing scene & checking civilians on foot"
					: (ctx.unit.patrolPauseTimer ?? 0) > 0
						? "Neighborhood foot patrol"
						: "On foot patrol near cruiser",
		}),
	},
	{
		id: "PATROL_STREETS",
		defaultPriority: 25,
		predicate: (ctx) =>
			!ctx.unit.isHeavyUnit &&
			ctx.unit.vehicleClass === 0 &&
			(ctx.unit.patrolTimer ?? 0) > 0 &&
			ctx.unit.status !== UnitStatus.AtStation,
		resolve: (ctx) =>
			!ctx.unit.mounted || ctx.anyUnseatedLiving
				? {
					goal: "MOUNT_CREW",
					reason: ctx.anyExitingPrecinct
						? "Crew exiting precinct for city patrol"
						: "Mounting cruiser for city patrol",
				}
				: {
					goal: "PATROL_STREETS",
					reason: "On routine precinct sector patrol",
				},
	},
	{
		id: "RETURN_TO_PRECINCT",
		defaultPriority: 20,
		predicate: (ctx) =>
			ctx.unit.status !== UnitStatus.AtStation &&
			!ctx.arrivedAtBay &&
			!ctx.anyEnteringPrecinct &&
			!ctx.allLivingInPrecinct,
		resolve: (ctx) =>
			!ctx.unit.mounted || ctx.anyUnseatedLiving
				? {
					goal: "MOUNT_CREW",
					reason: "Remounting before return to precinct",
				}
				: {
					goal: "RETURN_TO_STATION",
					reason: "Code 4 — returning to precinct bay",
				},
	},
	{
		id: "PARKED_STANDBY",
		defaultPriority: 10,
		predicate: () => true,
		resolve: (ctx) => ({
			goal: "STATION_STANDBY",
			reason: ctx.anyEnteringPrecinct
				? "Parked at bay — crew walking into precinct"
				: "Parked & on standby at precinct",
		}),
	},
];

export const POLICE_GOAL_MAP = new Map(POLICE_GOAL_SPECS.map((s) => [s.id, s]));
