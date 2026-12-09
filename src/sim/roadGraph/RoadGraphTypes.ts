import type * as THREE from "three";
import type { EngineConfigAsset, RoadNodePriority, RoadNodeType } from "@/src/assets/assetTypes";

export namespace RoadGraphTypes {
	export type WorldConfig = EngineConfigAsset["world"];

	export interface RoadNode {
		id: number;
		gx: number;
		gz: number;
		x: number;
		y: number;
		z: number;
		neighbors: number[];
		connectedIds: number[];
		nodeType: RoadNodeType;
		hasCrosswalk: boolean;
		priority: RoadNodePriority;
	}

	export interface RoadEdge {
		a: number;
		b: number;
		dirX: number;
		dirZ: number;
		length: number;
		ctrlX?: number;
		ctrlZ?: number;
		roadWidth: number;
		lanesForward: number;
		lanesBackward: number;
		oneWay: boolean;
		isBridge: boolean;
		bridgeStyle?: "concrete" | "steel_arch" | "viaduct";
	}

	export interface EdgeLaneInfo {
		dirLanes: number;
		clampedLane: number;
		laneOffset: number;
		laneWidth: number;
		minRoadLat: number;
		maxRoadLat: number;
		oneWay: boolean;
		usableHalf: number;
	}

	export interface LaneCorridorContext {
		roadRightX: number;
		roadRightZ: number;
		carCenterLat: number;
		laneTargetLat: number;
		minRoadLat: number;
		maxRoadLat: number;
		dirLanes: number;
		laneWidth: number;
		canCrossCenterline: boolean;
	}

	export interface LaneGuidanceResult {
		aimX: number;
		aimZ: number;
		progressT: number;
		remainingDist: number;
		laneOffset: number;
		dirLanes: number;
		corridor: LaneCorridorContext;
	}

	export interface CrimeSpot {
		x: number;
		z: number;
		district: string;
		nearestNodeId: number;
		segmentNodeA: number;
		segmentNodeB: number;
		roadPullOverPos: THREE.Vector3;
		roadPullOverYaw: number;
	}
}
