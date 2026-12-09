import * as THREE from "three";
import type { SceneWorldHierarchy } from "@/src/sim/sceneHierarchy/SceneWorldHierarchy.ts";
import type { TownRoadGraph } from "@/src/sim/roadGraph/TownRoadGraph.ts";
import type { AssetIssue, CustomMapAsset, EngineConfigAsset, LoadedJsonAssets } from "@/src/assets/assetTypes.ts";
import type { TextureRegistry } from "@/src/assets/textureRegistry.ts";
import { VehicleUtils } from "@/src/sim/vehicle/VehicleUtils.ts";
import type { StaticObstacleBVH } from "@/src/sim/bvh/StaticObstacleBVH.ts";
import { EffectUtils } from "@/src/sim/effect/EffectUtils.ts";
import type { SimVfxManager } from "@/src/sim/effect/SimVfxManager.ts";
import { WeatherCondition } from "@/src/sim/types.ts";
import type { FootNavGrid } from "@/src/sim/footNav/FootNavGrid.ts";
import { RoadGraphTypes } from "@/src/sim/roadGraph/RoadGraphTypes.ts";
import { DrivingAvoidanceTypes } from "../drivingAvoidance/DrivingAvoidanceTypes";
import { DrivingAvoidanceUtils } from "../drivingAvoidance/DrivingAvoidanceUtils";
import { FootNavTypes } from "../footNav/FootNavTypes";
import { FootNavUtils } from "../footNav/FootNavUtils";
import { HumanoidAnimTypes } from "../humanoidAnim/HumanoidAnimTypes";
import { HumanoidAnimUtils } from "../humanoidAnim/HumanoidAnimUtils";
import { NailMatUtils } from "../nailMat/NailMatUtils";
import { RoadGraphUtils } from "../roadGraph/RoadGraphUtils";
import { SimActorTypes } from "../simActor/SimActorTypes";
import { SimActorUtils } from "../simActor/SimActorUtils";
import { Traffic } from "./Traffic";
import { TrafficTypes } from "./TrafficTypes";

export namespace TrafficUtils {
	import WorldConfig = RoadGraphTypes.WorldConfig;
	import CivilianVehicle = SimActorTypes.CivilianVehicle;
	import getSurfaceHeight = RoadGraphUtils.getSurfaceHeight;
	import PedestrianActor = SimActorTypes.PedestrianActor;
	import createHumanoidAnimState = HumanoidAnimUtils.createHumanoidAnimState;
	import createActorTraits = SimActorUtils.createActorTraits;
	import createFootNavState = SimActorUtils.createFootNavState;
	import createPedSideQuestState = SimActorUtils.createPedSideQuestState;
	import PoliceUnit = SimActorTypes.PoliceUnit;
	import AvoidanceVehicleProxy = DrivingAvoidanceTypes.AvoidanceVehicleProxy;
	import NailMatActor = SimActorTypes.NailMatActor;
	import isPointNearArmedNailMat = NailMatUtils.isPointNearArmedNailMat;
	import computeAvoidanceSteerAndSpeed = DrivingAvoidanceUtils.computeAvoidanceSteerAndSpeed;
	import ImpatienceReverseState = DrivingAvoidanceTypes.ImpatienceReverseState;
	import updateImpatienceAndReverse = DrivingAvoidanceUtils.updateImpatienceAndReverse;
	import OfficerActor = SimActorTypes.OfficerActor;
	import AssailantActor = SimActorTypes.AssailantActor;
	import ActiveCrime = SimActorTypes.ActiveCrime;
	import PersistentWreck = SimActorTypes.PersistentWreck;
	import DEFAULT_PEDESTRIAN_GOALS = Traffic.DEFAULT_PEDESTRIAN_GOALS;
	import FootSteeringHumanProxy = FootNavTypes.FootSteeringHumanProxy;
	import PedGoalEvalContext = TrafficTypes.PedGoalEvalContext;
	import PedGoalAction = TrafficTypes.PedGoalAction;
	import PEDESTRIAN_GOAL_MAP = Traffic.PEDESTRIAN_GOAL_MAP;
	import computeFootSteeringAndAvoidance = FootNavUtils.computeFootSteeringAndAvoidance;
	import resolveHumanoidWithVehiclesAndEnv = FootNavUtils.resolveHumanoidWithVehiclesAndEnv;
	import HumanoidAnimMode = HumanoidAnimTypes.HumanoidAnimMode;
	import stepHumanoidAnim = HumanoidAnimUtils.stepHumanoidAnim;
	import createCivilianCar = VehicleUtils.createCivilianCar;
	import createVehicleDynState = VehicleUtils.createVehicleDynState;
	import createHumanoid = VehicleUtils.createHumanoid;
	import createRagdollState = EffectUtils.createRagdollState;
	import normalizeAngle = VehicleUtils.normalizeAngle;
	import stepVehicleDynamics = VehicleUtils.stepVehicleDynamics;
	import applyVehicleWheelVisuals = VehicleUtils.applyVehicleWheelVisuals;

