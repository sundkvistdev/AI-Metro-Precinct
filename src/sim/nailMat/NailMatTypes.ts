import type * as THREE from "three";

export namespace NailMatTypes {
	export interface InterceptSpot {
		roadCenter: THREE.Vector3;
		roadDirX: number;
		roadDirZ: number;
		perpX: number;
		perpZ: number;
		stagingPos: THREE.Vector3;
		stagingYaw: number;
		curbSideSign: 1 | -1;
		targetNodeId: number;
		score: number;
	}
}
