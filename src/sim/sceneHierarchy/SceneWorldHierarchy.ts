import type * as THREE from "three";
import { SceneHierarchyUtils } from "@/src/sim/sceneHierarchy/SceneHierarchyUtils.ts";
import createNamedGroup = SceneHierarchyUtils.createNamedGroup;
import disposeGroupContents = SceneHierarchyUtils.disposeGroupContents;

/**
 * Structured Three.js scene graph separating static environment geometry,
 * flat live simulation entities directly under EntitiesRoot, and transient VFX layers.
 */
export class SceneWorldHierarchy {
	public readonly root: THREE.Scene;

	public readonly worldRoot: THREE.Group;
	public readonly world = {
		terrain: createNamedGroup("world_terrain"),
		roads: createNamedGroup("world_roads"),
		buildings: createNamedGroup("world_buildings"),
		atmosphere: createNamedGroup("world_atmosphere"),
	};

	public readonly entitiesRoot: THREE.Group;

	public readonly effectsRoot: THREE.Group;
	public readonly effects = {
		tracers: createNamedGroup("effects_tracers"),
		vfx: createNamedGroup("effects_vfx"),
		debris: createNamedGroup("effects_debris"),
	};

	constructor(scene: THREE.Scene) {
		this.root = scene;

		this.worldRoot = createNamedGroup("WorldRoot");
		this.worldRoot.add(
			this.world.terrain,
			this.world.roads,
			this.world.buildings,
			this.world.atmosphere,
		);

		this.entitiesRoot = createNamedGroup("EntitiesRoot");

		this.effectsRoot = createNamedGroup("EffectsRoot");
		this.effectsRoot.add(
			this.effects.tracers,
			this.effects.vfx,
			this.effects.debris,
		);

		this.root.add(this.worldRoot, this.entitiesRoot, this.effectsRoot);
	}

	public addEntity(object: THREE.Object3D): void {
		this.entitiesRoot.add(object);
	}

	public removeEntity(object: THREE.Object3D): void {
		this.entitiesRoot.remove(object);
	}

	public clearAllLayers(): void {
		disposeGroupContents(this.world.terrain);
		disposeGroupContents(this.world.roads);
		disposeGroupContents(this.world.buildings);
		disposeGroupContents(this.world.atmosphere);

		disposeGroupContents(this.entitiesRoot);

		disposeGroupContents(this.effects.tracers);
		disposeGroupContents(this.effects.vfx);
		disposeGroupContents(this.effects.debris);
	}
}
