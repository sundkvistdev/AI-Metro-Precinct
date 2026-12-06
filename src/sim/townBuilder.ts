import * as THREE from 'three';
import {
  AssetIssue,
  CustomMapAsset,
  EngineConfigAsset,
  LoadedJsonAssets,
  MapBuildingDef,
  MapRoadSignDef,
  ProceduralTextureAsset,
} from '../assets/assetTypes';
import {
  buildJsonModel,
  buildMagentaCubeModel,
  BuiltJsonModel,
} from '../assets/jsonModelBuilder';
import { renderJsonTexture } from '../assets/jsonTextureRenderer';
import { TextureRegistry } from '../assets/textureRegistry';
import { makeObstacleBox, ObstacleAABB } from './bvh';
import {
  distToEdge2D,
  getSurfaceHeight,
  sampleEdgeBezier,
  sampleEdgeElevation,
} from './roadGraph';
import { SceneWorldHierarchy } from './sceneHierarchy';

export interface BreakablePropRef {
  id: string;
  kind: 'sign' | 'streetlight';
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

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _box3 = new THREE.Box3();
const _size3 = new THREE.Vector3();

function freezeStatic(obj: THREE.Object3D): void {
  obj.updateMatrix();
  obj.matrixAutoUpdate = false;
}

export function getPrecinctDoorPos(
  map?: CustomMapAsset | null,
  config?: EngineConfigAsset | null,
): { x: number; y: number; z: number; rotationY: number } {
  const fallbackY =
    map?.surfaceHeights?.apron ?? config?.world?.surfaceHeights?.apron ?? 0.08;
  if (!map) {
    return { x: -112, y: fallbackY, z: -40, rotationY: Math.PI * 0.5 };
  }
  if (map.precinctDoors) {
    return {
      x: map.precinctDoors.x,
      y: map.precinctDoors.y ?? fallbackY,
      z: map.precinctDoors.z,
      rotationY: map.precinctDoors.rotationY ?? Math.PI * 0.5,
    };
  }
  const lobby = map.buildings.find(
    (b) => b.id === 'station_lobby' || b.id === 'station_hall' || b.kind === 'station',
  );
  if (lobby) {
    return {
      x: lobby.cx + lobby.width * 0.5 + 0.25,
      y: fallbackY,
      z: lobby.cz,
      rotationY: Math.PI * 0.5,
    };
  }
  const apron = map.stationExit?.apronPoint;
  if (apron) {
    return {
      x: apron[0] - 10,
      y: fallbackY,
      z: apron[1],
      rotationY: Math.PI * 0.5,
    };
  }
  return {
    x: -108.3,
    y: map.surfaceHeights.apron,
    z: -38,
    rotationY: Math.PI * 0.5,
  };
}

export function buildTownEnvironment(
  hierarchy: SceneWorldHierarchy,
  map: CustomMapAsset,
  textures: TextureRegistry,
  treePalette: string[] = ['#2d5a27', '#3f7d32', '#4c8c3a', '#6b8e23'],
  assets?: LoadedJsonAssets,
  onAssetIssue?: (issue: AssetIssue) => void,
): TownEnvironmentHandles {
  const obstacles: ObstacleAABB[] = [];
  const breakableProps: BreakablePropRef[] = [];
  const buildingMeshesById = new Map<string, THREE.Object3D>();
  const objectMeshesById = new Map<string, THREE.Object3D>();
  const signMeshesById = new Map<string, THREE.Object3D>();
  const roadY = map.surfaceHeights.road;
  const roadWidth = map.roadNetwork.roadWidth;

  const terrainSpan = Math.max(860, map.bounds.halfSize * 4.4);
  const terrainMat = new THREE.MeshStandardMaterial({
    color: 0x364437,
    roughnessMap: textures.roughnessConcrete,
    roughness: 0.96,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  const terrain = new THREE.Mesh(
    new THREE.PlaneGeometry(terrainSpan, terrainSpan).rotateX(-Math.PI / 2),
    terrainMat,
  );
  // Push visual terrain slightly below logical ground level so ground roads never z-fight at shallow angles
  terrain.position.y = map.surfaceHeights.terrain - 0.04;
  terrain.renderOrder = -2;
  terrain.receiveShadow = true;
  freezeStatic(terrain);
  hierarchy.world.terrain.add(terrain);

  const createOneWayRoadTexture = (lanes: number): THREE.CanvasTexture => {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#252930';
    ctx.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 3600; i++) {
      const rx = ((i * 73856093) >>> 0) % 512;
      const ry = ((i * 19349663) >>> 0) % 512;
      const v = 32 + (i % 24);
      ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
      ctx.fillRect(rx, ry, 2, 2);
    }
    ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
    ctx.fillRect(12, 0, 5, 512);
    ctx.fillRect(495, 0, 5, 512);
    if (lanes >= 2) {
      ctx.fillStyle = 'rgba(248, 250, 252, 0.75)';
      for (let l = 1; l < lanes; l++) {
        const lx = Math.round((l / lanes) * 512) - 2;
        for (let py = 16; py < 512; py += 64) {
          ctx.fillRect(lx, py, 4, 34);
        }
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1, 6);
    tex.anisotropy = Math.min(8, textures.asphaltRoadV.anisotropy || 4);
    tex.needsUpdate = true;
    return tex;
  };

  const roadMatV = new THREE.MeshStandardMaterial({
    map: textures.asphaltRoadV,
    roughnessMap: textures.roughnessAsphalt,
    roughness: 0.88,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const roadMatH = new THREE.MeshStandardMaterial({
    map: textures.asphaltRoadH,
    roughnessMap: textures.roughnessAsphalt,
    roughness: 0.88,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const highwayTex = textures.byId['asphalt_highway'] ?? textures.asphaltRoadV;
  const roadMatHighway = new THREE.MeshStandardMaterial({
    map: highwayTex,
    roughnessMap: textures.roughnessAsphalt,
    roughness: 0.85,
    metalness: 0.06,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const roadMatOneWay1 = new THREE.MeshStandardMaterial({
    map: createOneWayRoadTexture(1),
    roughnessMap: textures.roughnessAsphalt,
    roughness: 0.87,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const roadMatOneWay2 = new THREE.MeshStandardMaterial({
    map: createOneWayRoadTexture(2),
    roughnessMap: textures.roughnessAsphalt,
    roughness: 0.87,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const interMat = new THREE.MeshStandardMaterial({
    map: textures.intersectionPad,
    roughnessMap: textures.roughnessAsphalt,
    roughness: 0.87,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const plainRoadNodeMat = new THREE.MeshStandardMaterial({
    map: textures.plainAsphaltPad,
    roughnessMap: textures.roughnessAsphalt,
    roughness: 0.87,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const bridgeConcreteMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    roughnessMap: textures.roughnessConcrete,
    roughness: 0.85,
    metalness: 0.12,
  });
  const bridgeSteelMat = new THREE.MeshStandardMaterial({
    color: 0x3b82f6,
    roughness: 0.38,
    metalness: 0.72,
  });
  const guardrailMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughnessMap: textures.roughnessConcrete,
    roughness: 0.72,
    metalness: 0.2,
  });
  const crosswalkStripeMat = new THREE.MeshBasicMaterial({
    color: 0xe2e8f0,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const oneWayArrowMat = new THREE.MeshBasicMaterial({
    color: 0xf8fafc,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });

  const nodeById = new Map(map.roadNetwork.nodes.map((n) => [n.id, n]));
  const groundEdges: Array<{
    ax: number;
    az: number;
    bx: number;
    bz: number;
    ctrlX?: number;
    ctrlZ?: number;
    halfW: number;
  }> = [];
  for (const edge of map.roadNetwork.edges) {
    const a = nodeById.get(edge.from);
    const b = nodeById.get(edge.to);
    if (!a || !b) continue;
    const ay = a.y ?? roadY;
    const by = b.y ?? roadY;
    if (!edge.isBridge && ay <= roadY + 0.45 && by <= roadY + 0.45) {
      groundEdges.push({
        ax: a.x,
        az: a.z,
        bx: b.x,
        bz: b.z,
        ctrlX: edge.ctrlX,
        ctrlZ: edge.ctrlZ,
        halfW: (edge.roadWidth ?? roadWidth) * 0.5,
      });
    }
  }

  const samplePathPoint = (
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    t: number,
    approxLen: number,
    ctrlX?: number,
    ctrlZ?: number,
  ): { x: number; y: number; z: number; tx: number; ty: number; tz: number } => {
    const elev = sampleEdgeElevation(y1, y2, t, approxLen);
    if (ctrlX !== undefined && ctrlZ !== undefined) {
      const s = sampleEdgeBezier(x1, z1, x2, z2, ctrlX, ctrlZ, t);
      return { x: s.x, y: elev.y, z: s.z, tx: s.tx, ty: elev.ty, tz: s.tz };
    }
    const dx = x2 - x1;
    const dz = z2 - z1;
    const l = Math.hypot(dx, dz) || 1;
    return {
      x: THREE.MathUtils.lerp(x1, x2, t),
      y: elev.y,
      z: THREE.MathUtils.lerp(z1, z2, t),
      tx: dx / l,
      ty: elev.ty,
      tz: dz / l,
    };
  };

  const addRoadRibbon = (
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    width: number,
    lanesTotal: number,
    oneWay: boolean,
    isBridge: boolean,
    bridgeStyle: 'concrete' | 'steel_arch' | 'viaduct' | undefined,
    layerOffset: number,
    ctrlX?: number,
    ctrlZ?: number,
  ): void => {
    const straightLen = Math.hypot(x2 - x1, z2 - z1);
    if (straightLen < 0.25) return;
    const isCurved = ctrlX !== undefined && ctrlZ !== undefined;
    const hasSlope = Math.abs(y2 - y1) > 0.2;
    const segs = isCurved || hasSlope ? 28 : 6;
    const halfW = width * 0.5;
    const mat = oneWay
      ? lanesTotal >= 2
        ? roadMatOneWay2
        : roadMatOneWay1
      : lanesTotal >= 3
      ? roadMatHighway
      : roadMatV;
    const repeatY = mat.map && mat.map.repeat.y > 0 ? mat.map.repeat.y : 1;
    const tileWorldLength = 12.5 * repeatY;

    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const samples: Array<{ x: number; y: number; z: number; tx: number; ty: number; tz: number }> = [];
    let arcDist = 0;
    let prevX = x1;
    let prevZ = z1;

    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const s = samplePathPoint(x1, y1, z1, x2, y2, z2, t, straightLen, ctrlX, ctrlZ);
      samples.push(s);
      if (i > 0) {
        arcDist += Math.hypot(s.x - prevX, s.z - prevZ);
      }
      prevX = s.x;
      prevZ = s.z;

      const rx = -s.tz * halfW;
      const rz = s.tx * halfW;
      const sy = s.y + 0.016 + layerOffset;

      const nx = -s.tx * s.ty;
      const nz = -s.tz * s.ty;
      const nLen = Math.hypot(nx, 1, nz) || 1;

      positions.push(s.x - rx, sy, s.z - rz);
      positions.push(s.x + rx, sy, s.z + rz);
      normals.push(nx / nLen, 1 / nLen, nz / nLen, nx / nLen, 1 / nLen, nz / nLen);

      const v = arcDist / tileWorldLength;
      uvs.push(0, v, 1, v);

      if (i < segs) {
        const base = i * 2;
        indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 0;
    mesh.receiveShadow = true;
    freezeStatic(mesh);
    hierarchy.world.roads.add(mesh);

    // One-way lane chevron markers
    if (oneWay) {
      const arrowCount = Math.max(1, Math.floor(arcDist / 24));
      for (let aIdx = 1; aIdx <= arrowCount; aIdx++) {
        const idxS = Math.min(segs, Math.max(0, Math.round((aIdx / (arrowCount + 1)) * segs)));
        const pt = samples[idxS];
        const bar = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.012, 2.6), oneWayArrowMat);
        bar.position.set(pt.x, pt.y + 0.032, pt.z);
        bar.rotation.y = Math.atan2(pt.tx, pt.tz);
        bar.renderOrder = 2;
        freezeStatic(bar);
        hierarchy.world.roads.add(bar);
      }
    }

    // Elevated bridge box-girder underside, jersey guardrails, piers, and optional steel arches
    const maxElev = Math.max(y1, y2);
    if (isBridge || maxElev > roadY + 0.35) {
      const deckThick = 0.88;
      const gPos: number[] = [];
      const gIdx: number[] = [];
      const deckW = halfW + 0.45;

      // Extrude left/right side walls + bottom soffit along samples with outward CCW winding
      for (let i = 0; i <= segs; i++) {
        const s = samples[i];
        const rx = -s.tz * deckW;
        const rz = s.tx * deckW;
        const topY = s.y - 0.005;
        const botY = topY - deckThick;

        // 4 ring vertices: topL(0), topR(1), botR(2), botL(3)
        gPos.push(
          s.x - rx, topY, s.z - rz,
          s.x + rx, topY, s.z + rz,
          s.x + rx * 0.88, botY, s.z + rz * 0.88,
          s.x - rx * 0.88, botY, s.z - rz * 0.88,
        );
        if (i < segs) {
          const a0 = i * 4;
          const b0 = (i + 1) * 4;
          // Right side (outward)
          gIdx.push(a0 + 1, a0 + 2, b0 + 1, a0 + 2, b0 + 2, b0 + 1);
          // Bottom soffit (-Y outward)
          gIdx.push(a0 + 2, a0 + 3, b0 + 2, a0 + 3, b0 + 3, b0 + 2);
          // Left side (outward)
          gIdx.push(a0 + 3, a0 + 0, b0 + 3, a0 + 0, b0 + 0, b0 + 3);
        }
      }
      // End caps at i=0 and i=segs
      const lastG = segs * 4;
      gIdx.push(0, 3, 1, 1, 3, 2);
      gIdx.push(lastG + 0, lastG + 1, lastG + 3, lastG + 1, lastG + 2, lastG + 3);

      const girderGeo = new THREE.BufferGeometry();
      girderGeo.setAttribute('position', new THREE.Float32BufferAttribute(gPos, 3));
      girderGeo.setIndex(gIdx);
      const flatGirderGeo = girderGeo.toNonIndexed();
      girderGeo.dispose();
      flatGirderGeo.computeVertexNormals();
      const girderMesh = new THREE.Mesh(flatGirderGeo, bridgeConcreteMat);
      girderMesh.castShadow = true;
      girderMesh.receiveShadow = true;
      freezeStatic(girderMesh);
      hierarchy.world.roads.add(girderMesh);

      // Left and right Jersey parapet guardrails
      for (const side of [-1, 1] as const) {
        const railPos: number[] = [];
        const railIdx: number[] = [];
        const innerOff = side * (halfW + 0.05);
        const outerOff = side * (halfW + 0.42);
        const railH = 0.78;
        for (let i = 0; i <= segs; i++) {
          const s = samples[i];
          const inX = s.x - s.tz * innerOff;
          const inZ = s.z + s.tx * innerOff;
          const outX = s.x - s.tz * outerOff;
          const outZ = s.z + s.tx * outerOff;
          const baseY = s.y - 0.005;
          const topY = s.y + railH;

          // 4 corners: inBot(0), outBot(1), outTop(2), inTop(3)
          railPos.push(
            inX, baseY, inZ,
            outX, baseY, outZ,
            outX, topY, outZ,
            inX, topY, inZ,
          );
          if (i < segs) {
            const a0 = i * 4;
            const b0 = (i + 1) * 4;
            if (side > 0) {
              railIdx.push(a0 + 1, b0 + 1, a0 + 2, a0 + 2, b0 + 1, b0 + 2);
              railIdx.push(a0 + 2, b0 + 2, a0 + 3, a0 + 3, b0 + 2, b0 + 3);
              railIdx.push(a0 + 3, b0 + 3, a0 + 0, a0 + 0, b0 + 3, b0 + 0);
            } else {
              railIdx.push(a0 + 1, a0 + 2, b0 + 1, a0 + 2, b0 + 2, b0 + 1);
              railIdx.push(a0 + 2, a0 + 3, b0 + 2, a0 + 3, b0 + 3, b0 + 2);
              railIdx.push(a0 + 3, a0 + 0, b0 + 3, a0 + 0, b0 + 0, b0 + 3);
            }
          }
        }
        const lastR = segs * 4;
        if (side > 0) {
          railIdx.push(0, 1, 3, 1, 2, 3);
          railIdx.push(lastR + 0, lastR + 3, lastR + 1, lastR + 1, lastR + 3, lastR + 2);
        } else {
          railIdx.push(0, 3, 1, 1, 3, 2);
          railIdx.push(lastR + 0, lastR + 1, lastR + 3, lastR + 1, lastR + 2, lastR + 3);
        }
        const railGeo = new THREE.BufferGeometry();
        railGeo.setAttribute('position', new THREE.Float32BufferAttribute(railPos, 3));
        railGeo.setIndex(railIdx);
        const flatRailGeo = railGeo.toNonIndexed();
        railGeo.dispose();
        flatRailGeo.computeVertexNormals();
        const railMesh = new THREE.Mesh(flatRailGeo, guardrailMat);
        railMesh.castShadow = true;
        railMesh.receiveShadow = true;
        freezeStatic(railMesh);
        hierarchy.world.roads.add(railMesh);
      }

      // Support piers along span (skipping ground road clearances)
      const pierCount = Math.max(2, Math.floor(arcDist / 26));
      for (let pIdx = 1; pIdx < pierCount; pIdx++) {
        const sIdx = Math.round((pIdx / pierCount) * segs);
        const pt = samples[sIdx];
        const pierTopY = pt.y - deckThick;
        const groundY = map.surfaceHeights.terrain;
        const pierH = pierTopY - groundY;
        if (pierH < 1.6) continue;

        let blockedByGroundRoad = false;
        for (const ge of groundEdges) {
          const hit = distToEdge2D(pt.x, pt.z, ge.ax, ge.az, ge.bx, ge.bz, ge.ctrlX, ge.ctrlZ);
          if (hit.distSq < (ge.halfW + 1.8) ** 2) {
            blockedByGroundRoad = true;
            break;
          }
        }
        if (blockedByGroundRoad) continue;

        const pierCap = new THREE.Mesh(
          new THREE.BoxGeometry(width * 0.86, 0.72, 1.85),
          bridgeConcreteMat,
        );
        pierCap.position.set(pt.x, pierTopY - 0.36, pt.z);
        pierCap.rotation.y = Math.atan2(pt.tx, pt.tz);
        pierCap.castShadow = true;
        pierCap.receiveShadow = true;
        freezeStatic(pierCap);
        hierarchy.world.roads.add(pierCap);

        const colOffset = Math.max(2.2, halfW * 0.48);
        for (const side of [-1, 1] as const) {
          const col = new THREE.Mesh(
            new THREE.CylinderGeometry(0.65, 0.78, pierH, 10),
            bridgeConcreteMat,
          );
          col.position.set(
            pt.x - pt.tz * side * colOffset,
            groundY + pierH * 0.5,
            pt.z + pt.tx * side * colOffset,
          );
          col.castShadow = true;
          col.receiveShadow = true;
          freezeStatic(col);
          hierarchy.world.roads.add(col);
        }
      }

      // Optional twin steel parabolic arch ribs & vertical hangers
      if (bridgeStyle === 'steel_arch') {
        const archHeight = 10.5;
        for (const side of [-1, 1] as const) {
          const archOff = side * (halfW + 0.25);
          const archCurvePts: THREE.Vector3[] = [];
          for (let i = 0; i <= segs; i++) {
            const t = i / segs;
            const pt = samples[i];
            const arcLift = Math.sin(t * Math.PI) * archHeight;
            const ax = pt.x - pt.tz * archOff;
            const az = pt.z + pt.tx * archOff;
            archCurvePts.push(new THREE.Vector3(ax, pt.y + arcLift, az));

            if (i >= 3 && i <= segs - 3 && i % 3 === 0 && arcLift > 1.2) {
              const hanger = new THREE.Mesh(
                new THREE.CylinderGeometry(0.06, 0.06, arcLift, 6),
                guardrailMat,
              );
              hanger.position.set(ax, pt.y + arcLift * 0.5, az);
              hanger.castShadow = true;
              freezeStatic(hanger);
              hierarchy.world.roads.add(hanger);
            }
          }
          const archCurve = new THREE.CatmullRomCurve3(archCurvePts);
          const archTube = new THREE.Mesh(
            new THREE.TubeGeometry(archCurve, 24, 0.42, 8, false),
            bridgeSteelMat,
          );
          archTube.castShadow = true;
          freezeStatic(archTube);
          hierarchy.world.roads.add(archTube);
        }
      }
    }
  };

  map.roadNetwork.edges.forEach((edge, idx) => {
    const a = nodeById.get(edge.from);
    const b = nodeById.get(edge.to);
    if (!a || !b) return;
    const width = edge.roadWidth ?? roadWidth;
    const lanesTotal =
      (edge.lanesForward ?? (width >= 16 ? 2 : 1)) +
      (edge.oneWay ? 0 : edge.lanesBackward ?? (width >= 16 ? 2 : 1));
    addRoadRibbon(
      a.x,
      a.y ?? roadY,
      a.z,
      b.x,
      b.y ?? roadY,
      b.z,
      width,
      lanesTotal,
      edge.oneWay === true,
      edge.isBridge === true,
      edge.bridgeStyle,
      (idx % 4) * 0.0015,
      edge.ctrlX,
      edge.ctrlZ,
    );
  });

  if (map.roadNetwork.extraStrips) {
    map.roadNetwork.extraStrips.forEach((s, idx) => {
      addRoadRibbon(
        s.x1,
        roadY,
        s.z1,
        s.x2,
        roadY,
        s.z2,
        roadWidth,
        2,
        false,
        false,
        undefined,
        0.006 + (idx % 2) * 0.0015,
      );
    });
  }

  const stopBarMat = new THREE.MeshBasicMaterial({
    color: 0xf8fafc,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  const yieldBarMat = new THREE.MeshBasicMaterial({
    color: 0xf59e0b,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });

  // Stitched smooth intersection apron meshes & beveled edge connections
  for (const node of map.roadNetwork.nodes) {
    const nodeY = node.y ?? roadY;
    const rawIncident: Array<{
      tx: number;
      tz: number;
      angle: number;
      halfW: number;
      edgeY: number;
      fromEdge: boolean;
      armDist: number;
    }> = [];

    for (const edge of map.roadNetwork.edges) {
      if (edge.from !== node.id && edge.to !== node.id) continue;
      const isFrom = edge.from === node.id;
      const other = nodeById.get(isFrom ? edge.to : edge.from);
      if (!other) continue;
      const halfW = (edge.roadWidth ?? roadWidth) * 0.5;
      let tx: number;
      let tz: number;
      if (edge.ctrlX !== undefined && edge.ctrlZ !== undefined) {
        const s = sampleEdgeBezier(
          node.x,
          node.z,
          other.x,
          other.z,
          edge.ctrlX,
          edge.ctrlZ,
          0.06,
        );
        tx = s.tx;
        tz = s.tz;
      } else {
        const dx = other.x - node.x;
        const dz = other.z - node.z;
        const l = Math.hypot(dx, dz) || 1;
        tx = dx / l;
        tz = dz / l;
      }
      rawIncident.push({
        tx,
        tz,
        angle: Math.atan2(tz, tx),
        halfW,
        edgeY: other.y ?? roadY,
        fromEdge: true,
        armDist: halfW * 1.04,
      });
    }

    // Also include matching extraStrips endpoints so grid border nodes stitch cleanly on all sides
    if (map.roadNetwork.extraStrips) {
      for (const strip of map.roadNetwork.extraStrips) {
        let ox: number | null = null;
        let oz: number | null = null;
        if (Math.hypot(strip.x1 - node.x, strip.z1 - node.z) < 0.5) {
          ox = strip.x2;
          oz = strip.z2;
        } else if (Math.hypot(strip.x2 - node.x, strip.z2 - node.z) < 0.5) {
          ox = strip.x1;
          oz = strip.z1;
        }
        if (ox !== null && oz !== null) {
          const dx = ox - node.x;
          const dz = oz - node.z;
          const l = Math.hypot(dx, dz) || 1;
          rawIncident.push({
            tx: dx / l,
            tz: dz / l,
            angle: Math.atan2(dz, dx),
            halfW: roadWidth * 0.5,
            edgeY: nodeY,
            fromEdge: false,
            armDist: roadWidth * 0.52,
          });
        }
      }
    }

    rawIncident.sort((i1, i2) => i1.angle - i2.angle);
    const incident: typeof rawIncident = [];
    for (const arm of rawIncident) {
      const prev = incident[incident.length - 1];
      if (prev && Math.abs(arm.angle - prev.angle) < 0.14) {
        if (arm.halfW > prev.halfW || arm.fromEdge) {
          incident[incident.length - 1] = {
            ...arm,
            halfW: Math.max(prev.halfW, arm.halfW),
            fromEdge: prev.fromEdge || arm.fromEdge,
          };
        }
      } else {
        incident.push(arm);
      }
    }
    if (incident.length > 1) {
      const wrapDiff = Math.PI * 2 - (incident[incident.length - 1].angle - incident[0].angle);
      if (wrapDiff < 0.14) {
        const last = incident.pop()!;
        incident[0] = {
          ...incident[0],
          halfW: Math.max(incident[0].halfW, last.halfW),
          fromEdge: incident[0].fromEdge || last.fromEdge,
        };
      }
    }

    // Ensure each arm's pad extent covers adjacent perpendicular/angled arms so road lines terminate cleanly outside the junction
    for (let i = 0; i < incident.length; i++) {
      const cur = incident[i];
      let reqDist = Math.max(cur.halfW * 1.04, roadWidth * 0.52);
      for (let j = 0; j < incident.length; j++) {
        if (i === j) continue;
        const other = incident[j];
        const dot = Math.abs(cur.tx * other.tx + cur.tz * other.tz);
        if (dot < 0.72) {
          const sinA = Math.max(0.55, Math.sqrt(Math.max(0, 1 - dot * dot)));
          reqDist = Math.max(reqDist, other.halfW / sinA + 0.35);
        }
      }
      cur.armDist = reqDist;
    }

    const isOrthoFourWay =
      incident.length === 4 &&
      incident.every((arm, idx) => {
        const nxt = incident[(idx + 1) % 4];
        const dot = arm.tx * nxt.tx + arm.tz * nxt.tz;
        return Math.abs(arm.edgeY - nodeY) < 0.25 && Math.abs(dot) < 0.08;
      });

    const isCollinearJoin =
      incident.length === 2 &&
      node.nodeType === 'join' &&
      incident[0].tx * incident[1].tx + incident[0].tz * incident[1].tz < -0.92 &&
      Math.abs(incident[0].halfW - incident[1].halfW) < 0.3;

    const padY = nodeY + 0.026;

    if (isCollinearJoin) {
      // Smooth continuous join (e.g., bridge crown or highway segment seam): ribbons already join flush
      continue;
    } else if (isOrthoFourWay) {
      const width02 = Math.max(incident[0].halfW, incident[2].halfW) * 2;
      const width13 = Math.max(incident[1].halfW, incident[3].halfW) * 2;
      const nearlySquare = Math.abs(width02 - width13) <= 4.5;
      const padMat = node.hasCrosswalk === true && nearlySquare ? interMat : plainRoadNodeMat;
      const padGeo = new THREE.PlaneGeometry(width13 * 1.02, width02 * 1.02).rotateX(-Math.PI / 2);
      const pad = new THREE.Mesh(padGeo, padMat);
      pad.position.set(node.x, padY, node.z);
      pad.rotation.y = -incident[0].angle;
      pad.renderOrder = 1;
      pad.receiveShadow = true;
      freezeStatic(pad);
      hierarchy.world.roads.add(pad);
    } else if (incident.length >= 2) {
      // Custom stitched polygon apron spanning exact arm widths & square/miter corner intersections
      const ringPts: Array<{ x: number; z: number }> = [];
      for (let i = 0; i < incident.length; i++) {
        const cur = incident[i];
        const nxt = incident[(i + 1) % incident.length];
        const rx = -cur.tz;
        const rz = cur.tx;
        const armDist = cur.armDist;
        ringPts.push({
          x: node.x + cur.tx * armDist - rx * cur.halfW,
          z: node.z + cur.tz * armDist - rz * cur.halfW,
        });
        ringPts.push({
          x: node.x + cur.tx * armDist + rx * cur.halfW,
          z: node.z + cur.tz * armDist + rz * cur.halfW,
        });

        // Miter vertex between adjacent arms only when exterior span fits cleanly without crossing
        const curR = { x: cur.tx * armDist + rx * cur.halfW, z: cur.tz * armDist + rz * cur.halfW };
        const nrx = -nxt.tz;
        const nrz = nxt.tx;
        const nxtDist = nxt.armDist;
        const nxtL = { x: nxt.tx * nxtDist - nrx * nxt.halfW, z: nxt.tz * nxtDist - nrz * nxt.halfW };
        const crossCurNext = curR.x * nxtL.z - curR.z * nxtL.x;
        if (crossCurNext > 0.5) {
          const midX = (curR.x + nxtL.x) * 0.5;
          const midZ = (curR.z + nxtL.z) * 0.5;
          const midLen = Math.hypot(midX, midZ);
          if (midLen > 0.5) {
            const cosTheta = THREE.MathUtils.clamp(cur.tx * nxt.tx + cur.tz * nxt.tz, -0.99, 0.99);
            const halfTheta = Math.acos(cosTheta) * 0.5;
            const miterScale = Math.min(1.42, 1 / Math.max(0.68, Math.sin(halfTheta)));
            const targetR = Math.max(cur.halfW, nxt.halfW) * miterScale;
            ringPts.push({
              x: node.x + (midX / midLen) * targetR,
              z: node.z + (midZ / midLen) * targetR,
            });
          }
        }
      }

      // Sort radially around node center by angle so triangle fan is strictly planar & +Y upward
      ringPts.sort((p1, p2) => Math.atan2(p1.z - node.z, p1.x - node.x) - Math.atan2(p2.z - node.z, p2.x - node.x));

      const posArr: number[] = [node.x, padY, node.z];
      const normArr: number[] = [0, 1, 0];
      const uvArr: number[] = [0.5, 0.5];
      const idxArr: number[] = [];
      const uvScale = Math.max(12, roadWidth * 1.15);

      for (let pIdx = 0; pIdx < ringPts.length; pIdx++) {
        const pt = ringPts[pIdx];
        posArr.push(pt.x, padY, pt.z);
        normArr.push(0, 1, 0);
        uvArr.push(0.5 + (pt.x - node.x) / uvScale, 0.5 + (pt.z - node.z) / uvScale);
        const nextV = pIdx === ringPts.length - 1 ? 1 : pIdx + 2;
        idxArr.push(0, nextV, pIdx + 1);
      }

      const padGeo = new THREE.BufferGeometry();
      padGeo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
      padGeo.setAttribute('normal', new THREE.Float32BufferAttribute(normArr, 3));
      padGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvArr, 2));
      padGeo.setIndex(idxArr);

      const pad = new THREE.Mesh(padGeo, plainRoadNodeMat);
      pad.renderOrder = 1;
      pad.receiveShadow = true;
      freezeStatic(pad);
      hierarchy.world.roads.add(pad);
    } else {
      const padGeo = new THREE.CircleGeometry(roadWidth * 0.54, 16).rotateX(-Math.PI / 2);
      const pad = new THREE.Mesh(padGeo, plainRoadNodeMat);
      pad.position.set(node.x, padY, node.z);
      pad.renderOrder = 1;
      pad.receiveShadow = true;
      freezeStatic(pad);
      hierarchy.world.roads.add(pad);
    }

    // Per-arm variable-width crosswalk zebra markings (for non-grid junctions) & stop/yield bars
    const drawProceduralCrosswalk = node.hasCrosswalk === true && !isOrthoFourWay;
    if (
      node.nodeType !== 'join' &&
      (drawProceduralCrosswalk || node.priority === 'stop' || node.priority === 'yield')
    ) {
      for (const arm of incident) {
        if (!arm.fromEdge) continue;
        const armR = arm.armDist;
        const rx = -arm.tz;
        const rz = arm.tx;
        if (drawProceduralCrosswalk) {
          const stripeCount = Math.max(4, Math.floor((arm.halfW * 1.7) / 1.4));
          const span = arm.halfW * 1.68;
          for (let sIdx = 0; sIdx < stripeCount; sIdx++) {
            const lat = -span * 0.5 + ((sIdx + 0.5) / stripeCount) * span;
            const stripe = new THREE.Mesh(
              new THREE.BoxGeometry(0.55, 0.01, 2.35),
              crosswalkStripeMat,
            );
            stripe.position.set(
              node.x + arm.tx * (armR + 0.55) + rx * lat,
              nodeY + 0.034,
              node.z + arm.tz * (armR + 0.55) + rz * lat,
            );
            stripe.rotation.y = Math.atan2(arm.tx, arm.tz);
            stripe.renderOrder = 2;
            freezeStatic(stripe);
            hierarchy.world.roads.add(stripe);
          }
        }
        if (node.priority === 'stop' || node.priority === 'yield') {
          const barMat = node.priority === 'stop' ? stopBarMat : yieldBarMat;
          const barDist = armR + (node.hasCrosswalk ? 2.25 : 0.75);
          const barW = arm.halfW * 0.88;
          const bar = new THREE.Mesh(new THREE.BoxGeometry(barW, 0.012, 0.42), barMat);
          bar.position.set(
            node.x + arm.tx * barDist - rx * (arm.halfW * 0.5),
            nodeY + 0.035,
            node.z + arm.tz * barDist - rz * (arm.halfW * 0.5),
          );
          bar.rotation.y = Math.atan2(arm.tx, arm.tz);
          bar.renderOrder = 2;
          freezeStatic(bar);
          hierarchy.world.roads.add(bar);
        }
      }
    }
  }

  const sidewalkMat = new THREE.MeshStandardMaterial({
    map: textures.sidewalkPaver,
    roughnessMap: textures.roughnessConcrete,
    roughness: 0.88,
    metalness: 0.03,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  let apronMaterial = new THREE.MeshStandardMaterial({
    color: 0x475569,
    roughnessMap: textures.roughnessAsphalt,
    roughness: 0.86,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const stripeMat = new THREE.MeshBasicMaterial({
    color: 0xfacc15,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const stripeGeo = new THREE.BoxGeometry(7.2, 0.016, 0.2);

  let sidewalkLayerIdx = 0;
  for (const zDef of map.zones) {
    if (zDef.kind === 'apron') {
      const apron = new THREE.Mesh(
        new THREE.BoxGeometry(zDef.width, zDef.height, zDef.depth),
        apronMaterial,
      );
      apron.position.set(zDef.cx, zDef.height * 0.5, zDef.cz);
      apron.rotation.y = zDef.rotationY ?? 0;
      apron.renderOrder = 1;
      apron.receiveShadow = true;
      freezeStatic(apron);
      hierarchy.world.roads.add(apron);

      const bayX = zDef.cx + 3.0;
      const spanZ = Math.max(12, zDef.depth - 8);
      for (let i = 0; i < 8; i++) {
        const line = new THREE.Mesh(stripeGeo, stripeMat);
        const sz = zDef.cz - spanZ * 0.5 + (i + 0.5) * (spanZ / 8);
        line.position.set(bayX, zDef.height + 0.014, sz);
        line.renderOrder = 2;
        freezeStatic(line);
        hierarchy.world.roads.add(line);
      }
    } else if (zDef.kind === 'park') {
      const lawn = new THREE.Mesh(
        new THREE.BoxGeometry(zDef.width, zDef.height, zDef.depth),
        new THREE.MeshStandardMaterial({
          color: zDef.color ? parseInt(zDef.color.replace('#', ''), 16) : 0x3f623d,
          roughnessMap: textures.roughnessConcrete,
          roughness: 0.95,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
      );
      lawn.position.set(zDef.cx, zDef.height * 0.5 + 0.11, zDef.cz);
      lawn.rotation.y = zDef.rotationY ?? 0;
      lawn.renderOrder = 1;
      lawn.receiveShadow = true;
      freezeStatic(lawn);
      hierarchy.world.terrain.add(lawn);
    } else {
      const slab = new THREE.Mesh(
        new THREE.BoxGeometry(zDef.width, zDef.height, zDef.depth),
        sidewalkMat,
      );
      slab.position.set(zDef.cx, zDef.height * 0.5 + (sidewalkLayerIdx % 4) * 0.0008, zDef.cz);
      sidewalkLayerIdx += 1;
      slab.rotation.y = zDef.rotationY ?? 0;
      slab.renderOrder = 1;
      slab.receiveShadow = true;
      freezeStatic(slab);
      hierarchy.world.terrain.add(slab);
    }
  }

  const buildingCacheMats = new Map<string, THREE.Material>();

  const instantiateBuildingFromPack = (
    b: MapBuildingDef,
    idx: number,
  ): THREE.Object3D | null => {
    if (!assets) return null;
    const styleKey = b.facadeStyle ?? 'concrete';
    const mappedModelId =
      b.modelRef ??
      assets.config.world.buildingModels?.[styleKey] ??
      assets.config.world.buildingModels?.concrete ??
      'building_concrete';
    const modelDef = assets.models[mappedModelId];
    if (!modelDef) {
      if (b.modelRef) {
        onAssetIssue?.({
          severity: 'error',
          category: 'model',
          id: b.modelRef,
          path: `map.building:${b.id}`,
          message: `Building "${b.id}" references missing model "${b.modelRef}"`,
        });
      }
      return null;
    }

    // Rotate facade textures cleanly per building index if generic style
    let texOverrides: Record<string, string> | undefined;
    if (!b.modelRef && styleKey === 'storefront' && !b.hasAwning) {
      const upperCycle = ['facade_concrete', 'facade_brick', 'facade_office'];
      texOverrides = { facade: upperCycle[idx % upperCycle.length] };
    } else if (
      !b.modelRef &&
      (styleKey === 'brick' || styleKey === 'concrete' || styleKey === 'limestone' || styleKey === 'office') &&
      Object.keys(modelDef.materials).length === 2
    ) {
      const matKeys = Object.keys(modelDef.materials);
      if (matKeys[0] && modelDef.materials[matKeys[0]].textureRef) {
        texOverrides = { [matKeys[0]]: modelDef.materials[matKeys[0]].textureRef! };
      }
    }

    const built = buildJsonModel(
      modelDef,
      textures.byId,
      undefined,
      texOverrides,
      textures.magentaFallback,
      (missingTex) => {
        onAssetIssue?.({
          severity: 'error',
          category: 'texture',
          id: missingTex,
          path: `map.building:${b.id}`,
          message: `Texture "${missingTex}" referenced by "${mappedModelId}" is missing`,
        });
      },
      assets.materials,
    );

    // Optional HVAC toggle on storefront/office roof if flagged false
    if (b.hasHvac === false) {
      const hvacObj = built.root.getObjectByName('rooftop_hvac') ?? built.root.getObjectByName('hvac_unit');
      if (hvacObj) hvacObj.visible = false;
    }

    // Fit model root to [b.width, b.height, b.depth] cleanly (keeping base at local y=0)
    const isBeacon = styleKey === 'beacon';
    const isFountain = styleKey === 'fountain' || b.kind === 'fountain';
    if (isBeacon) {
      built.root.scale.set(1, Math.max(0.5, b.height), 1);
    } else if (isFountain) {
      const rSpan = Math.min(b.width, b.depth);
      built.root.scale.set(rSpan, Math.max(2.5, b.height), rSpan);
    } else {
      built.root.updateMatrixWorld(true);
      _box3.setFromObject(built.root);
      _box3.getSize(_size3);
      const sx = _size3.x > 0.05 ? b.width / _size3.x : b.width;
      const sy = _size3.y > 0.05 ? b.height / _size3.y : b.height;
      const sz = _size3.z > 0.05 ? b.depth / _size3.z : b.depth;
      built.root.scale.set(sx, sy, sz);
    }

    built.root.traverse((ch) => {
      ch.userData.mapBuildingId = b.id;
    });
    return built.root;
  };

  const fallbackBrickMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughnessMap: textures.roughnessConcrete,
    roughness: 0.82,
  });
  buildingCacheMats.set('fallback', fallbackBrickMat);

  map.buildings.forEach((b, idx) => {
    const rotY = b.rotationY ?? 0;
    const baseY = b.baseY ?? map.surfaceHeights.sidewalk;

    const modelObj = instantiateBuildingFromPack(b, idx);
    if (modelObj) {
      modelObj.position.set(b.cx, baseY, b.cz);
      modelObj.rotation.y = rotY;
      modelObj.userData.mapBuildingId = b.id;
      freezeStatic(modelObj);
      hierarchy.world.buildings.add(modelObj);
      buildingMeshesById.set(b.id, modelObj);
    } else {
      const fallbackMesh = new THREE.Mesh(
        new THREE.BoxGeometry(b.width, b.height, b.depth),
        fallbackBrickMat,
      );
      fallbackMesh.position.set(b.cx, baseY + b.height * 0.5, b.cz);
      fallbackMesh.rotation.y = rotY;
      fallbackMesh.castShadow = true;
      fallbackMesh.receiveShadow = true;
      fallbackMesh.userData.mapBuildingId = b.id;
      freezeStatic(fallbackMesh);
      hierarchy.world.buildings.add(fallbackMesh);
      buildingMeshesById.set(b.id, fallbackMesh);
    }

    if (b.collidable) {
      const obsW = b.hasAwning || b.facadeStyle === 'storefront' ? b.width + 0.5 : b.width;
      const obsD = b.hasAwning || b.facadeStyle === 'storefront' ? b.depth + 0.5 : b.depth;
      const obsKind =
        b.facadeStyle === 'fountain' || b.kind === 'fountain'
          ? 'fountain'
          : b.kind === 'station' || b.facadeStyle === 'station_hall' || b.facadeStyle === 'station_glass' || b.facadeStyle === 'trim'
          ? 'station'
          : 'building';
      obstacles.push(makeObstacleBox(b.cx, b.cz, obsW, obsD, obsKind, rotY));
    }
  });

  // Dynamic model-driven map objects (e.g. benches, bollards, barriers, custom buildings/props)
  if (map.objects && map.objects.length > 0) {
    for (const objDef of map.objects) {
      const modelDef = assets?.models[objDef.modelRef];
      const built = modelDef
        ? buildJsonModel(
            modelDef,
            textures.byId,
            undefined,
            undefined,
            textures.magentaFallback,
            (missingTex) => {
              onAssetIssue?.({
                severity: 'error',
                category: 'texture',
                id: missingTex,
                path: `map.object:${objDef.id}`,
                message: `Texture "${missingTex}" referenced by "${objDef.modelRef}" is missing (magenta fallback applied)`,
              });
            },
            assets?.materials,
          )
        : (() => {
            onAssetIssue?.({
              severity: 'error',
              category: 'model',
              id: objDef.modelRef,
              path: `map.object:${objDef.id}`,
              message: `Map object "${objDef.id}" references missing model "${objDef.modelRef}"`,
            });
            return buildMagentaCubeModel(objDef.modelRef, [1.5, 1.5, 1.5]);
          })();

      const scale = objDef.scale ?? 1;
      const baseY = objDef.y ?? getSurfaceHeight(objDef.x, objDef.z, map);
      const rotY = objDef.rotationY ?? 0;

      built.root.position.set(objDef.x, baseY, objDef.z);
      built.root.rotation.y = rotY;
      built.root.scale.setScalar(scale);
      built.root.userData.mapObjectId = objDef.id;
      built.root.traverse((ch) => {
        ch.userData.mapObjectId = objDef.id;
      });
      freezeStatic(built.root);
      hierarchy.world.buildings.add(built.root);
      objectMeshesById.set(objDef.id, built.root);

      const isParkingBay =
        objDef.flags?.parkingBay === true ||
        objDef.flags?.kind === 'parkingBay' ||
        objDef.modelRef === 'parking_bay';
      const isCollidable = isParkingBay
        ? objDef.collidable === true
        : (objDef.collidable ?? modelDef?.flags?.collidable ?? true);
      if (isCollidable) {
        let obsW = objDef.hitboxWidth;
        let obsD = objDef.hitboxDepth;
        if (obsW === undefined || obsD === undefined) {
          built.root.updateMatrixWorld(true);
          _box3.setFromObject(built.root);
          _box3.getSize(_size3);
          obsW = Math.max(0.5, _size3.x);
          obsD = Math.max(0.5, _size3.z);
        }
        obstacles.push(
          makeObstacleBox(objDef.x, objDef.z, obsW, obsD, 'prop', rotY),
        );
      }
    }
  }

  // Procedural road signs (breakable & collidable)
  if (map.signs && map.signs.length > 0) {
    buildRoadSigns(hierarchy, map, signMeshesById, obstacles, breakableProps, assets, textures);
  }

  // Precinct main glass entrance doors (non-collidable entry/exit portal)
  const doorSpec = getPrecinctDoorPos(map, assets?.config);
  const doorGroup = new THREE.Group();
  doorGroup.name = 'precinctDoors';
  doorGroup.userData.precinctDoors = true;
  doorGroup.position.set(doorSpec.x, doorSpec.y, doorSpec.z);
  doorGroup.rotation.y = doorSpec.rotationY;

  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    metalness: 0.72,
    roughness: 0.3,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x38bdf8,
    emissive: 0x0ea5e9,
    emissiveIntensity: 0.28,
    transparent: true,
    opacity: 0.58,
    roughness: 0.14,
    metalness: 0.25,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0xfacc15,
    emissive: 0xd97706,
    emissiveIntensity: 0.22,
    roughness: 0.4,
  });

  const leftJamb = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.75, 0.28), frameMat);
  leftJamb.position.set(-1.35, 1.375, 0);
  const rightJamb = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.75, 0.28), frameMat);
  rightJamb.position.set(1.35, 1.375, 0);
  const transom = new THREE.Mesh(new THREE.BoxGeometry(2.96, 0.26, 0.34), frameMat);
  transom.position.set(0, 2.72, 0);
  const canopy = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.12, 0.9), trimMat);
  canopy.position.set(0, 2.9, 0.35);
  const leftLeaf = new THREE.Mesh(new THREE.BoxGeometry(1.18, 2.5, 0.08), glassMat);
  leftLeaf.position.set(-0.63, 1.25, 0);
  const rightLeaf = new THREE.Mesh(new THREE.BoxGeometry(1.18, 2.5, 0.08), glassMat);
  rightLeaf.position.set(0.63, 1.25, 0);
  const threshold = new THREE.Mesh(
    new THREE.BoxGeometry(2.8, 0.03, 0.85),
    new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.7 }),
  );
  threshold.position.set(0, 0.015, 0.2);

  doorGroup.add(leftJamb, rightJamb, transom, canopy, leftLeaf, rightLeaf, threshold);
  doorGroup.traverse((ch) => {
    ch.userData.precinctDoors = true;
  });
  freezeStatic(doorGroup);
  hierarchy.world.buildings.add(doorGroup);

  buildInstancedTrees(hierarchy, treePalette, map.trees, assets, textures);
  buildBreakableStreetlights(hierarchy, map.streetlights, textures, obstacles, breakableProps, assets);

  return {
    obstacles,
    breakableProps,
    roadMaterials: [roadMatV, roadMatH, roadMatHighway, roadMatOneWay1, roadMatOneWay2, interMat, plainRoadNodeMat],
    sidewalkMaterial: sidewalkMat,
    apronMaterial,
    buildingMeshesById,
    objectMeshesById,
    signMeshesById,
  };
}

function getSignVisualSpec(sign: MapRoadSignDef): {
  shape: 'octagon' | 'triangle' | 'rect' | 'circle';
  bgColor: string;
  borderColor: string;
  textColor: string;
  plateW: number;
  plateH: number;
} {
  switch (sign.style) {
    case 'stop':
      return {
        shape: 'octagon',
        bgColor: sign.bgColor ?? '#dc2626',
        borderColor: sign.borderColor ?? '#ffffff',
        textColor: sign.textColor ?? '#ffffff',
        plateW: 0.78,
        plateH: 0.78,
      };
    case 'yield':
      return {
        shape: 'triangle',
        bgColor: sign.bgColor ?? '#f8fafc',
        borderColor: sign.borderColor ?? '#dc2626',
        textColor: sign.textColor ?? '#0f172a',
        plateW: 0.82,
        plateH: 0.74,
      };
    case 'speed_limit':
      return {
        shape: 'rect',
        bgColor: sign.bgColor ?? '#f8fafc',
        borderColor: sign.borderColor ?? '#0f172a',
        textColor: sign.textColor ?? '#0f172a',
        plateW: 0.66,
        plateH: 0.86,
      };
    case 'one_way':
      return {
        shape: 'rect',
        bgColor: sign.bgColor ?? '#0f172a',
        borderColor: sign.borderColor ?? '#f8fafc',
        textColor: sign.textColor ?? '#ffffff',
        plateW: 0.92,
        plateH: 0.42,
      };
    case 'street_name':
      return {
        shape: 'rect',
        bgColor: sign.bgColor ?? '#15803d',
        borderColor: sign.borderColor ?? '#f8fafc',
        textColor: sign.textColor ?? '#ffffff',
        plateW: 1.15,
        plateH: 0.36,
      };
    case 'precinct':
      return {
        shape: 'rect',
        bgColor: sign.bgColor ?? '#1e3a8a',
        borderColor: sign.borderColor ?? '#fbbf24',
        textColor: sign.textColor ?? '#ffffff',
        plateW: 1.05,
        plateH: 0.54,
      };
    default:
      return {
        shape: 'rect',
        bgColor: sign.bgColor ?? '#d97706',
        borderColor: sign.borderColor ?? '#0f172a',
        textColor: sign.textColor ?? '#0f172a',
        plateW: 0.8,
        plateH: 0.72,
      };
  }
}

function buildRoadSigns(
  hierarchy: SceneWorldHierarchy,
  map: CustomMapAsset,
  signMeshesById: Map<string, THREE.Object3D>,
  obstacles: ObstacleAABB[],
  breakableProps: BreakablePropRef[],
  assets?: LoadedJsonAssets,
  textures?: TextureRegistry,
): void {
  const signs = map.signs ?? [];
  if (signs.length === 0) return;

  const texCache = new Map<string, THREE.CanvasTexture>();
  const poleBackMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    metalness: 0.65,
    roughness: 0.38,
  });
  const defaultSignModelId = assets?.config.world.propModels?.roadSign ?? 'prop_road_sign';

  for (const sign of signs) {
    const spec = getSignVisualSpec(sign);
    const poleH = Math.max(1.2, sign.height ?? 2.6);
    const baseY = sign.y ?? getSurfaceHeight(sign.x, sign.z, map);
    const rotY = sign.rotationY ?? 0;

    const group = new THREE.Group();
    group.position.set(sign.x, baseY, sign.z);
    group.rotation.y = rotY;
    group.userData.mapSignId = sign.id;

    const signModelId = sign.modelRef ?? defaultSignModelId;
    const signModelDef = assets?.models[signModelId];
    if (signModelDef && textures) {
      const builtPost = buildJsonModel(
        signModelDef,
        textures.byId,
        sign.poleColor
          ? { pole: parseInt(sign.poleColor.replace('#', ''), 16) }
          : undefined,
        undefined,
        textures.magentaFallback,
        undefined,
        assets.materials,
      );
      builtPost.root.scale.set(1, poleH, 1);
      builtPost.root.traverse((ch) => {
        ch.userData.mapSignId = sign.id;
      });
      group.add(builtPost.root);
    } else {
      const poleMat = sign.poleColor
        ? new THREE.MeshStandardMaterial({
            color: parseInt(sign.poleColor.replace('#', ''), 16),
            metalness: 0.65,
            roughness: 0.38,
          })
        : poleBackMat;
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.045, 0.055, poleH, 8),
        poleMat,
      );
      pole.position.y = poleH * 0.5;
      pole.castShadow = true;
      pole.userData.mapSignId = sign.id;
      group.add(pole);
    }

    const cacheKey = `${spec.shape}:${sign.text}:${sign.subtext ?? ''}:${spec.bgColor}:${spec.borderColor}:${spec.textColor}`;
    let plateTex = texCache.get(cacheKey);
    if (!plateTex) {
      const texAsset: ProceduralTextureAsset = {
        format: 'jdata-texture-v1',
        id: `sign_tex_${sign.id}`,
        seed: 1,
        width: 256,
        height: 256,
        colorSpace: 'srgb',
        layers: [
          {
            op: 'road_sign_plate',
            shape: spec.shape,
            title: sign.text || 'SIGN',
            subtitle: sign.subtext,
            bgColor: spec.bgColor,
            borderColor: spec.borderColor,
            textColor: spec.textColor,
          },
        ],
      };
      plateTex = renderJsonTexture(texAsset, 4);
      texCache.set(cacheKey, plateTex);
    }

    const plateMat = new THREE.MeshStandardMaterial({
      map: plateTex,
      transparent: spec.shape === 'octagon' || spec.shape === 'triangle' || spec.shape === 'circle',
      alphaTest: 0.15,
      roughness: 0.36,
      metalness: 0.15,
      side: THREE.DoubleSide,
    });

    const plate = new THREE.Mesh(
      new THREE.PlaneGeometry(spec.plateW, spec.plateH),
      plateMat,
    );
    plate.position.set(0, poleH - spec.plateH * 0.25, 0.055);
    plate.castShadow = true;
    plate.userData.mapSignId = sign.id;
    group.add(plate);

    const backPlate = new THREE.Mesh(
      new THREE.BoxGeometry(spec.plateW * 0.9, spec.plateH * 0.9, 0.025),
      poleBackMat,
    );
    backPlate.position.set(0, poleH - spec.plateH * 0.25, 0.04);
    backPlate.userData.mapSignId = sign.id;
    group.add(backPlate);

    hierarchy.world.buildings.add(group);
    signMeshesById.set(sign.id, group);

    let obs: ObstacleAABB | undefined;
    if (sign.collidable !== false) {
      obs = makeObstacleBox(sign.x, sign.z, 0.42, 0.42, 'prop', rotY);
      obs.propId = sign.id;
      obstacles.push(obs);
    }
    breakableProps.push({
      id: sign.id,
      kind: 'sign',
      x: sign.x,
      y: baseY,
      z: sign.z,
      radius: 0.45,
      minStrikeSpeed: 4.5,
      obstacle: obs,
      group,
      broken: false,
      fallAngle: 0,
      fallVel: 0,
      fallYaw: rotY,
    });
  }
}

function extractPartGeoAndMat(
  built: BuiltJsonModel | null,
  tagName: string,
  fallbackGeo: THREE.BufferGeometry,
  fallbackMat: THREE.Material,
): { geo: THREE.BufferGeometry; mat: THREE.Material } {
  if (built) {
    const tagged = built.tags[tagName]?.[0] as THREE.Mesh | undefined;
    const candidate = tagged ?? (built.root.getObjectByName(tagName) as THREE.Mesh | undefined);
    if (candidate && candidate instanceof THREE.Mesh && candidate.geometry) {
      const geo = candidate.geometry.clone();
      geo.translate(candidate.position.x, candidate.position.y, candidate.position.z);
      const mat = Array.isArray(candidate.material) ? candidate.material[0] : candidate.material;
      return { geo, mat: mat ?? fallbackMat };
    }
  }
  return { geo: fallbackGeo, mat: fallbackMat };
}

function buildInstancedTrees(
  hierarchy: SceneWorldHierarchy,
  treePalette: string[],
  trees: CustomMapAsset['trees'],
  assets?: LoadedJsonAssets,
  textures?: TextureRegistry,
): void {
  if (trees.length === 0) return;

  const treeModelId = assets?.config.world.propModels?.tree ?? 'prop_tree';
  const treeModelDef = assets?.models[treeModelId];
  const builtTree =
    treeModelDef && textures
      ? buildJsonModel(
          treeModelDef,
          textures.byId,
          undefined,
          undefined,
          textures.magentaFallback,
          undefined,
          assets.materials,
        )
      : null;

  const fallbackTrunkGeo = new THREE.CylinderGeometry(0.24, 0.34, 2.6, 7);
  fallbackTrunkGeo.translate(0, 1.3, 0);
  const fallbackTrunkMat = new THREE.MeshStandardMaterial({ color: 0x5c4033, roughness: 0.92 });

  const fallbackCrownGeo = new THREE.DodecahedronGeometry(2.3, 1);
  fallbackCrownGeo.translate(0, 4.1, 0);
  const fallbackCrownMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 });

  const trunkSpec = extractPartGeoAndMat(builtTree, 'trunk', fallbackTrunkGeo, fallbackTrunkMat);
  const crownSpec = extractPartGeoAndMat(builtTree, 'crown', fallbackCrownGeo, fallbackCrownMat);

  const trunks = new THREE.InstancedMesh(trunkSpec.geo, trunkSpec.mat, trees.length);
  const crowns = new THREE.InstancedMesh(crownSpec.geo, crownSpec.mat, trees.length);
  trunks.castShadow = true;
  crowns.castShadow = true;
  crowns.receiveShadow = true;

  const palette = treePalette.map((hex) => parseInt(hex.replace('#', ''), 16));

  trees.forEach((t, i) => {
    const scale = t.scale ?? 0.85 + ((i * 37) % 30) / 100;
    _dummy.position.set(t.x, t.y, t.z);
    _dummy.rotation.set(0, (i * 1.1) % (Math.PI * 2), 0);
    _dummy.scale.set(scale, scale, scale);
    _dummy.updateMatrix();
    trunks.setMatrixAt(i, _dummy.matrix);
    crowns.setMatrixAt(i, _dummy.matrix);

    _color.setHex(palette[i % palette.length]);
    crowns.setColorAt(i, _color);
  });

  trunks.instanceMatrix.needsUpdate = true;
  crowns.instanceMatrix.needsUpdate = true;
  if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
  trunks.computeBoundingSphere();
  crowns.computeBoundingSphere();
  freezeStatic(trunks);
  freezeStatic(crowns);

  hierarchy.world.buildings.add(trunks, crowns);
}

function buildBreakableStreetlights(
  hierarchy: SceneWorldHierarchy,
  streetlights: CustomMapAsset['streetlights'],
  textures: TextureRegistry,
  obstacles: ObstacleAABB[],
  breakableProps: BreakablePropRef[],
  assets?: LoadedJsonAssets,
): void {
  if (streetlights.length === 0) return;

  const lightModelId = assets?.config.world.propModels?.streetlight ?? 'prop_streetlight';
  const lightModelDef = assets?.models[lightModelId];
  const builtLight = lightModelDef
    ? buildJsonModel(
        lightModelDef,
        textures.byId,
        undefined,
        undefined,
        textures.magentaFallback,
        undefined,
        assets.materials,
      )
    : null;

  const fallbackPoleGeo = new THREE.CylinderGeometry(0.11, 0.16, 6.2, 8);
  fallbackPoleGeo.translate(0, 3.1, 0);
  const fallbackPoleMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    metalness: 0.7,
    roughness: 0.35,
  });

  const fallbackBulbGeo = new THREE.BoxGeometry(0.45, 0.16, 0.45);
  fallbackBulbGeo.translate(0, 6.2, 0);
  const fallbackBulbMat = new THREE.MeshStandardMaterial({
    color: 0xfef3c7,
    emissive: 0xfde68a,
    emissiveIntensity: 1.5,
  });
  const brokenBulbMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    emissive: 0x000000,
    emissiveIntensity: 0,
    roughness: 0.75,
  });

