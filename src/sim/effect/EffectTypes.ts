import type * as THREE from "three";

export namespace EffectTypes {
	export interface RagdollState {
		active: boolean;
		vel: THREE.Vector3;
		angVel: THREE.Vector3;
		pitch: number;
		roll: number;
		splay: number;
		recoverTimer: number;
	}

	export interface ImpactSpark {
		mesh: THREE.Mesh;
		vel: THREE.Vector3;
		life: number;
		maxLife: number;
	}

	export interface SmokePuff {
		sprite: THREE.Sprite;
		vel: THREE.Vector3;
		life: number;
		maxLife: number;
		startScale: number;
		growRate: number;
		startOpacity: number;
	}

	export interface BloodDrop {
		mesh: THREE.Mesh;
		vel: THREE.Vector3;
		life: number;
		maxLife: number;
	}

	export interface BloodPool {
		mesh: THREE.Mesh;
		life: number;
		maxLife: number;
		targetScale: number;
	}
}
