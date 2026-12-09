export namespace DrivingAvoidanceTypes {
	export interface AvoidanceVehicleProxy {
		id: string;
		x: number;
		z: number;
		yaw: number;
		speed: number;
		halfW: number;
		halfL: number;
	}

	export interface AvoidTargetTelemetry {
		x: number;
		z: number;
		kind: "wall" | "vehicle" | "ped" | "prop";
	}

	export interface AvoidanceResult {
		desiredYaw: number;
		speedCap: number;
		nextSteerBias: number;
		wallBlocked: boolean;
		vehicleBlocked: boolean;
		rearClear: boolean;
		rearCrawlClear: boolean;
		rearImmediateBlocked: boolean;
		frontEscapeClear: boolean;
		preferredTurnDir: 1 | -1;
		preferredReverseDir: 1 | -1;
		frontWallDist?: number;
		goalClearDist?: number;
		avoidTargets: AvoidTargetTelemetry[];
		avoidDest: { x: number; z: number } | null;
	}

	export interface ImpatienceReverseState {
		impatience: number;
		stuckTimer: number;
		reverseTimer: number;
		reverseSteerDir: 1 | -1;
		stallCount?: number;
		reverseElapsed?: number;
		reverseAnchorX?: number;
		reverseAnchorZ?: number;
		reverseProgressTimer?: number;
		postReverseTimer?: number;
		postReverseDir?: 1 | -1;
	}
}
