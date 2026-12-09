import type * as THREE from "three";
import type { CrashPartRole, CustomMapAsset, EngineConfigAsset, LightbarEmitterDef } from "@/src/assets/assetTypes.ts";
import type { BuiltHingeRef, BuiltSeatRef } from "@/src/assets/jsonModelBuilder.ts";
import type { JsonAudioSynth } from "@/src/assets/jsonAudioSynth.ts";
import { RoadGraphTypes } from "@/src/sim/roadGraph/RoadGraphTypes.ts";
import { EffectTypes } from "@/src/sim/effect/EffectTypes.ts";
import type { SimVfxManager } from "@/src/sim/effect/SimVfxManager.ts";

export namespace VehicleTypes {
	import WorldConfig = RoadGraphTypes.WorldConfig;
	import RagdollState = EffectTypes.RagdollState;

	export type VehiclesConfig = EngineConfigAsset["vehicles"];
	export type PoliceLiverySpec = VehiclesConfig["liveries"][string];

	export interface DetachablePartRef {
		id: string;
		object: THREE.Object3D;
		localOffset: THREE.Vector3;
		role: CrashPartRole;
		minStrikeSpeed: number;
		hp: number;
		maxHp: number;
		radius: number;
		detached: boolean;
		isLightbar?: boolean;
		isWheel?: boolean;
	}

	export interface LightbarRig {
		group: THREE.Group;
		standardShellGroup: THREE.Group;
		vectorPodsGroup: THREE.Group;
		miniBeaconGroup: THREE.Group;
		visorStrobeGroup: THREE.Group;
		grilleStrobeGroup: THREE.Group;
		advisorBarGroup: THREE.Group;
		customEmittersGroup: THREE.Group;
		customSignature: string;
		customEmitterMeshes: Array<{ mesh: THREE.Mesh; def: LightbarEmitterDef }>;
		visorStealthActive: boolean;
		detached: boolean;
		headlightLeftDetached: boolean;
		headlightRightDetached: boolean;
		taillightLeftDetached: boolean;
		taillightRightDetached: boolean;
		pointLightState: {
			leftColor: number;
			rightColor: number;
			range: number;
			leftIntensity: number;
			rightIntensity: number;
			leftOffset: THREE.Vector3;
			rightOffset: THREE.Vector3;
		};
		cookieLeft: THREE.Mesh;
		cookieRight: THREE.Mesh;
		ledLeftPods: THREE.Mesh[];
		ledRightPods: THREE.Mesh[];
		ledCenterPods: THREE.Mesh[];
		takedownMeshes: THREE.Mesh[];
		alleyMeshes: THREE.Mesh[];
		halogenLeftBulb: THREE.Mesh;
		halogenRightBulb: THREE.Mesh;
		halogenCenterBulb: THREE.Mesh;
		rotatorLeft: THREE.Group;
		rotatorRight: THREE.Group;
		rotatorCenter: THREE.Group;
		vectorPodBulbs: THREE.Mesh[];
		trafficAdvisorBulbs: THREE.Mesh[];
		miniRotatorLeft: THREE.Group;
		miniRotatorRight: THREE.Group;
		miniBeaconLeftMat: THREE.MeshPhysicalMaterial;
		miniBeaconRightMat: THREE.MeshPhysicalMaterial;
		visorLeftPods: THREE.Mesh[];
		visorRightPods: THREE.Mesh[];
		grilleStrobeLeft: THREE.Mesh;
		grilleStrobeRight: THREE.Mesh;
		rearDeckRed: THREE.Mesh;
		rearDeckBlue: THREE.Mesh;
		leftLensMat: THREE.MeshPhysicalMaterial;
		rightLensMat: THREE.MeshPhysicalMaterial;
		headlightLeftMat: THREE.MeshStandardMaterial;
		headlightRightMat: THREE.MeshStandardMaterial;
		taillightLeftMat: THREE.MeshStandardMaterial;
		taillightRightMat: THREE.MeshStandardMaterial;
		haloLeft: THREE.Sprite;
		haloRight: THREE.Sprite;
		haloCenter: THREE.Sprite;
		haloRearLeft: THREE.Sprite;
		haloRearRight: THREE.Sprite;
		haloHeadLeft: THREE.Sprite;
		haloHeadRight: THREE.Sprite;
		haloVisorLeft: THREE.Sprite;
		haloVisorRight: THREE.Sprite;
	}

