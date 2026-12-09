import * as THREE from "three";

export namespace SceneHierarchyUtils {
	export function createNamedGroup(name: string): THREE.Group {
		const g = new THREE.Group();
		g.name = name;
		return g;
	}

	export function disposeGroupContents(group: THREE.Group): void {
		const removed = [...group.children];
		for (const child of removed) {
			group.remove(child);
			child.traverse((obj) => {
				if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
					if (obj.geometry && !obj.geometry.userData?.sharedGeo) {
						obj.geometry.dispose();
					}
					if (Array.isArray(obj.material)) {
						obj.material.forEach((m) => {
							if (m && !m.userData?.sharedMat) m.dispose();
						});
					} else if (obj.material && !obj.material.userData?.sharedMat) {
						obj.material.dispose();
					}
				} else if (obj instanceof THREE.Sprite) {
					if (obj.material && !obj.material.userData?.sharedMat) {
						obj.material.dispose();
					}
				}
			});
		}
	}
}