	export function spawnCivilianTraffic(
		hierarchy: SceneWorldHierarchy,
		world: WorldConfig,
		roadGraph: TownRoadGraph,
		assets: LoadedJsonAssets,
		textures: TextureRegistry,
		onAssetIssue?: (issue: AssetIssue) => void,
		countScale = 1.0,
		map?: CustomMapAsset,
	): CivilianVehicle[] {
		const civilianCars: CivilianVehicle[] = [];
		if (roadGraph.nodes.length === 0) return civilianCars;

		const baseTraffic = map?.trafficCount ?? world.trafficCount;
		const count = Math.max(0, Math.round(baseTraffic * countScale));
		const variants = world.civilianVariants;
		const colors = world.civilianColors.map((c) => parseInt(c.replace("#", ""), 16));
		const laneOffset = roadGraph.laneOffset;
		const surface = map ?? world;

		for (let i = 0; i < count; i++) {
			const variant = variants[i % variants.length] ?? "sedan";
			const colorHex = colors[i % colors.length] ?? 0x94a3b8;
			const rig = createCivilianCar(variant, colorHex, assets, textures, onAssetIssue);
			const startNode = roadGraph.nodes[(i * 3) % roadGraph.nodes.length];
			const nextNodeId =
				startNode.neighbors.length > 0
					? startNode.neighbors[i % startNode.neighbors.length]
					: startNode.id;
			const nextNode = roadGraph.getNodeById(nextNodeId) ?? startNode;

			const t = 0.25 + ((i * 19) % 50) / 100;
			const sampled = roadGraph.sampleDirectedEdge(startNode, nextNode, t);
			const ux = sampled.tx;
			const uz = sampled.tz;
			const carLane = roadGraph.getEdgeLaneOffset(startNode.id, nextNode.id, false, i);
			const rx = -uz * carLane;
			const rz = ux * carLane;

			const px = sampled.x + rx;
			const pz = sampled.z + rz;
			const pos = new THREE.Vector3(px, getSurfaceHeight(px, pz, surface, sampled.y), pz);
			const yaw = Math.atan2(ux, uz);
			const initSpeed = 7.5 + (i % 4) * 1.1;
			const dyn = createVehicleDynState();
			dyn.vx = ux * initSpeed;
			dyn.vz = uz * initSpeed;

			rig.root.position.copy(pos);
			rig.root.rotation.y = yaw;
			hierarchy.addEntity(rig.root);

			const reachable = roadGraph
				.getReachableNodeIds(startNode.id)
				.filter((id) => id !== startNode.id && id !== nextNode.id);
			const destNodeId =
				reachable.length > 0 ? reachable[(i * 7 + 3) % reachable.length] : nextNode.id;
			const plannedNodes =
				destNodeId !== nextNode.id ? roadGraph.findNodePath(nextNode.id, destNodeId) : [];
			const routeQueue = plannedNodes.slice(1).map((n) => n.id);

			const laneIdx = i % 2;
			const initEdgeInfo = roadGraph.getEdgeLaneInfo(startNode.id, nextNode.id, laneIdx);
			const carMass = variant === "van" ? 1.45 : variant === "taxi" ? 1.2 : 1.12;

			civilianCars.push({
				id: `civ-${i}`,
				rig,
				pos,
				yaw,
				speed: initSpeed,
				dyn,
				maxSpeed: 8.5 + (i % 4) * 1.2,
				currentNodeId: startNode.id,
				nextNodeId: nextNode.id,
				prevNodeId: startNode.id,
				routeQueue,
				destinationNodeId: destNodeId,
				junctionPauseTimer: 0,
				junctionWaitNodeId: undefined,
				turnApex: null,
				laneIndex: laneIdx,
				laneLateralPos: initEdgeInfo.laneOffset,
				laneChangeCooldown: 0,
				mass: carMass,
				lateralYield: 0,
				stunTimer: 0,
				impatience: 0,
				patienceRate: 0.14 + (i % 5) * 0.055,
				stuckTimer: 0,
				reverseTimer: 0,
				reverseSteerDir: i % 2 === 0 ? 1 : -1,
				stallCount: 0,
				immobilized: false,
				immobilizeTilt: 0,
				damageSmokeTimer: 0,
				smokeAccum: 0,
			});
		}

		return civilianCars;
	}

	export function spawnPedestrians(
		hierarchy: SceneWorldHierarchy,
		map: CustomMapAsset,
		world: WorldConfig,
		staticBvh: StaticObstacleBVH,
		assets: LoadedJsonAssets,
		textures: TextureRegistry,
		rng: () => number,
		onAssetIssue?: (issue: AssetIssue) => void,
		countScale = 1.0,
	): PedestrianActor[] {
		const pedestrians: PedestrianActor[] = [];
		const basePeds = map.pedestrianCount ?? world.pedestrianCount;
		const count = Math.max(0, Math.round(basePeds * countScale));
		const shirtColors = world.pedestrianShirtColors.map((c) => parseInt(c.replace("#", ""), 16));
		const loops =
			map.pedLoops.length > 0
				? map.pedLoops
				: [
					{
						cx: 0,
						cz: 0,
						halfW: Math.max(18, map.bounds.halfSize * 0.2),
						halfD: Math.max(18, map.bounds.halfSize * 0.2),
					},
				];

		const pedPool =
			world.pedestrianModels && world.pedestrianModels.length > 0
				? world.pedestrianModels
				: ["pedestrian_humanoid"];

		for (let i = 0; i < count; i++) {
			const loop = loops[i % loops.length];
			const cornerIdx = i % 4;
			const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;

			const corners = [
				[loop.cx - loop.halfW, loop.cz - loop.halfD],
				[loop.cx + loop.halfW, loop.cz - loop.halfD],
				[loop.cx + loop.halfW, loop.cz + loop.halfD],
				[loop.cx - loop.halfW, loop.cz + loop.halfD],
			];
			const [cx, cz] = corners[cornerIdx];
			const shirtHex = shirtColors[i % shirtColors.length] ?? 0x475569;
			const pedModelKey = pedPool[i % pedPool.length];
			const rig = createHumanoid(
				"pedestrian",
				assets,
				textures,
				pedModelKey === "pedestrian_humanoid" ? shirtHex : undefined,
				onAssetIssue,
				pedModelKey,
			);
			const pos = new THREE.Vector3(cx, getSurfaceHeight(cx, cz, map), cz);
			staticBvh.resolveCircle(pos, 0.45);
			pos.y = getSurfaceHeight(pos.x, pos.z, map);
			rig.root.position.copy(pos);
			hierarchy.addEntity(rig.root);

			const anim = createHumanoidAnimState();
			const traits = createActorTraits(rng, false);
			const footNav = createFootNavState(pos);
			const sideQuest = createPedSideQuestState(pos);
			sideQuest.cooldown = 2.0 + rng() * 6.0;

			pedestrians.push({
				id: `ped-${i + 1}`,
				rig,
				anim,
				footNav,
				traits,
				sideQuest,
				pos,
				yaw: 0,
				velX: 0,
				velZ: 0,
				jumpY: 0,
				jumpVelY: 0,
				activeGoal: "SIDEWALK_STROLL",
				goalHoldTimer: 0,
				blockCx: loop.cx,
				blockCz: loop.cz,
				loopRadius: Math.min(loop.halfW, loop.halfD),
				loopRect: { ...loop },
				cornerIdx,
				dir,
				walkPhase: rng() * Math.PI * 2,
				panicTimer: 0,
				hp: 100,
				maxHp: 100,
				injured: false,
				dead: false,
				ragdoll: createRagdollState(),
			});
		}

		return pedestrians;
	}

