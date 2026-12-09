import * as THREE from "three";
import type { SeatCapabilities, SeatPartSpec } from "@/src/assets/assetTypes.ts";
import { SimActorTypes } from "@/src/sim/simActor/SimActorTypes.ts";

export namespace SimActorUtils {
	import ActorTraits = SimActorTypes.ActorTraits;
	import FootNavState = SimActorTypes.FootNavState;
	import PedSideQuestState = SimActorTypes.PedSideQuestState;
	import OfficerSideQuestState = SimActorTypes.OfficerSideQuestState;
	import PoliceUnit = SimActorTypes.PoliceUnit;
	import OfficerActor = SimActorTypes.OfficerActor;
	import ActiveCrime = SimActorTypes.ActiveCrime;
	import AssailantActor = SimActorTypes.AssailantActor;
	import VehicleSeatState = SimActorTypes.VehicleSeatState;

	export function createActorTraits(rng: () => number, heavyBias = false): ActorTraits {
		return {
			bravery: THREE.MathUtils.clamp((heavyBias ? 0.65 : 0.2) + rng() * 0.65, 0, 1),
			curiosity: rng(),
			sociability: rng(),
			diligence: THREE.MathUtils.clamp((heavyBias ? 0.55 : 0.3) + rng() * 0.6, 0, 1),
			impatience: rng(),
		};
	}

	export function createFootNavState(pos: THREE.Vector3): FootNavState {
		return {
			path: [],
			idx: 0,
			goalX: pos.x,
			goalZ: pos.z,
			repathTimer: 0,
			stuckTimer: 0,
			avoidSign: 1,
			avoidTimer: 0,
			lastPos: pos.clone(),
		};
	}

	export function createPedSideQuestState(pos: THREE.Vector3): PedSideQuestState {
		return {
			kind: "none",
			targetPos: pos.clone(),
			lookPos: pos.clone(),
			targetEntityId: null,
			timer: 0,
			maxTimer: 0,
			cooldown: 0,
			arrived: false,
			label: "",
		};
	}

	export function createOfficerSideQuestState(pos: THREE.Vector3): OfficerSideQuestState {
		return {
			kind: "none",
			targetPos: pos.clone(),
			lookPos: pos.clone(),
			targetEntityId: null,
			timer: 0,
			cooldown: 0,
			arrived: false,
			label: "",
		};
	}

	export function resolveUnitOfficers(
		unit: PoliceUnit,
		officersById: Map<string, OfficerActor>,
	): OfficerActor[] {
		const result: OfficerActor[] = [];
		for (const oid of unit.officerRefs) {
			const off = officersById.get(oid);
			if (off) result.push(off);
		}
		return result;
	}

	export function resolveCrimePrimaryAssailant(
		crime: ActiveCrime,
		assailantsById: Map<string, AssailantActor>,
	): AssailantActor | undefined {
		if (crime.primaryAssailantId) {
			const a = assailantsById.get(crime.primaryAssailantId);
			if (a && a.alive) return a;
		}
		for (const aid of crime.assailantRefs) {
			const a = assailantsById.get(aid);
			if (a && a.alive) return a;
		}
		if (crime.primaryAssailantId) {
			const a = assailantsById.get(crime.primaryAssailantId);
			if (a) return a;
		}
		for (const aid of crime.assailantRefs) {
			const a = assailantsById.get(aid);
			if (a) return a;
		}
		return undefined;
	}

	export function getDefaultSeatCapabilities(
		role: SeatPartSpec["role"],
		slotIndex: number,
		explicit?: SeatCapabilities,
	): Required<SeatCapabilities> {
		const isDriver = role === "driver" || (slotIndex === 0 && role !== "prisoner");
		const isFront = isDriver || role === "passenger" || slotIndex <= 1;
		const isPrisonerRole = role === "prisoner";
		const isCrew = role === "crew";
		return {
			canDrive: explicit?.canDrive ?? isDriver,
			canOperateLights: explicit?.canOperateLights ?? isFront,
			canOperateSiren: explicit?.canOperateSiren ?? isFront,
			allowOfficer: explicit?.allowOfficer ?? !isPrisonerRole,
			allowPrisoner:
				explicit?.allowPrisoner ??
				(isPrisonerRole || isCrew || role === "rear_left" || role === "rear_right"),
		};
	}

	export function isSeatEmpty(seat: VehicleSeatState): boolean {
		return seat.occupantOfficerId === null && seat.occupantSuspectId === null;
	}

	export function hasActiveDriver(
		unit: PoliceUnit,
		officersById: Map<string, OfficerActor>,
	): boolean {
		for (const seat of unit.seats) {
			if (!seat.capabilities.canDrive || !seat.occupantOfficerId) continue;
			const off = officersById.get(seat.occupantOfficerId);
			if (off && off.hp > 0 && off.boardingState === "seated") return true;
		}
		return false;
	}

	export function canUnitOperateLights(
		unit: PoliceUnit,
		officersById: Map<string, OfficerActor>,
	): boolean {
		for (const seat of unit.seats) {
			if (!seat.capabilities.canOperateLights || !seat.occupantOfficerId) continue;
			const off = officersById.get(seat.occupantOfficerId);
			if (off && off.hp > 0 && off.boardingState === "seated") return true;
		}
		return false;
	}

	export function canUnitOperateSiren(
		unit: PoliceUnit,
		officersById: Map<string, OfficerActor>,
	): boolean {
		for (const seat of unit.seats) {
			if (!seat.capabilities.canOperateSiren || !seat.occupantOfficerId) continue;
			const off = officersById.get(seat.occupantOfficerId);
			if (off && off.hp > 0 && off.boardingState === "seated") return true;
		}
		return false;
	}

	export function findBestOfficerSeat(
		unit: PoliceUnit,
		preferredSlot?: number,
	): VehicleSeatState | undefined {
		if (
			preferredSlot !== undefined &&
			unit.seats[preferredSlot] &&
			unit.seats[preferredSlot].capabilities.allowOfficer &&
			isSeatEmpty(unit.seats[preferredSlot])
		) {
			return unit.seats[preferredSlot];
		}
		const driverSeat = unit.seats.find(
			(s) => s.capabilities.canDrive && s.capabilities.allowOfficer && isSeatEmpty(s),
		);
		if (driverSeat) return driverSeat;
		const frontControlSeat = unit.seats.find(
			(s) => s.capabilities.allowOfficer && s.capabilities.canOperateLights && isSeatEmpty(s),
		);
		if (frontControlSeat) return frontControlSeat;
		return unit.seats.find((s) => s.capabilities.allowOfficer && isSeatEmpty(s));
	}

	export function findBestPrisonerSeat(unit: PoliceUnit): VehicleSeatState | undefined {
		const dedicated = unit.seats.find(
			(s) => s.capabilities.allowPrisoner && s.role === "prisoner" && isSeatEmpty(s),
		);
		if (dedicated) return dedicated;
		return unit.seats.find(
			(s) => s.capabilities.allowPrisoner && !s.capabilities.canDrive && isSeatEmpty(s),
		);
	}
}