  const poleSpec = extractPartGeoAndMat(builtLight, 'pole', fallbackPoleGeo, fallbackPoleMat);
  const bulbSpec = extractPartGeoAndMat(builtLight, 'bulb', fallbackBulbGeo, fallbackBulbMat);

  const baseHaloMat = new THREE.SpriteMaterial({
    map: textures.lightHalo,
    color: 0xfde68a,
    transparent: true,
    opacity: 0.35,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  streetlights.forEach((s, i) => {
    const id = `streetlight-${i}`;
    const group = new THREE.Group();
    group.position.set(s.x, s.y, s.z);
    group.name = id;

    const poleMesh = new THREE.Mesh(poleSpec.geo, poleSpec.mat);
    poleMesh.castShadow = true;
    poleMesh.receiveShadow = true;
    group.add(poleMesh);

    const bulbMesh = new THREE.Mesh(bulbSpec.geo, bulbSpec.mat);
    group.add(bulbMesh);

    let haloSprite: THREE.Sprite | undefined;
    if (s.hasHalo ?? i % 2 === 0) {
      haloSprite = new THREE.Sprite(baseHaloMat);
      haloSprite.position.set(s.x, s.y + 6.15, s.z);
      haloSprite.scale.set(2.8, 2.8, 1);
      hierarchy.world.buildings.add(haloSprite);
    }

    hierarchy.world.buildings.add(group);

    const obs = makeObstacleBox(s.x, s.z, 0.36, 0.36, 'prop', 0);
    obs.propId = id;
    obstacles.push(obs);

    breakableProps.push({
      id,
      kind: 'streetlight',
      x: s.x,
      y: s.y,
      z: s.z,
      radius: 0.42,
      minStrikeSpeed: 5.5,
      obstacle: obs,
      group,
      haloSprite,
      bulbMesh,
      brokenBulbMat,
      broken: false,
      fallAngle: 0,
      fallVel: 0,
      fallYaw: 0,
    });
  });
}

export function triggerBreakablePropFall(
  prop: BreakablePropRef,
  impactDirX: number,
  impactDirZ: number,
  strikeSpeed: number,
): void {
  if (prop.broken) return;
  prop.broken = true;
  if (prop.obstacle) {
    prop.obstacle.disabled = true;
  }
  prop.fallYaw = Math.atan2(impactDirX, impactDirZ);
  prop.fallVel = Math.max(2.6, Math.min(7.5, strikeSpeed * 0.42));
  if (prop.haloSprite) {
    prop.haloSprite.visible = false;
  }
  if (prop.bulbMesh && prop.brokenBulbMat) {
    prop.bulbMesh.material = prop.brokenBulbMat;
  }
}

export function stepBreakableProps(props: BreakablePropRef[], dt: number): void {
  const maxFall = Math.PI * 0.485;
  for (let i = 0; i < props.length; i++) {
    const p = props[i];
    if (!p.broken || p.fallAngle >= maxFall) continue;
    p.fallVel += 9.5 * dt;
    p.fallAngle = Math.min(maxFall, p.fallAngle + p.fallVel * dt);
    const dirX = Math.sin(p.fallYaw);
    const dirZ = Math.cos(p.fallYaw);
    p.group.rotation.order = 'YXZ';
    p.group.rotation.set(dirZ * p.fallAngle, p.group.rotation.y, -dirX * p.fallAngle);
    if (p.fallAngle >= maxFall) {
      p.fallVel = 0;
    }
  }
}
