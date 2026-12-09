export namespace BvhTypes {
	export interface ObstacleAABB {
		minX: number;
		maxX: number;
		minZ: number;
		maxZ: number;
		kind: "building" | "station" | "fountain" | "prop";
		cx?: number;
		cz?: number;
		halfW?: number;
		halfD?: number;
		rotationY?: number;
		disabled?: boolean;
		propId?: string;
	}

	export interface StaticBVHNode {
		minX: number;
		maxX: number;
		minZ: number;
		maxZ: number;
		left: number;
		right: number;
		start: number;
		count: number;
	}

	export interface CircleBVHResult {
		collided: boolean;
		hitX: number;
		hitZ: number;
		normalX: number;
		normalZ: number;
	}

	export interface RayBVHResult {
		clear: boolean;
		t: number;
		hitX: number;
		hitZ: number;
		normalX: number;
		normalZ: number;
	}

	export interface SweepCorridorResult {
		clear: boolean;
		t: number;
		hitLat: number;
		kind?: ObstacleAABB["kind"];
	}

	export interface OBB2D {
		cx: number;
		cz: number;
		halfW: number;
		halfL: number;
		fx: number; // Forward unit X = sin(yaw)
		fz: number; // Forward unit Z = cos(yaw)
		rx: number; // Left/Right unit X = cos(yaw)
		rz: number; // Left/Right unit Z = -sin(yaw)
		minX: number;
		maxX: number;
		minZ: number;
		maxZ: number;
	}

	export interface OBBSATResult {
		hit: boolean;
		overlap: number;
		normalX: number; // Points from A to B
		normalZ: number;
		contactX: number;
		contactZ: number;
	}

	export interface DynamicBVHNode {
		minX: number;
		maxX: number;
		minZ: number;
		maxZ: number;
		left: number;
		right: number;
		index: number; // >=0 for leaf entry index into obbs[]
	}
}