	export function updateCivilianTraffic(
		civilianCars: CivilianVehicle[],
		units: PoliceUnit[],
		pedestrians: PedestrianActor[],
		allVehicles: AvoidanceVehicleProxy[],
		nailMats: NailMatActor[],
		roadGraph: TownRoadGraph,
		staticBvh: StaticObstacleBVH,
		surfaceSource: CustomMapAsset | WorldConfig,
		vfx: SimVfxManager,
		weather: WeatherCondition,
		rng: () => number,
		dt: number,
	): void {
		const grip = weather === WeatherCondition.Rain ? 4.4 : 6.8;
		const baseLaneOffset = roadGraph.laneOffset;

		for (let i = 0; i < civilianCars.length; i++) {
			const car = civilianCars[i];

			if (car.damageSmokeTimer > 0 || car.immobilized) {
				if (car.damageSmokeTimer > 0) car.damageSmokeTimer -= dt;
				car.smokeAccum += dt;
				if (car.smokeAccum >= 0.16) {
					car.smokeAccum = 0;
					const hoodX = car.pos.x + Math.sin(car.yaw) * 1.5;
					const hoodZ = car.pos.z + Math.cos(car.yaw) * 1.5;
					vfx.spawnSmokePuff(hoodX, 0.95, hoodZ, 0.75, 0.36, 0.6, 2.0);
				}
			}

			if (car.immobilized || car.stunTimer > 0) {
				car.debugAvoidTargets = undefined;
				car.debugAvoidDest = undefined;
				car.debugAvoidActive = false;
				if (car.stunTimer > 0) car.stunTimer -= dt;
				const damp = Math.exp((car.immobilized ? -6.5 : -5.0) * dt);
				car.dyn.vx *= damp;
				car.dyn.vz *= damp;
				car.pos.x += car.dyn.vx * dt;
				car.pos.z += car.dyn.vz * dt;
				car.speed = Math.hypot(car.dyn.vx, car.dyn.vz);
				if (car.immobilized) {
					car.rig.bodyGroup.rotation.z = THREE.MathUtils.damp(
						car.rig.bodyGroup.rotation.z,
						car.immobilizeTilt,
						6,
						dt,
					);
				}
				car.pos.y = THREE.MathUtils.damp(
					car.pos.y,
					getSurfaceHeight(car.pos.x, car.pos.z, surfaceSource, car.pos.y),
					14,
					dt,
				);
				car.rig.root.position.copy(car.pos);
				car.rig.root.rotation.y = car.yaw;
				continue;
			}

			const currNode = roadGraph.getNodeById(car.currentNodeId);
			const nextNode = roadGraph.getNodeById(car.nextNodeId);
			if (!currNode || !nextNode) continue;

			car.laneChangeCooldown = Math.max(0, (car.laneChangeCooldown ?? 0) - dt);
			const curLaneIdx = car.laneIndex ?? (i % 2);
			let edgeInfo = roadGraph.getEdgeLaneInfo(currNode.id, nextNode.id, curLaneIdx);

			const exitSample = roadGraph.sampleDirectedEdge(currNode, nextNode, 0.94);
			const ux = exitSample.tx;
			const uz = exitSample.tz;

			let sirenNear = false;
			let sirenBehindOrSameDir = false;
			for (const u of units) {
				if (u.sirensActive && u.pos.distanceToSquared(car.pos) < 26 * 26) {
					sirenNear = true;
					const relX = car.pos.x - u.pos.x;
					const relZ = car.pos.z - u.pos.z;
					const copFwdDot = relX * Math.sin(u.yaw) + relZ * Math.cos(u.yaw);
					if (copFwdDot > -2.0) {
						sirenBehindOrSameDir = true;
					}
					break;
				}
			}
			car.lateralYield = THREE.MathUtils.damp(
				car.lateralYield,
				sirenNear ? (sirenBehindOrSameDir ? 2.65 : 2.1) : 0,
				6.5,
				dt,
			);

			const fwdXNow = Math.sin(car.yaw);
			const fwdZNow = Math.cos(car.yaw);
			const rightXNow = Math.cos(car.yaw);
			const rightZNow = -Math.sin(car.yaw);

			// Multi-lane overtaking: change to adjacent directional lane if blocked by slower vehicle ahead
			if (!car.turnApex && edgeInfo.dirLanes >= 2 && (car.laneChangeCooldown ?? 0) <= 0 && !sirenNear) {
				const progNow = roadGraph.findDirectedEdgeProgress(car.pos.x, car.pos.z, currNode, nextNode);
				const roadRightX = -progNow.tz;
				const roadRightZ = progNow.tx;
				let slowAhead = false;
				for (const other of allVehicles) {
					if (other.id === car.id) continue;
					const odx = other.x - car.pos.x;
					const odz = other.z - car.pos.z;
					const fwdD = odx * fwdXNow + odz * fwdZNow;
					if (fwdD < 2.6 || fwdD > 16.0) continue;
					const latD = Math.abs(odx * rightXNow + odz * rightZNow);
					if (latD < edgeInfo.laneWidth * 0.62 && other.speed < Math.max(4.5, car.speed - 0.8)) {
						slowAhead = true;
						break;
					}
				}
				if (slowAhead) {
					const candLane = (edgeInfo.clampedLane + 1) % edgeInfo.dirLanes;
					const candInfo = roadGraph.getEdgeLaneInfo(currNode.id, nextNode.id, candLane);
					let candClear = true;
					for (const other of allVehicles) {
						if (other.id === car.id) continue;
						const odx = other.x - car.pos.x;
						const odz = other.z - car.pos.z;
						const fwdD = odx * progNow.tx + odz * progNow.tz;
						if (fwdD < -9.0 || fwdD > 15.0) continue;
						const otherLat = (other.x - progNow.projX) * roadRightX + (other.z - progNow.projZ) * roadRightZ;
						if (Math.abs(otherLat - candInfo.laneOffset) < candInfo.laneWidth * 0.72) {
							candClear = false;
							break;
						}
					}
					if (candClear) {
						car.laneIndex = candLane;
						car.laneChangeCooldown = 3.2;
						edgeInfo = candInfo;
					}
				}
			}

			const desiredLaneOff = edgeInfo.laneOffset + car.lateralYield;
			if (car.laneLateralPos === undefined) car.laneLateralPos = desiredLaneOff;
			car.laneLateralPos = THREE.MathUtils.damp(car.laneLateralPos, desiredLaneOff, 4.6, dt);

			const laneOff = car.laneLateralPos;
			const rx = -uz * laneOff;
			const rz = ux * laneOff;

			const endTargetX = nextNode.x - ux * 7.5 + rx;
			const endTargetZ = nextNode.z - uz * 7.5 + rz;
			let targetX = endTargetX;
			let targetZ = endTargetZ;

			const lookDist = THREE.MathUtils.clamp(6.8 + Math.abs(car.speed) * 0.34, 6.8, 15.0);
			const guidance = !car.turnApex
				? roadGraph.computeLaneFollowGuidance(
					car.pos.x,
					car.pos.z,
					currNode,
					nextNode,
					car.laneIndex ?? (i % 2),
					lookDist,
					laneOff - edgeInfo.laneOffset,
					false,
				)
				: null;

			if (car.turnApex) {
				targetX = car.turnApex.x;
				targetZ = car.turnApex.z;
			} else if (guidance && (guidance.progressT < 0.88 || nextNode.nodeType === "join")) {
				targetX = guidance.aimX;
				targetZ = guidance.aimZ;
			}

			if (car.junctionPauseTimer > 0) {
				car.junctionPauseTimer = Math.max(0, car.junctionPauseTimer - dt);
			}

			const dx = targetX - car.pos.x;
			const dz = targetZ - car.pos.z;
			const dist = Math.hypot(dx, dz);
			if (!car.debugNextTarget) {
				car.debugNextTarget = new THREE.Vector3(targetX, car.pos.y, targetZ);
			} else {
				car.debugNextTarget.set(targetX, car.pos.y, targetZ);
			}

			const endDist = car.turnApex ? dist : Math.hypot(endTargetX - car.pos.x, endTargetZ - car.pos.z);
			const fwdX = fwdXNow;
			const fwdZ = fwdZNow;
			const passedTarget =
				(endTargetX - car.pos.x) * fwdX + (endTargetZ - car.pos.z) * fwdZ < -1.0 && endDist < 14;

			let activeDx = dx;
			let activeDz = dz;
			let activeDist = dist;
			let activeEndDist = endDist;
			let activeNextNode = nextNode;
			let activeGuidance = guidance;

			if (endDist < 4.2 || passedTarget) {
				if (car.turnApex) {
					car.turnApex = null;
					activeDx = endTargetX - car.pos.x;
					activeDz = endTargetZ - car.pos.z;
					activeDist = Math.hypot(activeDx, activeDz);
					activeEndDist = activeDist;
				} else {
					let pick: number | undefined;
					while (car.routeQueue.length > 0 && pick === undefined) {
						const cand = car.routeQueue.shift()!;
						if (cand !== car.nextNodeId && nextNode.neighbors.includes(cand)) {
							pick = cand;
						}
					}
					if (pick === undefined) {
						const reachable = roadGraph
							.getReachableNodeIds(nextNode.id)
							.filter((id) => id !== nextNode.id && id !== car.currentNodeId);
						if (reachable.length > 0) {
							const destId = reachable[Math.floor(rng() * reachable.length)];
							car.destinationNodeId = destId;
							const path = roadGraph.findNodePath(nextNode.id, destId);
							if (path.length >= 2) {
								pick = path[1].id;
								car.routeQueue = path.slice(2).map((n) => n.id);
							}
						}
					}
					if (pick === undefined) {
						const candidates = nextNode.neighbors.filter((n) => n !== car.currentNodeId);
						pick =
							candidates.length > 0
								? candidates[Math.floor(rng() * candidates.length)]
								: nextNode.neighbors[0] ?? car.currentNodeId;
					}

					const afterNode = roadGraph.getNodeById(pick) ?? nextNode;
					const nextEntry = roadGraph.sampleDirectedEdge(nextNode, afterNode, 0.06);
					const nextEdgeLane = roadGraph.getEdgeLaneOffset(
						nextNode.id,
						afterNode.id,
						false,
						car.laneIndex ?? (i % 2),
					);
					const nrx = -nextEntry.tz * nextEdgeLane;
					const nrz = nextEntry.tx * nextEdgeLane;
					const turnDot = ux * nextEntry.tx + uz * nextEntry.tz;

					if (nextNode.nodeType !== "join" && turnDot < 0.92) {
						car.turnApex = new THREE.Vector3(
							nextNode.x + (rx + nrx) * 0.52,
							nextNode.y,
							nextNode.z + (rz + nrz) * 0.52,
						);
					}
					car.prevNodeId = car.currentNodeId;
					car.currentNodeId = car.nextNodeId;
					car.nextNodeId = pick;
					car.junctionWaitNodeId = undefined;

					activeNextNode = afterNode;
					if (car.turnApex) {
						activeDx = car.turnApex.x - car.pos.x;
						activeDz = car.turnApex.z - car.pos.z;
						activeDist = Math.hypot(activeDx, activeDz);
						activeEndDist = activeDist;
						activeGuidance = null;
					} else {
						const nextEndX = afterNode.x - nextEntry.tx * 7.5 + nrx;
						const nextEndZ = afterNode.z - nextEntry.tz * 7.5 + nrz;
						activeGuidance = roadGraph.computeLaneFollowGuidance(
							car.pos.x,
							car.pos.z,
							nextNode,
							afterNode,
							car.laneIndex ?? (i % 2),
							lookDist,
							car.lateralYield,
							false,
						);
						const aimX =
							activeGuidance && (activeGuidance.progressT < 0.88 || afterNode.nodeType === "join")
								? activeGuidance.aimX
								: nextEndX;
						const aimZ =
							activeGuidance && (activeGuidance.progressT < 0.88 || afterNode.nodeType === "join")
								? activeGuidance.aimZ
								: nextEndZ;
						activeDx = aimX - car.pos.x;
						activeDz = aimZ - car.pos.z;
						activeDist = Math.hypot(activeDx, activeDz);
						activeEndDist = Math.hypot(nextEndX - car.pos.x, nextEndZ - car.pos.z);
					}
				}
			}

			const baseDesiredYaw = activeDist > 0.05 ? Math.atan2(activeDx, activeDz) : car.yaw;
			const yawDiff = normalizeAngle(baseDesiredYaw - car.yaw);
			const turnPenalty = activeNextNode.nodeType === "join" ? 0.92 : Math.abs(yawDiff) > 0.75 ? 0.55 : 1.0;
			const spikeAhead = isPointNearArmedNailMat(
				car.pos.x,
				car.pos.z,
				fwdX,
				fwdZ,
				nailMats,
			);

			let junctionHold = false;
			let junctionSlowFactor = 1.0;
			const waitBypass = car.stuckTimer > 2.8 || car.impatience >= 0.68;
			if (!waitBypass && !car.turnApex && activeNextNode.nodeType !== "join" && activeEndDist < 12.5) {
				if (activeNextNode.priority === "stop") {
					if (car.junctionWaitNodeId !== activeNextNode.id) {
						car.junctionWaitNodeId = activeNextNode.id;
						car.junctionPauseTimer = 0.55;
					}
					if (car.junctionPauseTimer > 0) {
						junctionHold = true;
					} else {
						for (const other of allVehicles) {
							if (other.id === car.id) continue;
							const dSq = (other.x - activeNextNode.x) ** 2 + (other.z - activeNextNode.z) ** 2;
							if (dSq < 11 * 11 && other.speed > 1.4) {
								const towardNodeDot =
									(activeNextNode.x - other.x) * Math.sin(other.yaw) +
									(activeNextNode.z - other.z) * Math.cos(other.yaw);
								if (towardNodeDot > -1.0) {
									junctionHold = true;
									break;
								}
							}
						}
					}
				} else if (activeNextNode.priority === "yield") {
					for (const other of allVehicles) {
						if (other.id === car.id) continue;
						const dSq = (other.x - activeNextNode.x) ** 2 + (other.z - activeNextNode.z) ** 2;
						if (dSq < 11 * 11 && other.speed > 1.4) {
							const towardNodeDot =
								(activeNextNode.x - other.x) * Math.sin(other.yaw) +
								(activeNextNode.z - other.z) * Math.cos(other.yaw);
							if (towardNodeDot > -1.0) {
								junctionSlowFactor = 0.35;
								break;
							}
						}
					}
				}
			}

			const sirenSpeedTarget = sirenBehindOrSameDir
				? Math.max(6.8, car.maxSpeed * 0.72)
				: Math.min(2.6, car.maxSpeed * 0.28);
			const baseGoal =
				spikeAhead || junctionHold
					? 0
					: sirenNear
						? sirenSpeedTarget
						: car.maxSpeed * turnPenalty * junctionSlowFactor;

			const corridorForAvoid =
				activeGuidance && activeGuidance.progressT > 0.08 && activeGuidance.progressT < 0.88
					? activeGuidance.corridor
					: null;

			const avoid = computeAvoidanceSteerAndSpeed({
				selfId: car.id,
				pos: car.pos,
				yaw: car.yaw,
				speed: Math.abs(car.speed),
				selfHalfW: 0.92,
				selfHalfL: 2.24,
				baseDesiredYaw,
				baseSpeed: baseGoal,
				prevSteerBias: car.avoidanceSteer ?? 0,
				canOvertake: car.impatience >= 0.5 && !spikeAhead && !junctionHold,
				allVehicles,
				pedestrians,
				staticBvh,
				dt,
				recklessness: car.impatience * 0.45,
				impatience: car.impatience,
				postReverseTimer: car.postReverseTimer,
				postReverseDir: car.postReverseDir,
				laneCorridor: corridorForAvoid,
			});
			car.avoidanceSteer = avoid.nextSteerBias;
			car.debugAvoidActive =
				avoid.wallBlocked || avoid.vehicleBlocked || Math.abs(avoid.nextSteerBias) > 0.05;
			car.debugAvoidTargets = avoid.avoidTargets;
			car.debugAvoidDest = avoid.avoidDest;

			const revState: ImpatienceReverseState = {
				impatience: car.impatience,
				stuckTimer: car.stuckTimer,
				reverseTimer: car.reverseTimer,
				reverseSteerDir: car.reverseSteerDir,
				stallCount: car.stallCount,
				reverseElapsed: car.reverseElapsed,
				reverseAnchorX: car.reverseAnchorX,
				reverseAnchorZ: car.reverseAnchorZ,
				reverseProgressTimer: car.reverseProgressTimer,
				postReverseTimer: car.postReverseTimer,
				postReverseDir: car.postReverseDir,
			};
			const revStep = updateImpatienceAndReverse(revState, {
				pos: car.pos,
				baseGoalSpeed: spikeAhead || junctionHold ? 0 : baseGoal,
				actualSpeed: car.speed,
				avoid,
				patienceRate: car.patienceRate,
				reverseThresholdSec: 2.2 - car.patienceRate * 1.2,
				reverseDurationSec: 1.25,
				dt,
			});
			car.impatience = revState.impatience;
			car.stuckTimer = revState.stuckTimer;
			car.reverseTimer = revState.reverseTimer;
			car.reverseSteerDir = revState.reverseSteerDir;
			car.stallCount = revState.stallCount ?? 0;
			car.reverseElapsed = revState.reverseElapsed;
			car.reverseAnchorX = revState.reverseAnchorX;
			car.reverseAnchorZ = revState.reverseAnchorZ;
			car.reverseProgressTimer = revState.reverseProgressTimer;
			car.postReverseTimer = revState.postReverseTimer;
			car.postReverseDir = revState.postReverseDir;

			if (revStep.justFinishedReverse && activeDist < 18) {
				const alt = activeNextNode.neighbors.filter(
					(n) => n !== car.currentNodeId && n !== car.nextNodeId,
				);
				if (alt.length > 0) {
					car.turnApex = null;
					car.routeQueue = [];
					car.nextNodeId = alt[Math.floor(rng() * alt.length)];
				}
			}

			if (car.stallCount >= 4 && car.impatience >= 0.9 && car.reverseTimer <= 0) {
				const midSample = roadGraph.sampleDirectedEdge(currNode, activeNextNode, 0.35);
				const cand = new THREE.Vector3(
					midSample.x - midSample.tz * edgeInfo.laneOffset,
					car.pos.y,
					midSample.z + midSample.tx * edgeInfo.laneOffset,
				);
				staticBvh.resolveCircle(cand, 2.45);
				const blockedVeh = allVehicles.some(
					(v) => v.id !== car.id && (v.x - cand.x) ** 2 + (v.z - cand.z) ** 2 < 4.4 * 4.4,
				);
				if (!blockedVeh) {
					car.pos.copy(cand);
					car.yaw = Math.atan2(midSample.tx, midSample.tz);
					car.speed = 0;
					car.dyn.vx = 0;
					car.dyn.vz = 0;
					car.dyn.omega = 0;
					car.turnApex = null;
					car.stallCount = 0;
					car.stuckTimer = 0;
					car.impatience = 0.25;
				}
			}

			const yawState = { yaw: car.yaw, speed: car.speed };
			const signedSpeed = stepVehicleDynamics(
				car.pos,
				yawState,
				car.dyn,
				car.rig.bodyGroup,
				{
					targetSpeed: revStep.isReversing ? -3.6 : avoid.speedCap,
					desiredYaw: avoid.desiredYaw,
					maxAccel: 5.2,
					maxBrake: 11.2,
					maxSteerRate: 2.2,
					lateralGrip: grip,
					mass: car.mass ?? 1.15,
					wheelbase: 2.76,
					reverseTurnDir: revStep.isReversing ? car.reverseSteerDir : 0,
				},
				dt,
			);
			car.yaw = yawState.yaw;
			car.speed = signedSpeed;

			applyVehicleWheelVisuals(
				car.rig.wheels,
				car.rig.frontWheels,
				car.speed,
				car.dyn.steerAngle,
				0.33,
				dt,
			);

			car.pos.y = THREE.MathUtils.damp(
				car.pos.y,
				getSurfaceHeight(car.pos.x, car.pos.z, surfaceSource, car.pos.y),
				14,
				dt,
			);
			car.rig.root.position.copy(car.pos);
			car.rig.root.rotation.y = car.yaw;
		}
	}

