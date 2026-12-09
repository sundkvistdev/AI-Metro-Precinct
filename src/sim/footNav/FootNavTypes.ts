import type * as THREE from "three";
import type { StaticObstacleBVH } from "@/src/sim/bvh/StaticObstacleBVH.ts";
import { DrivingAvoidanceTypes } from "@/src/sim/drivingAvoidance/DrivingAvoidanceTypes.ts";

export namespace FootNavTypes {
	import AvoidanceVehicleProxy = DrivingAvoidanceTypes.AvoidanceVehicleProxy;

	export type FootPOIKind =
		| "storefront"
		| "park_plaza"
		| "precinct_front"
		| "crosswalk_corner";

	export interface FootPOI {
		id: string;
		kind: FootPOIKind;
		label: string;
		x: number;
		z: number;
		lookX: number;
		lookZ: number;
	}

	export interface FootNavPathOptions {
		roadCostScale?: number;
		maxExpansions?: number;
		avoidPos?: { x: number; z: number; radius: number };
	}

	export interface FootSteeringHumanProxy {
		id: string;
		x: number;
		z: number;
	}

	export interface FootSteeringOptions {
		selfId: string;
		pos: THREE.Vector3;
		desiredDirX: number;
		desiredDirZ: number;
		speed: number;
		radius?: number;
		lookahead?: number;
		staticBvh: StaticObstacleBVH;
		vehicles: AvoidanceVehicleProxy[];
		humans?: FootSteeringHumanProxy[];
		ignoreVehicleId?: string | null;
		ignorePartnerId?: string | null;
		prevSideSign?: 1 | -1;
	}

	export interface FootSteeringResult {
		dirX: number;
		dirZ: number;
		speedScale: number;
		avoided: boolean;
		chosenSideSign: 1 | -1;
	}
}
