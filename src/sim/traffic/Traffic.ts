import * as THREE from "three";
import type { AIGoalRuleDef } from "@/src/assets/assetTypes.ts";
import { TrafficTypes } from "@/src/sim/traffic/TrafficTypes.ts";
import { RoadGraphUtils } from "@/src/sim/roadGraph/RoadGraphUtils.ts";
import { HumanoidAnimUtils } from "@/src/sim/humanoidAnim/HumanoidAnimUtils.ts";
import { SimActorTypes } from "@/src/sim/simActor/SimActorTypes.ts";
import { TrafficUtils } from "@/src/sim/traffic/TrafficUtils.ts";
import { UnitStatus } from "@/src/sim/types.ts";
import { EffectUtils } from "@/src/sim/effect/EffectUtils.ts";

export namespace Traffic {
	import PedestrianGoalSpec = TrafficTypes.PedestrianGoalSpec;
	import getSurfaceHeight = RoadGraphUtils.getSurfaceHeight;
	import stepHumanoidAnim = HumanoidAnimUtils.stepHumanoidAnim;
	import beginRagdollRecoveryAnim = HumanoidAnimUtils.beginRagdollRecoveryAnim;
	import AssailantActor = SimActorTypes.AssailantActor;
	import getPedLoopCorner = TrafficUtils.getPedLoopCorner;
	import PedestrianActor = SimActorTypes.PedestrianActor;
	import stepRagdollPhysics = EffectUtils.stepRagdollPhysics;

	export const DEFAULT_PEDESTRIAN_GOALS: AIGoalRuleDef[] = [
		{ id: "RAGDOLL_INCAPACITATED", enabled: true, priority: 100 },
		{
			id: "EVADE_VEHICLE",
			enabled: true,
			priority: 90,
			params: { ttcHorizon: 1.85, detectRadius: 22, sprintSpeed: 6.4, jumpThresholdTtc: 0.95 },
		},
		{
			id: "FLEE_THREAT",
			enabled: true,
			priority: 75,
			params: { fleeRadius: 34, fleeSpeed: 5.2 },
		},
		{
			id: "AID_INJURED",
			enabled: true,
			priority: 62,
			params: { detectRadius: 18, speed: 3.1 },
		},
		{
			id: "RUBBERNECK_SCENE",
			enabled: true,
			priority: 52,
			params: { detectRadius: 26, viewDist: 9.0, duration: 7.5 },
		},
		{
			id: "AVOID_OBSTACLE",
			enabled: true,
			priority: 45,
			params: { crowdRadius: 1.65, lookahead: 2.4 },
		},
		{
			id: "CHAT_PARTNER",
			enabled: true,
			priority: 35,
			params: { radius: 3.6, duration: 6.0 },
		},
		{
			id: "VISIT_POI",
			enabled: true,
			priority: 26,
			params: { walkSpeed: 1.85, chance: 0.42 },
		},
		{
			id: "SIDEWALK_STROLL",
			enabled: true,
			priority: 20,
			params: { walkSpeed: 1.8 },
		},
	];