	export function getPedLoopCorner(ped: PedestrianActor): [number, number] {
		const hw = ped.loopRect ? ped.loopRect.halfW : ped.loopRadius;
		const hd = ped.loopRect ? ped.loopRect.halfD : ped.loopRadius;
		const cx = ped.loopRect ? ped.loopRect.cx : ped.blockCx;
		const cz = ped.loopRect ? ped.loopRect.cz : ped.blockCz;
		const corners: Array<[number, number]> = [
			[cx - hw, cz - hd],
			[cx + hw, cz - hd],
			[cx + hw, cz + hd],
			[cx - hw, cz + hd],
		];
		return corners[ped.cornerIdx % 4];
	}

	export function stepPedFootNavGoal(
		ped: PedestrianActor,
		goalX: number,
		goalZ: number,
		staticBvh: StaticObstacleBVH,
		footNav: FootNavGrid | null,
		roadCostScale: number,
		dt: number,
	): { dirX: number; dirZ: number; distToFinal: number } {
		const fn = ped.footNav;
		fn.repathTimer = Math.max(0, fn.repathTimer - dt);

		const goalMoved = Math.hypot(fn.goalX - goalX, fn.goalZ - goalZ) > 2.2;
		const movedSinceCheck = ped.pos.distanceTo(fn.lastPos);
		if (movedSinceCheck < 0.14 * Math.max(0.016, dt)) {
			fn.stuckTimer += dt;
		} else {
			fn.stuckTimer = Math.max(0, fn.stuckTimer - dt * 1.5);
		}
		fn.lastPos.copy(ped.pos);

		if (
			footNav &&
			(fn.path.length === 0 || fn.idx >= fn.path.length || goalMoved || fn.repathTimer <= 0 || fn.stuckTimer > 1.35)
		) {
			fn.goalX = goalX;
			fn.goalZ = goalZ;
			fn.path = footNav.findPath(ped.pos.x, ped.pos.z, goalX, goalZ, staticBvh, {
				roadCostScale,
				maxExpansions: 6500,
			});
			fn.idx = 0;
			fn.repathTimer = fn.stuckTimer > 1.35 ? 0.55 : 2.1;
			fn.stuckTimer = 0;
		}

		let tx = goalX;
		let tz = goalZ;
		while (fn.idx < fn.path.length) {
			const wp = fn.path[fn.idx];
			const dWp = Math.hypot(wp.x - ped.pos.x, wp.z - ped.pos.z);
			if (dWp < 0.95 && fn.idx < fn.path.length - 1) {
				fn.idx++;
				continue;
			}
			tx = wp.x;
			tz = wp.z;
			break;
		}

		const dx = tx - ped.pos.x;
		const dz = tz - ped.pos.z;
		const len = Math.hypot(dx, dz);
		const distToFinal = Math.hypot(goalX - ped.pos.x, goalZ - ped.pos.z);
		if (len < 0.05) {
			return { dirX: 0, dirZ: 0, distToFinal };
		}
		return { dirX: dx / len, dirZ: dz / len, distToFinal };
	}