	export interface PoliceCruiserRig {
		root: THREE.Group;
		bodyGroup: THREE.Group;
		wheels: THREE.Group[];
		frontWheels: THREE.Group[];
		lightbar: LightbarRig;
		cabinCrewGroup: THREE.Group;
		clickableMesh: THREE.Mesh;
		detachableParts: DetachablePartRef[];
		hinges: Record<string, BuiltHingeRef>;
		seats: BuiltSeatRef[];
		setBaseColor: (colorHex: number) => void;
	}

	export interface CivilianCarRig {
		root: THREE.Group;
		bodyGroup: THREE.Group;
		wheels: THREE.Group[];
		frontWheels: THREE.Group[];
		detachableParts: DetachablePartRef[];
		hinges: Record<string, BuiltHingeRef>;
		seats: BuiltSeatRef[];
	}

	export interface HumanoidRig {
		root: THREE.Group;
		torso: THREE.Group;
		torsoBaseY: number;
		leftLeg: THREE.Group;
		rightLeg: THREE.Group;
		leftArm: THREE.Group;
		rightArm: THREE.Group;
		head: THREE.Group;
		muzzleFlash: THREE.Mesh | null;
		threatRing: THREE.Mesh | null;
		gunMeshes: THREE.Object3D[];
		knifeMesh: THREE.Mesh | null;
		batMesh: THREE.Mesh | null;
		handcuffVisual: THREE.Group | null;
	}

	export interface VehicleDynState {
		vx: number;
		vz: number;
		omega: number;
		bodyPitch: number;
		bodyRoll: number;
		bodyHeave: number;
		pitchVel: number;
		rollVel: number;
		heaveVel: number;
		steerAngle: number;
		filteredDesiredYaw: number | null;
	}

	export interface VehicleDriveCommand {
		targetSpeed: number;
		desiredYaw: number;
		maxAccel: number;
		maxBrake: number;
		maxSteerRate: number;
		lateralGrip: number;
		mass: number;
		wheelbase?: number;
		rearAxleDist?: number;
		reverseTurnDir?: 1 | -1 | 0;
	}

	export interface DetachedPartDebris {
		object: THREE.Object3D;
		vel: THREE.Vector3;
		angVel: THREE.Vector3;
		radius: number;
		spawnGrace: number;
		ownerVehicleId: string;
	}

	export interface DebrisHumanoidTarget {
		pos: THREE.Vector3;
		ragdoll: RagdollState;
		onHitByDebris: (impactSpeed: number, dirX: number, dirZ: number) => void;
	}

	export interface StepDebrisOptions {
		vehicles?: VehicleCollisionEntry[];
		humanoids?: DebrisHumanoidTarget[];
		vfx?: SimVfxManager;
		audio?: JsonAudioSynth | null;
		config?: EngineConfigAsset | null;
		surfaceSource?: CustomMapAsset | WorldConfig | null;
		debrisObstacles?: boolean;
		restitution?: number;
		humanImpactSpeed?: number;
	}

	export interface VehicleCollisionEntry {
		id: string;
		kind: "police" | "civilian" | "getaway";
		pos: THREE.Vector3;
		yaw: number;
		dyn: VehicleDynState;
		mass: number;
		halfW: number;
		halfL: number;
		detachableParts: DetachablePartRef[];
		bodyGroup: THREE.Group;
		wheels?: THREE.Group[];
		frontWheels?: THREE.Group[];
		policeRig?: PoliceCruiserRig;
		applyState: (newYaw: number, newSpeed: number) => void;
		onImpact: (strikeSpeed: number, hitByPolice: boolean) => void;
		onWheelBroken?: (tiltSide: number) => void;
	}

	export type CollisionCauser = "a" | "b" | "mutual";

	export interface CollisionResolutionOptions {
		debrisObstacles?: boolean;
		crashIntensity?: number;
		onHeavyCrash?: (strikeSpeed: number) => void;
		onVehicleCollision?: (
			a: VehicleCollisionEntry,
			b: VehicleCollisionEntry,
			strikeSpeed: number,
			contactX: number,
			contactZ: number,
			causer: CollisionCauser,
		) => void;
	}
}
