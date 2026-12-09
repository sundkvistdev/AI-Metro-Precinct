import type * as THREE from "three";
import { BvhTypes } from "@/src/sim/bvh/BvhTypes.ts";

export namespace TownBuilderTypes {
	import ObstacleAABB = BvhTypes.ObstacleAABB;

	export interface BreakablePropRef {
		id: string;
		kind: "sign" | "streetlight";
		x: number;
		y: number;
		z: number;
		radius: number;
		minStrikeSpeed: number;
		obstacle?: ObstacleAABB;
		group: THREE.Object3D;
		haloSprite?: THREE.Sprite;
		bulbMesh?: THREE.Mesh;
		brokenBulbMat?: THREE.Material;
		broken: boolean;
		fallAngle: number;
		fallVel: number;
		fallYaw: number;
	}

	export interface TownEnvironmentHandles {
		obstacles: ObstacleAABB[];
		breakableProps: BreakablePropRef[];
		roadMaterials: THREE.MeshStandardMaterial[];
		sidewalkMaterial: THREE.MeshStandardMaterial;
		apronMaterial: THREE.MeshStandardMaterial;
		buildingMeshesById: Map<string, THREE.Object3D>;
		objectMeshesById: Map<string, THREE.Object3D>;
		signMeshesById: Map<string, THREE.Object3D>;
	}
}