	export function updatePedestrians(
		pedestrians: PedestrianActor[],
		allVehicles: AvoidanceVehicleProxy[],
		officers: OfficerActor[],
		assailants: AssailantActor[],
		staticBvh: StaticObstacleBVH,
		surfaceSource: CustomMapAsset | WorldConfig,
		config: EngineConfigAsset | null,
		dt: number,
		footNav: FootNavGrid | null = null,
		crimes: ActiveCrime[] = [],
		units: PoliceUnit[] = [],
		persistentWrecks: PersistentWreck[] = [],
		rng: () => number = Math.random,
		_simTime = 0,
	): void {
		const rules = [...(config?.aiGoals?.pedestrian ?? DEFAULT_PEDESTRIAN_GOALS)]
			.filter((r) => r.enabled !== false)
			.sort((a, b) => b.priority - a.priority);

		const avoidRule = rules.find((r) => r.id === "AVOID_OBSTACLE");
		const pedsById = new Map<string, PedestrianActor>();
		const humanProxies: FootSteeringHumanProxy[] = [];

		for (let i = 0; i < pedestrians.length; i++) {
			const p = pedestrians[i];
			pedsById.set(p.id, p);
			if (!p.dead) {
				humanProxies.push({ id: p.id, x: p.pos.x, z: p.pos.z });
			}
		}
		for (let i = 0; i < officers.length; i++) {
			const o = officers[i];
			if (o.boardingState === "dismounted" && o.hp > 0) {
				humanProxies.push({ id: o.id, x: o.pos.x, z: o.pos.z });
			}
		}
		for (let i = 0; i < assailants.length; i++) {
			const a = assailants[i];
			if (a.alive && !a.inVehicle) {
				humanProxies.push({ id: a.id, x: a.pos.x, z: a.pos.z });
			}
		}

		for (let pIdx = 0; pIdx < pedestrians.length; pIdx++) {
			const ped = pedestrians[pIdx];
			if (ped.panicTimer > 0) ped.panicTimer = Math.max(0, ped.panicTimer - dt);
			if (ped.goalHoldTimer > 0) ped.goalHoldTimer = Math.max(0, ped.goalHoldTimer - dt);
			if (ped.sideQuest.cooldown > 0) {
				ped.sideQuest.cooldown = Math.max(0, ped.sideQuest.cooldown - dt);
			}
			if (ped.sideQuest.kind !== "none") {
				ped.sideQuest.timer -= dt;
				if (ped.sideQuest.timer <= 0) {
					ped.sideQuest.kind = "none";
					ped.sideQuest.targetEntityId = null;
					ped.sideQuest.arrived = false;
					ped.sideQuest.cooldown = 4.0 + rng() * 6.0;
					ped.sideQuest.label = "";
				}
			}

			// Step vertical jump / dive physics arc if airborne
			if (ped.jumpY > 0 || ped.jumpVelY > 0) {
				ped.jumpVelY -= 20.0 * dt;
				ped.jumpY += ped.jumpVelY * dt;
				if (ped.jumpY <= 0) {
					ped.jumpY = 0;
					ped.jumpVelY = 0;
				}
			}

			if (ped.avoidSideTimer && ped.avoidSideTimer > 0) {
				ped.avoidSideTimer = Math.max(0, ped.avoidSideTimer - dt);
				if (ped.avoidSideTimer <= 0) ped.avoidSideSign = undefined;
			}

			const evalCtx: PedGoalEvalContext = {
				ped,
				pedsById,
				pedestrians,
				allVehicles,
				assailants,
				crimes,
				units,
				persistentWrecks,
				staticBvh,
				surfaceSource,
				footNav,
				rng,
				dt,
				nearestThreat: null,
				evadeVec: null,
				hurtCandidate: null,
			};

			// Test enabled goal predicates in priority order; guaranteed fallback to SIDEWALK_STROLL
			let action: PedGoalAction | null = null;
			for (const rule of rules) {
				const spec = PEDESTRIAN_GOAL_MAP.get(rule.id);
				if (!spec) continue;
				const params = rule.params ?? {};
				if (spec.predicate(evalCtx, params)) {
					action = spec.execute(evalCtx, params);
					break;
				}
			}
			if (!action) {
				action = PEDESTRIAN_GOAL_MAP.get("SIDEWALK_STROLL")!.execute(evalCtx, {});
			}
			if (action.stopFrame || ped.dead || ped.ragdoll.active) continue;

			ped.activeGoal = action.goalId;

			let chosenDirX = action.dirX;
			let chosenDirZ = action.dirZ;
			let chosenSpeed = action.speed;

			if (action.useNavPath && action.navGoalX !== undefined && action.navGoalZ !== undefined && chosenSpeed > 0.05) {
				const navStep = stepPedFootNavGoal(
					ped,
					action.navGoalX,
					action.navGoalZ,
					staticBvh,
					footNav,
					action.roadCostScale ?? 1.0,
					dt,
				);
				chosenDirX = navStep.dirX;
				chosenDirZ = navStep.dirZ;
			}

			if (ped.anim.recoverBlend > 0.25) {
				chosenSpeed *= 0.22;
			}

			if (avoidRule && chosenSpeed > 0.05 && (chosenDirX !== 0 || chosenDirZ !== 0)) {
				const steer = computeFootSteeringAndAvoidance({
					selfId: ped.id,
					pos: ped.pos,
					desiredDirX: chosenDirX,
					desiredDirZ: chosenDirZ,
					speed: chosenSpeed,
					radius: 0.42,
					lookahead: avoidRule.params?.lookahead ?? 2.4,
					staticBvh,
					vehicles: allVehicles,
					humans: humanProxies,
					ignorePartnerId: action.ignorePartnerId,
					prevSideSign: ped.avoidSideSign,
				});
				chosenDirX = steer.dirX;
				chosenDirZ = steer.dirZ;
				chosenSpeed *= steer.speedScale;
				if (steer.avoided) {
					ped.avoidSideSign = steer.chosenSideSign;
					ped.avoidSideTimer = 1.1;
					if (ped.activeGoal === "SIDEWALK_STROLL") {
						ped.activeGoal = "AVOID_OBSTACLE";
					}
				}
			}

			const dLen = Math.hypot(chosenDirX, chosenDirZ);
			const targetVx = chosenSpeed > 0.05 && dLen > 1e-4 ? (chosenDirX / dLen) * chosenSpeed : 0;
			const targetVz = chosenSpeed > 0.05 && dLen > 1e-4 ? (chosenDirZ / dLen) * chosenSpeed : 0;

			// Velocity & rotational inertia so pedestrians accelerate, corner, and settle naturally
			const velLambda = ped.panicTimer > 0 ? 11.0 : 8.5;
			ped.velX = THREE.MathUtils.damp(ped.velX, targetVx, velLambda, dt);
			ped.velZ = THREE.MathUtils.damp(ped.velZ, targetVz, velLambda, dt);

			const actualSpeed = Math.hypot(ped.velX, ped.velZ);
			if (actualSpeed > 0.06) {
				const targetYaw = Math.atan2(ped.velX, ped.velZ);
				const yawDiff = normalizeAngle(targetYaw - ped.yaw);
				const maxTurnRate = ped.panicTimer > 0 ? 8.2 : 5.6;
				const maxStep = maxTurnRate * dt;
				ped.yaw = normalizeAngle(
					ped.yaw + THREE.MathUtils.clamp(yawDiff, -maxStep, maxStep),
				);
				ped.pos.x += ped.velX * dt;
				ped.pos.z += ped.velZ * dt;
				resolveHumanoidWithVehiclesAndEnv(ped.pos, 0.42, staticBvh, allVehicles);
				ped.walkPhase += dt * (actualSpeed * 4.1);

				const poseMode: HumanoidAnimMode =
					ped.anim.recoverBlend > 0.25
						? "ragdoll_recover"
						: ped.jumpY > 0.05
							? "jump"
							: actualSpeed > 5.0
								? "sprint"
								: actualSpeed > 3.2
									? "run"
									: "walk";
				stepHumanoidAnim(ped.rig, ped.anim, poseMode, {
					phase: ped.walkPhase,
					upperMode: action.upperMode ?? null,
					upperWeight: action.upperWeight,
					dt,
				});
			} else {
				ped.velX = 0;
				ped.velZ = 0;
				resolveHumanoidWithVehiclesAndEnv(ped.pos, 0.42, staticBvh, allVehicles);
				if (action.lookYaw !== undefined) {
					const yawDiff = normalizeAngle(action.lookYaw - ped.yaw);
					const maxStep = 5.0 * dt;
					ped.yaw = normalizeAngle(
						ped.yaw + THREE.MathUtils.clamp(yawDiff, -maxStep, maxStep),
					);
				}
				const idlePose: HumanoidAnimMode =
					ped.anim.recoverBlend > 0.25
						? "ragdoll_recover"
						: action.animOverride ?? "idle";
				stepHumanoidAnim(ped.rig, ped.anim, idlePose, {
					upperMode: action.upperMode ?? null,
					upperWeight: action.upperWeight,
					dt,
				});
			}

			ped.pos.y = getSurfaceHeight(ped.pos.x, ped.pos.z, surfaceSource) + ped.jumpY;
			ped.rig.root.position.copy(ped.pos);
			if (ped.anim.recoverBlend <= 0) {
				ped.rig.root.rotation.set(0, ped.yaw, 0);
			} else {
				ped.rig.root.rotation.y = ped.yaw;
			}
		}
	}
}