	export const PEDESTRIAN_GOAL_SPECS: PedestrianGoalSpec[] = [
		{
			id: "RAGDOLL_INCAPACITATED",
			predicate: (ctx) => ctx.ped.dead || ctx.ped.ragdoll.active,
			execute: (ctx) => {
				const { ped, staticBvh, surfaceSource, dt } = ctx;
				ped.activeGoal = "RAGDOLL_INCAPACITATED";
				ped.sideQuest.kind = "none";
				if (ped.ragdoll.active) {
					stepRagdollPhysics(ped.ragdoll, ped.pos, ped.rig, staticBvh, surfaceSource, dt);
				} else if (ped.dead) {
					ped.pos.y = getSurfaceHeight(ped.pos.x, ped.pos.z, surfaceSource) + 0.16;
					ped.rig.root.position.copy(ped.pos);
					ped.rig.root.rotation.set(Math.PI * 0.5, ped.yaw, 0);
					stepHumanoidAnim(ped.rig, ped.anim, "dead_flat", { snap: true, dt });
				}
				if (!ped.dead && ped.ragdoll.active) {
					ped.ragdoll.recoverTimer -= dt;
					if (ped.ragdoll.recoverTimer <= 0) {
						const prevPitch = ped.rig.root.rotation.x || Math.PI * 0.44;
						ped.ragdoll.active = false;
						ped.jumpY = 0;
						ped.jumpVelY = 0;
						ped.velX = 0;
						ped.velZ = 0;
						ped.pos.y = getSurfaceHeight(ped.pos.x, ped.pos.z, surfaceSource);
						ped.rig.root.position.copy(ped.pos);
						ped.rig.root.rotation.set(prevPitch, ped.yaw, 0);
						beginRagdollRecoveryAnim(ped.anim, prevPitch);
						stepHumanoidAnim(ped.rig, ped.anim, "ragdoll_recover", { dt });
					}
				}
				return {
					handled: true,
					stopFrame: true,
					dirX: 0,
					dirZ: 0,
					speed: 0,
					goalId: "RAGDOLL_INCAPACITATED",
				};
			},
		},
		{
			id: "EVADE_VEHICLE",
			predicate: (ctx, params) => {
				const { ped, allVehicles } = ctx;
				const detectRadius = params.detectRadius ?? 22;
				const ttcHorizon = params.ttcHorizon ?? 1.85;
				let bestTtc = Infinity;
				let evadeX = 0;
				let evadeZ = 0;

				for (let v = 0; v < allVehicles.length; v++) {
					const veh = allVehicles[v];
					if (veh.speed < 1.35) continue;
					const relX = ped.pos.x - veh.x;
					const relZ = ped.pos.z - veh.z;
					if (relX * relX + relZ * relZ > detectRadius * detectRadius) continue;

					const fwdX = Math.sin(veh.yaw);
					const fwdZ = Math.cos(veh.yaw);
					const along = relX * fwdX + relZ * fwdZ;
					if (along < -0.6) continue;

					const ttc = along / Math.max(1.0, veh.speed);
					if (ttc > ttcHorizon) continue;

					const rightX = Math.cos(veh.yaw);
					const rightZ = -Math.sin(veh.yaw);
					const sideDist = relX * rightX + relZ * rightZ;
					const clearance = veh.halfW + 1.5;
					if (Math.abs(sideDist) > clearance) continue;

					if (ttc < bestTtc) {
						bestTtc = ttc;
						const escapeSign = sideDist >= 0 ? 1 : -1;
						evadeX = rightX * escapeSign * 0.92 + fwdX * 0.35;
						evadeZ = rightZ * escapeSign * 0.92 + fwdZ * 0.35;
					}
				}

				if (bestTtc < Infinity) {
					const len = Math.hypot(evadeX, evadeZ) || 1;
					ctx.evadeVec = { dirX: evadeX / len, dirZ: evadeZ / len, bestTtc };
					return true;
				}
				return false;
			},
			execute: (ctx, params) => {
				const { ped, evadeVec } = ctx;
				const jumpThresholdTtc = params.jumpThresholdTtc ?? 0.95;
				const sprintSpeed = (params.sprintSpeed ?? 6.4) * (ped.injured ? 0.65 : 1.0);
				ped.panicTimer = Math.max(ped.panicTimer, 2.2);
				if (ped.sideQuest.kind === "chat_partner" || ped.sideQuest.kind === "visit_poi" || ped.sideQuest.kind === "rubberneck") {
					ped.sideQuest.kind = "none";
				}
				if (evadeVec && evadeVec.bestTtc < jumpThresholdTtc && ped.jumpY <= 0.02) {
					ped.jumpVelY = 4.6;
				}
				return {
					handled: true,
					dirX: evadeVec?.dirX ?? 0,
					dirZ: evadeVec?.dirZ ?? 0,
					speed: sprintSpeed,
					goalId: "EVADE_VEHICLE",
				};
			},
		},
		{
			id: "FLEE_THREAT",
			predicate: (ctx, params) => {
				const { ped, assailants } = ctx;
				const fleeRadius = params.fleeRadius ?? 34;
				let nearestThreat: AssailantActor | null = null;
				let minSq = fleeRadius * fleeRadius;
				for (let a = 0; a < assailants.length; a++) {
					const as = assailants[a];
					if (!as.alive || as.inVehicle) continue;
					const dSq = as.pos.distanceToSquared(ped.pos);
					if (dSq < minSq) {
						minSq = dSq;
						nearestThreat = as;
					}
				}
				ctx.nearestThreat = nearestThreat;
				return Boolean(nearestThreat) || ped.panicTimer > 0;
			},
			execute: (ctx, params) => {
				const { ped, nearestThreat, rng } = ctx;
				const fleeSpeed = (params.fleeSpeed ?? 5.2) * (ped.injured ? 0.58 : 1.0);
				if (ped.sideQuest.kind !== "panic_cower") {
					ped.sideQuest.kind = "none";
				}

				if (nearestThreat) {
					const dThreatSq = ped.pos.distanceToSquared(nearestThreat.pos);
					// Very low-bravery peds occasionally freeze/cower briefly when gunfire erupts close by
					if (
						ped.traits.bravery < 0.24 &&
						dThreatSq < 15 * 15 &&
						ped.sideQuest.kind !== "panic_cower" &&
						ped.sideQuest.cooldown <= 0 &&
						rng() < 0.08
					) {
						ped.sideQuest.kind = "panic_cower";
						ped.sideQuest.timer = 1.6 + rng() * 1.4;
						ped.sideQuest.cooldown = 9.0;
						ped.sideQuest.label = "Ducking from Gunfire";
					}
					if (ped.sideQuest.kind === "panic_cower" && ped.sideQuest.timer > 0) {
						return {
							handled: true,
							dirX: 0,
							dirZ: 0,
							speed: 0,
							goalId: "FLEE_THREAT",
							animOverride: "panic_cower",
							lookYaw: Math.atan2(nearestThreat.pos.x - ped.pos.x, nearestThreat.pos.z - ped.pos.z),
						};
					}

					const dx = ped.pos.x - nearestThreat.pos.x;
					const dz = ped.pos.z - nearestThreat.pos.z;
					const d = Math.hypot(dx, dz) || 1;
					const fleeDist = 28;
					const goalX = ped.pos.x + (dx / d) * fleeDist;
					const goalZ = ped.pos.z + (dz / d) * fleeDist;
					return {
						handled: true,
						dirX: dx / d,
						dirZ: dz / d,
						speed: fleeSpeed,
						goalId: "FLEE_THREAT",
						useNavPath: true,
						navGoalX: goalX,
						navGoalZ: goalZ,
						roadCostScale: 0.35,
					};
				}

				const [tx, tz] = getPedLoopCorner(ped);
				const dx = tx - ped.pos.x;
				const dz = tz - ped.pos.z;
				if (Math.hypot(dx, dz) < 1.2) {
					ped.cornerIdx = (ped.cornerIdx + (ped.dir === 1 ? 1 : 3)) % 4;
				}
				return {
					handled: true,
					dirX: dx,
					dirZ: dz,
					speed: fleeSpeed * 0.92,
					goalId: "FLEE_THREAT",
					useNavPath: true,
					navGoalX: tx,
					navGoalZ: tz,
					roadCostScale: 0.7,
				};
			},
		},
		{
			id: "AID_INJURED",
			predicate: (ctx, params) => {
				const { ped, pedestrians, pedsById } = ctx;
				if (ped.injured || ped.panicTimer > 0) return false;
				if (ped.sideQuest.kind === "aid_injured" && ped.sideQuest.targetEntityId) {
					const curVictim = pedsById.get(ped.sideQuest.targetEntityId);
					if (curVictim && !curVictim.dead && curVictim.injured && ped.sideQuest.timer > 0) {
						ctx.hurtCandidate = curVictim;
						return true;
					}
					ped.sideQuest.kind = "none";
				}
				if (ped.traits.bravery < 0.25 && ped.traits.sociability < 0.4) return false;
				if (ped.sideQuest.cooldown > 0 && ped.sideQuest.kind !== "none") return false;

				const rSq = (params.detectRadius ?? 18) ** 2;
				let best: PedestrianActor | null = null;
				let bestSq = rSq;
				for (const other of pedestrians) {
					if (other.id === ped.id || other.dead || !other.injured || other.ragdoll.active) continue;
					const dSq = ped.pos.distanceToSquared(other.pos);
					if (dSq < bestSq) {
						bestSq = dSq;
						best = other;
					}
				}
				if (best) {
					ctx.hurtCandidate = best;
					return true;
				}
				return false;
			},
			execute: (ctx, params) => {
				const { ped, hurtCandidate, dt } = ctx;
				const victim = hurtCandidate!;
				if (ped.sideQuest.kind !== "aid_injured" || ped.sideQuest.targetEntityId !== victim.id) {
					ped.sideQuest.kind = "aid_injured";
					ped.sideQuest.targetEntityId = victim.id;
					ped.sideQuest.timer = 11.0;
					ped.sideQuest.arrived = false;
					ped.sideQuest.label = `Aiding ${victim.id}`;
				}
				ped.sideQuest.targetPos.copy(victim.pos);
				ped.sideQuest.lookPos.copy(victim.pos);

				const d = ped.pos.distanceTo(victim.pos);
				if (d <= 1.65) {
					ped.sideQuest.arrived = true;
					victim.hp = Math.min(victim.maxHp, victim.hp + 9.5 * dt);
					victim.velX *= 0.6;
					victim.velZ *= 0.6;
					if (victim.hp >= victim.maxHp * 0.92) {
						victim.injured = false;
						ped.sideQuest.kind = "none";
						ped.sideQuest.cooldown = 12.0;
					}
					const lookYaw = Math.atan2(victim.pos.x - ped.pos.x, victim.pos.z - ped.pos.z);
					return {
						handled: true,
						dirX: 0,
						dirZ: 0,
						speed: 0,
						goalId: "AID_INJURED",
						lookYaw,
						animOverride: ped.sideQuest.timer > 9.5 ? "wave" : "treat_injured",
						ignorePartnerId: victim.id,
					};
				}

				return {
					handled: true,
					dirX: victim.pos.x - ped.pos.x,
					dirZ: victim.pos.z - ped.pos.z,
					speed: params.speed ?? 3.1,
					goalId: "AID_INJURED",
					useNavPath: true,
					navGoalX: victim.pos.x,
					navGoalZ: victim.pos.z,
					roadCostScale: 0.75,
					ignorePartnerId: victim.id,
				};
			},
		},
		{
			id: "RUBBERNECK_SCENE",
			predicate: (ctx, params) => {
				const { ped, persistentWrecks, units, crimes, footNav, rng } = ctx;
				if (ped.injured || ped.panicTimer > 0) return false;
				if (ped.sideQuest.kind === "rubberneck") {
					return ped.sideQuest.timer > 0;
				}
				if (ped.sideQuest.cooldown > 0 || ped.traits.curiosity < 0.42) return false;
				if (ped.sideQuest.kind !== "none" && ped.sideQuest.kind !== "visit_poi") return false;

				const r = params.detectRadius ?? 26;
				const rSq = r * r;
				let sceneX: number | null = null;
				let sceneZ: number | null = null;
				let sceneLabel = "Watching Scene";

				for (const w of persistentWrecks) {
					const dSq = (w.x - ped.pos.x) ** 2 + (w.z - ped.pos.z) ** 2;
					if (dSq < rSq && dSq > 9) {
						sceneX = w.x;
						sceneZ = w.z;
						sceneLabel = "Inspecting Wreckage";
						break;
					}
				}
				if (sceneX === null) {
					for (const u of units) {
						if (!u.lightsActive || Math.abs(u.speed) > 1.8 || u.status === UnitStatus.AtStation) continue;
						const dSq = u.pos.distanceToSquared(ped.pos);
						if (dSq < rSq && dSq > 16) {
							sceneX = u.pos.x;
							sceneZ = u.pos.z;
							sceneLabel = `Watching ${u.callsign}`;
							break;
						}
					}
				}
				if (sceneX === null) {
					for (const cr of crimes) {
						if (cr.inVehiclePursuit || cr.elapsedSec < 5) continue;
						const dSq = cr.pos.distanceToSquared(ped.pos);
						if (dSq < rSq && dSq > 25) {
							sceneX = cr.pos.x;
							sceneZ = cr.pos.z;
							sceneLabel = `Observing Case #${cr.caseNumber}`;
							break;
						}
					}
				}

				if (sceneX === null || sceneZ === null) return false;
				if (rng() > 0.25) return false;

				const viewDist = params.viewDist ?? 8.5;
				const dx = ped.pos.x - sceneX;
				const dz = ped.pos.z - sceneZ;
				const d = Math.hypot(dx, dz) || 1;
				const rawX = sceneX + (dx / d) * viewDist;
				const rawZ = sceneZ + (dz / d) * viewDist;
				const spot = footNav?.findNearestWalkablePos(rawX, rawZ, 5) ?? new THREE.Vector3(rawX, 0, rawZ);

				ped.sideQuest.kind = "rubberneck";
				ped.sideQuest.targetPos.copy(spot);
				ped.sideQuest.lookPos.set(sceneX, 0, sceneZ);
				ped.sideQuest.timer = (params.duration ?? 7.5) * (0.8 + rng() * 0.5);
				ped.sideQuest.maxTimer = ped.sideQuest.timer;
				ped.sideQuest.arrived = false;
				ped.sideQuest.label = sceneLabel;
				return true;
			},
			execute: (ctx) => {
				const { ped } = ctx;
				const d = Math.hypot(ped.sideQuest.targetPos.x - ped.pos.x, ped.sideQuest.targetPos.z - ped.pos.z);
				if (d <= 1.35 || ped.sideQuest.arrived) {
					ped.sideQuest.arrived = true;
					const lookYaw = Math.atan2(
						ped.sideQuest.lookPos.x - ped.pos.x,
						ped.sideQuest.lookPos.z - ped.pos.z,
					);
					return {
						handled: true,
						dirX: 0,
						dirZ: 0,
						speed: 0,
						goalId: "RUBBERNECK_SCENE",
						lookYaw,
						animOverride: ped.traits.curiosity > 0.72 ? "inspect_notepad" : "idle_look",
					};
				}
				return {
					handled: true,
					dirX: ped.sideQuest.targetPos.x - ped.pos.x,
					dirZ: ped.sideQuest.targetPos.z - ped.pos.z,
					speed: 2.15,
					goalId: "RUBBERNECK_SCENE",
					useNavPath: true,
					navGoalX: ped.sideQuest.targetPos.x,
					navGoalZ: ped.sideQuest.targetPos.z,
					roadCostScale: 1.0,
				};
			},
		},
		{
			id: "CHAT_PARTNER",
			predicate: (ctx, params) => {
				const { ped, pedestrians, pedsById, rng } = ctx;
				if (ped.injured || ped.panicTimer > 0) return false;
				if (ped.sideQuest.kind === "chat_partner") {
					const partner = ped.sideQuest.targetEntityId
						? pedsById.get(ped.sideQuest.targetEntityId)
						: undefined;
					if (
						partner &&
						!partner.dead &&
						partner.panicTimer <= 0 &&
						partner.sideQuest.kind === "chat_partner" &&
						ped.sideQuest.timer > 0 &&
						ped.pos.distanceToSquared(partner.pos) < 36
					) {
						return true;
					}
					ped.sideQuest.kind = "none";
					ped.sideQuest.targetEntityId = null;
					return false;
				}

				if (ped.sideQuest.cooldown > 0 || ped.traits.sociability < 0.45) return false;
				if (ped.sideQuest.kind !== "none" && ped.sideQuest.kind !== "visit_poi") return false;
				if (rng() > 0.14) return false;

				const rSq = (params.radius ?? 3.6) ** 2;
				for (const other of pedestrians) {
					if (other.id === ped.id || other.dead || other.injured || other.panicTimer > 0) continue;
					if (other.sideQuest.cooldown > 0 || other.traits.sociability < 0.35) continue;
					if (other.sideQuest.kind !== "none" && other.sideQuest.kind !== "visit_poi") continue;
					if (ped.pos.distanceToSquared(other.pos) < rSq) {
						const dur = (params.duration ?? 6.0) * (0.75 + rng() * 0.55);
						ped.sideQuest.kind = "chat_partner";
						ped.sideQuest.targetEntityId = other.id;
						ped.sideQuest.timer = dur;
						ped.sideQuest.maxTimer = dur;
						ped.sideQuest.label = `Chatting with ${other.id}`;

						other.sideQuest.kind = "chat_partner";
						other.sideQuest.targetEntityId = ped.id;
						other.sideQuest.timer = dur;
						other.sideQuest.maxTimer = dur;
						other.sideQuest.label = `Chatting with ${ped.id}`;
						return true;
					}
				}
				return false;
			},
			execute: (ctx) => {
				const { ped, pedsById } = ctx;
				const partner = ped.sideQuest.targetEntityId
					? pedsById.get(ped.sideQuest.targetEntityId)
					: undefined;
				if (!partner) {
					ped.sideQuest.kind = "none";
					return { handled: false, dirX: 0, dirZ: 0, speed: 0, goalId: "SIDEWALK_STROLL" };
				}
				const dx = partner.pos.x - ped.pos.x;
				const dz = partner.pos.z - ped.pos.z;
				const d = Math.hypot(dx, dz) || 1;
				const lookYaw = Math.atan2(dx, dz);

				if (d > 1.75) {
					return {
						handled: true,
						dirX: dx / d,
						dirZ: dz / d,
						speed: 1.5,
						goalId: "CHAT_PARTNER",
						ignorePartnerId: partner.id,
					};
				}
				const isSpeaker =
					Math.floor((ped.sideQuest.timer * 1.1 + (ped.id < partner.id ? 0 : 1))) % 2 === 0;
				return {
					handled: true,
					dirX: 0,
					dirZ: 0,
					speed: 0,
					goalId: "CHAT_PARTNER",
					lookYaw,
					animOverride: isSpeaker ? "talk_gesture" : "idle_look",
					ignorePartnerId: partner.id,
				};
			},
		},
		{
			id: "VISIT_POI",
			predicate: (ctx, params) => {
				const { ped, footNav, rng } = ctx;
				if (ped.injured || !footNav || footNav.pois.length === 0) return false;
				if (ped.sideQuest.kind === "visit_poi") {
					return ped.sideQuest.timer > 0;
				}
				if (ped.sideQuest.cooldown > 0 || ped.sideQuest.kind !== "none") return false;
				const chance = params.chance ?? 0.42;
				if (rng() > chance * 0.08) return false;

				// Pick a reasonably close or district POI
				let pick = footNav.pois[Math.floor(rng() * footNav.pois.length)];
				const nearby = footNav.pois.filter(
					(p) => (p.x - ped.pos.x) ** 2 + (p.z - ped.pos.z) ** 2 < 95 * 95,
				);
				if (nearby.length > 0) {
					pick = nearby[Math.floor(rng() * nearby.length)];
				}
				ped.sideQuest.kind = "visit_poi";
				ped.sideQuest.targetPos.set(pick.x, 0, pick.z);
				ped.sideQuest.lookPos.set(pick.lookX, 0, pick.lookZ);
				ped.sideQuest.targetEntityId = pick.id;
				ped.sideQuest.timer = 26.0;
				ped.sideQuest.arrived = false;
				ped.sideQuest.label = pick.label;
				return true;
			},
			execute: (ctx, params) => {
				const { ped } = ctx;
				const dist = Math.hypot(
					ped.sideQuest.targetPos.x - ped.pos.x,
					ped.sideQuest.targetPos.z - ped.pos.z,
				);
				if (dist <= 1.25 || ped.sideQuest.arrived) {
					if (!ped.sideQuest.arrived) {
						ped.sideQuest.arrived = true;
						ped.sideQuest.timer = Math.min(ped.sideQuest.timer, 4.2);
					}
					const lookYaw = Math.atan2(
						ped.sideQuest.lookPos.x - ped.pos.x,
						ped.sideQuest.lookPos.z - ped.pos.z,
					);
					return {
						handled: true,
						dirX: 0,
						dirZ: 0,
						speed: 0,
						goalId: "VISIT_POI",
						lookYaw,
						animOverride: "idle_look",
					};
				}
				return {
					handled: true,
					dirX: ped.sideQuest.targetPos.x - ped.pos.x,
					dirZ: ped.sideQuest.targetPos.z - ped.pos.z,
					speed: params.walkSpeed ?? 1.85,
					goalId: "VISIT_POI",
					useNavPath: true,
					navGoalX: ped.sideQuest.targetPos.x,
					navGoalZ: ped.sideQuest.targetPos.z,
					roadCostScale: 1.0,
				};
			},
		},
		{
			id: "SIDEWALK_STROLL",
			predicate: () => true,
			execute: (ctx, params) => {
				const { ped } = ctx;
				const walkSpeed = (params.walkSpeed ?? 1.8) * (ped.injured ? 0.52 : 1.0);
				const [tx, tz] = getPedLoopCorner(ped);
				const dx = tx - ped.pos.x;
				const dz = tz - ped.pos.z;
				const dist = Math.hypot(dx, dz);
				if (dist < 1.15) {
					ped.cornerIdx = (ped.cornerIdx + (ped.dir === 1 ? 1 : 3)) % 4;
				}
				const [nextTx, nextTz] = getPedLoopCorner(ped);
				return {
					handled: true,
					dirX: nextTx - ped.pos.x,
					dirZ: nextTz - ped.pos.z,
					speed: walkSpeed,
					goalId: "SIDEWALK_STROLL",
					useNavPath: true,
					navGoalX: nextTx,
					navGoalZ: nextTz,
					roadCostScale: 1.0,
				};
			},
		},
	];

	export const PEDESTRIAN_GOAL_MAP = new Map(PEDESTRIAN_GOAL_SPECS.map((s) => [s.id, s]));
}
