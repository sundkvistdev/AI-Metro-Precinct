import JSZip from 'jszip';
import {
  AssetIssue,
  AssetLoadResult,
  AssetManifest,
  CustomMapAsset,
  EngineConfigAsset,
  HumanoidAnimClipDef,
  HumanoidAnimationsAsset,
  ImportedMediaAsset,
  LightbarAssetDef,
  LoadedJsonAssets,
  MediaKind,
  ModelMaterialDef,
  ProceduralAudioAsset,
  ProceduralModelAsset,
  ProceduralTextureAsset,
  VehicleAssetDef,
} from './assetTypes';
import { decodeBobjBinaryModel } from './binaryModelDecoder';
import SmpkCodec, { type SmpkInputFile, type SmpkUnpackedEntry } from '../mts/SmpkCodec.mts';
import { simEventLog } from './simEventLog';

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function resolvePackAssetUrl(manifestUrl: string, assetPath: string): string {
  const trimmed = assetPath.trim();
  if (!trimmed) return trimmed;
  if (/^(https?:|blob:|data:)/i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) return trimmed;
  try {
    const baseHref = typeof window !== 'undefined' ? window.location.href : 'http://localhost/';
    const manifestResolved = new URL(manifestUrl, baseHref);
    const assetResolved = new URL(trimmed.replace(/^\.\//, ''), manifestResolved);
    const originHref = new URL(baseHref).origin;
    if (assetResolved.origin === originHref) {
      return `${assetResolved.pathname}${assetResolved.search}${assetResolved.hash}`;
    }
    return assetResolved.toString();
  } catch {
    const slashIdx = manifestUrl.lastIndexOf('/');
    const baseDir = slashIdx >= 0 ? manifestUrl.slice(0, slashIdx + 1) : '';
    return `${baseDir}${trimmed.replace(/^\/+/, '')}`;
  }
}

function rgbaToCanvasElement(rgba: Uint8Array, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const imgData = new ImageData(new Uint8ClampedArray(rgba), width, height);
    ctx.putImageData(imgData, 0, 0);
  }
  return canvas;
}

function extractImageRgbaAndBlob(
  image: HTMLImageElement | HTMLCanvasElement,
): Promise<{ rgba: Uint8Array; width: number; height: number; pngBytes: Uint8Array } | null> {
  const w = image instanceof HTMLImageElement ? image.naturalWidth || image.width : image.width;
  const h = image instanceof HTMLImageElement ? image.naturalHeight || image.height : image.height;
  if (!w || !h) return Promise.resolve(null);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  ctx.drawImage(image, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const rgba = new Uint8Array(imgData.data.buffer.slice(0));
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        resolve(null);
        return;
      }
      void blob.arrayBuffer().then((buf) => {
        resolve({ rgba, width: w, height: h, pngBytes: new Uint8Array(buf) });
      });
    }, 'image/png');
  });
}

export function createBuiltinDefaultLightbars(): Record<string, LightbarAssetDef> {
  return {
    led_array: {
      format: 'jdata-lightbar-v3',
      id: 'led_array',
      name: 'LED Bar Array',
      hardwareStyle: 'standard_shell',
      patternType: 'led',
      rateMult: 1.0,
      hasTrafficAdvisor: false,
      hasCookies: false,
      hasGrilleStrobes: false,
      hasRearDeck: true,
      leftColor: '#ff2222',
      rightColor: '#2266ff',
      centerColor: '#f8fafc',
      haloOpacity: 0.72,
      pointLightRange: 22,
      pointLightIntensity: 16,
      emitters: [
        { id: 'led_l1', x: 0.28, y: 0.105, z: 0, w: 0.14, h: 0.065, d: 0.24, shape: 'box', color: '#ff2222', emissive: '#ff1a1a', phase: 0.0, duty: 0.36, freqHz: 2.2, mode: 'strobe', group: 'roof' },
        { id: 'led_l2', x: 0.46, y: 0.105, z: 0, w: 0.14, h: 0.065, d: 0.24, shape: 'box', color: '#ff2222', emissive: '#ff1a1a', phase: 0.14, duty: 0.22, freqHz: 2.2, mode: 'strobe', group: 'roof' },
        { id: 'led_l3', x: 0.64, y: 0.105, z: 0, w: 0.14, h: 0.065, d: 0.24, shape: 'box', color: '#ff2222', emissive: '#ff1a1a', phase: 0.0, duty: 0.36, freqHz: 2.2, mode: 'strobe', group: 'roof' },
        { id: 'led_r1', x: -0.28, y: 0.105, z: 0, w: 0.14, h: 0.065, d: 0.24, shape: 'box', color: '#2266ff', emissive: '#1d70ff', phase: 0.48, duty: 0.36, freqHz: 2.27, mode: 'strobe', group: 'roof' },
        { id: 'led_r2', x: -0.46, y: 0.105, z: 0, w: 0.14, h: 0.065, d: 0.24, shape: 'box', color: '#2266ff', emissive: '#1d70ff', phase: 0.62, duty: 0.22, freqHz: 2.27, mode: 'strobe', group: 'roof' },
        { id: 'led_r3', x: -0.64, y: 0.105, z: 0, w: 0.14, h: 0.065, d: 0.24, shape: 'box', color: '#2266ff', emissive: '#1d70ff', phase: 0.48, duty: 0.36, freqHz: 2.27, mode: 'strobe', group: 'roof' },
      ],
    },
    halogen_flash: {
      format: 'jdata-lightbar-v3',
      id: 'halogen_flash',
      name: 'Flashing Halogen',
      hardwareStyle: 'standard_shell',
      patternType: 'flashing_halogen',
      rateMult: 1.0,
      hasTrafficAdvisor: false,
      hasCookies: false,
      hasGrilleStrobes: false,
      hasRearDeck: true,
      leftColor: '#ff2b1a',
      rightColor: '#2563eb',
      centerColor: '#fbbf24',
      haloOpacity: 0.75,
      pointLightRange: 22,
      pointLightIntensity: 16,
      emitters: [
        { id: 'hal_l', x: 0.45, y: 0.105, z: 0, w: 0.12, h: 0.12, d: 0.12, shape: 'sphere', color: '#ff6b4a', emissive: '#ff2b1a', phase: 0.0, duty: 0.5, freqHz: 1.7, mode: 'halogen', group: 'roof' },
        { id: 'hal_r', x: -0.45, y: 0.105, z: 0, w: 0.12, h: 0.12, d: 0.12, shape: 'sphere', color: '#60a5fa', emissive: '#2563eb', phase: 0.5, duty: 0.5, freqHz: 1.75, mode: 'halogen', group: 'roof' },
        { id: 'hal_c', x: 0, y: 0.105, z: 0, w: 0.12, h: 0.12, d: 0.12, shape: 'sphere', color: '#fef3c7', emissive: '#fbbf24', phase: 0.25, duty: 0.4, freqHz: 2.5, mode: 'halogen', group: 'roof' },
      ],
    },
    rotator_classic: {
      format: 'jdata-lightbar-v3',
      id: 'rotator_classic',
      name: 'Classic Rotators',
      hardwareStyle: 'standard_shell',
      patternType: 'rotating_halogen',
      rateMult: 1.0,
      hasTrafficAdvisor: false,
      hasCookies: true,
      hasGrilleStrobes: false,
      hasRearDeck: true,
      leftColor: '#ff2828',
      rightColor: '#2674ff',
      centerColor: '#fff7ed',
      haloOpacity: 0.72,
      pointLightRange: 24,
      pointLightIntensity: 16,
      emitters: [
        { id: 'rot_l', x: 0.45, y: 0.105, z: 0, w: 0.12, h: 0.1, d: 0.12, shape: 'cylinder', color: '#fff7ed', emissive: '#ff2828', phase: 0.0, duty: 1.0, freqHz: 1.8, mode: 'rotator', group: 'roof' },
        { id: 'rot_r', x: -0.45, y: 0.105, z: 0, w: 0.12, h: 0.1, d: 0.12, shape: 'cylinder', color: '#fff7ed', emissive: '#2674ff', phase: 0.35, duty: 1.0, freqHz: 1.95, mode: 'rotator', group: 'roof' },
        { id: 'rot_c', x: 0, y: 0.105, z: 0, w: 0.12, h: 0.1, d: 0.12, shape: 'cylinder', color: '#fff7ed', emissive: '#fbbf24', phase: 0.7, duty: 1.0, freqHz: 1.4, mode: 'rotator', group: 'roof' },
      ],
    },
    vector_v_pods: {
      format: 'jdata-lightbar-v3',
      id: 'vector_v_pods',
      name: 'Vector V-Pods + Advisor',
      hardwareStyle: 'vector_pods',
      patternType: 'vector_pods',
      rateMult: 1.0,
      hasTrafficAdvisor: true,
      hasCookies: false,
      hasGrilleStrobes: false,
      hasRearDeck: true,
      leftColor: '#ff2020',
      rightColor: '#2070ff',
      centerColor: '#ffffff',
      haloOpacity: 0.74,
      pointLightRange: 22,
      pointLightIntensity: 16,
      emitters: [
        { id: 'vec_1', x: 0.66, y: 0.13, z: -0.06, w: 0.12, h: 0.12, d: 0.12, shape: 'cylinder', color: '#c8232c', emissive: '#ff2020', phase: 0.0, duty: 0.45, freqHz: 2.5, mode: 'sweep', group: 'roof' },
        { id: 'vec_2', x: 0.34, y: 0.13, z: 0.06, w: 0.12, h: 0.12, d: 0.12, shape: 'cylinder', color: '#c8232c', emissive: '#ff2828', phase: 0.2, duty: 0.45, freqHz: 2.5, mode: 'sweep', group: 'roof' },
        { id: 'vec_3', x: 0.0, y: 0.13, z: 0.18, w: 0.12, h: 0.12, d: 0.12, shape: 'cylinder', color: '#f8fafc', emissive: '#ffffff', phase: 0.4, duty: 0.45, freqHz: 2.5, mode: 'sweep', group: 'roof' },
        { id: 'vec_4', x: -0.34, y: 0.13, z: 0.06, w: 0.12, h: 0.12, d: 0.12, shape: 'cylinder', color: '#2558c9', emissive: '#2070ff', phase: 0.6, duty: 0.45, freqHz: 2.5, mode: 'sweep', group: 'roof' },
        { id: 'vec_5', x: -0.66, y: 0.13, z: -0.06, w: 0.12, h: 0.12, d: 0.12, shape: 'cylinder', color: '#2558c9', emissive: '#2070ff', phase: 0.8, duty: 0.45, freqHz: 2.5, mode: 'sweep', group: 'roof' },
      ],
    },
    visor_stealth: {
      format: 'jdata-lightbar-v3',
      id: 'visor_stealth',
      name: 'Stealth Visor & Grille',
      hardwareStyle: 'visor_stealth',
      patternType: 'visor_stealth',
      rateMult: 1.05,
      hasTrafficAdvisor: false,
      hasCookies: false,
      hasGrilleStrobes: true,
      hasRearDeck: true,
      leftColor: '#ff2222',
      rightColor: '#2266ff',
      centerColor: '#f8fafc',
      haloOpacity: 0.68,
      pointLightRange: 20,
      pointLightIntensity: 13,
      emitters: [
        { id: 'vis_l1', x: 0.18, y: 0, z: 0.03, w: 0.14, h: 0.05, d: 0.04, shape: 'box', color: '#ff2222', emissive: '#ff1a1a', phase: 0.0, duty: 0.35, freqHz: 3.1, mode: 'strobe', group: 'visor' },
        { id: 'vis_r1', x: -0.18, y: 0, z: 0.03, w: 0.14, h: 0.05, d: 0.04, shape: 'box', color: '#2266ff', emissive: '#1d70ff', phase: 0.5, duty: 0.35, freqHz: 3.1, mode: 'strobe', group: 'visor' },
        { id: 'gr_l', x: 0.24, y: 0, z: 0, w: 0.16, h: 0.055, d: 0.04, shape: 'box', color: '#ff2222', emissive: '#ff2020', phase: 0.0, duty: 0.4, freqHz: 3.1, mode: 'strobe', group: 'grille' },
        { id: 'gr_r', x: -0.24, y: 0, z: 0, w: 0.16, h: 0.055, d: 0.04, shape: 'box', color: '#2266ff', emissive: '#2070ff', phase: 0.5, duty: 0.4, freqHz: 3.1, mode: 'strobe', group: 'grille' },
      ],
    },
    mini_beacon: {
      format: 'jdata-lightbar-v3',
      id: 'mini_beacon',
      name: 'Mini Dual Beacon',
      hardwareStyle: 'mini_beacon',
      patternType: 'mini_beacon',
      rateMult: 1.0,
      hasTrafficAdvisor: false,
      hasCookies: false,
      hasGrilleStrobes: true,
      hasRearDeck: true,
      leftColor: '#ff2828',
      rightColor: '#2674ff',
      centerColor: '#f8fafc',
      haloOpacity: 0.72,
      pointLightRange: 20,
      pointLightIntensity: 15,
      emitters: [
        { id: 'mini_l', x: 0.16, y: 0.11, z: 0, w: 0.19, h: 0.14, d: 0.19, shape: 'cylinder', color: '#c8232c', emissive: '#ff2828', phase: 0.0, duty: 1.0, freqHz: 2.15, mode: 'rotator', group: 'roof' },
        { id: 'mini_r', x: -0.16, y: 0.11, z: 0, w: 0.19, h: 0.14, d: 0.19, shape: 'cylinder', color: '#2558c9', emissive: '#2674ff', phase: 0.4, duty: 1.0, freqHz: 2.26, mode: 'rotator', group: 'roof' },
      ],
    },
  };
}

export function validateEngineConfig(raw: unknown): raw is EngineConfigAsset {
  if (!isObjectRecord(raw)) return false;
  if (
    raw.format !== 'jdata-config-v1' &&
    raw.format !== 'jdata-config-v2' &&
    raw.format !== 'jdata-config-v3'
  ) {
    return false;
  }
  if (!isObjectRecord(raw.world) || !isObjectRecord(raw.simulation) || !isObjectRecord(raw.camera)) {
    return false;
  }
  if (!isObjectRecord(raw.vehicles) || !isObjectRecord(raw.weapons)) {
    return false;
  }
  if (!isObjectRecord(raw.weatherPresets) || !isObjectRecord(raw.backupPolicies)) {
    return false;
  }
  if (
    !isObjectRecord(raw.vehicles.chassis) ||
    !isObjectRecord(raw.vehicles.liveries)
  ) {
    return false;
  }
  for (const weapon of ['pistol', 'rifle'] as const) {
    if (!isObjectRecord(raw.weapons[weapon])) return false;
  }
  for (const weather of ['CLEAR', 'OVERCAST', 'RAIN', 'HEAVY_FOG'] as const) {
    if (!isObjectRecord(raw.weatherPresets[weather])) return false;
  }
  for (const policy of ['MINIMAL', 'STANDARD', 'PERIMETER', 'FULL_SCALE'] as const) {
    if (!isObjectRecord(raw.backupPolicies[policy])) return false;
  }
  return true;
}

export function validateMapAsset(raw: unknown): raw is CustomMapAsset {
  if (!isObjectRecord(raw)) return false;
  if (
    (raw.format !== 'jdata-map-v1' &&
      raw.format !== 'jdata-map-v2' &&
      raw.format !== 'jdata-map-v3') ||
    typeof raw.id !== 'string' ||
    typeof raw.name !== 'string'
  ) {
    return false;
  }
  if (!isObjectRecord(raw.bounds) || !isObjectRecord(raw.surfaceHeights) || !isObjectRecord(raw.roadNetwork)) {
    return false;
  }
  if (
    !Array.isArray(raw.roadNetwork.nodes) ||
    !Array.isArray(raw.roadNetwork.edges) ||
    raw.roadNetwork.nodes.length === 0 ||
    !Array.isArray(raw.zones) ||
    !Array.isArray(raw.buildings) ||
    !Array.isArray(raw.trees) ||
    !Array.isArray(raw.streetlights) ||
    !Array.isArray(raw.districts) ||
    !Array.isArray(raw.pedLoops)
  ) {
    return false;
  }
  if (raw.objects !== undefined && !Array.isArray(raw.objects)) return false;
  if (raw.signs !== undefined && !Array.isArray(raw.signs)) return false;
  return true;
}

export function validateTextureAsset(raw: unknown): raw is ProceduralTextureAsset {
  if (!isObjectRecord(raw)) return false;
  return (
    (raw.format === 'jdata-texture-v1' || raw.format === 'jdata-texture-v2') &&
    typeof raw.id === 'string' &&
    typeof raw.width === 'number' &&
    typeof raw.height === 'number' &&
    Array.isArray(raw.layers)
  );
}

export function validateModelAsset(raw: unknown): raw is ProceduralModelAsset {
  if (!isObjectRecord(raw)) return false;
  if (
    (raw.format !== 'jdata-model-v1' && raw.format !== 'jdata-model-v2') ||
    typeof raw.id !== 'string' ||
    !isObjectRecord(raw.materials) ||
    !Array.isArray(raw.parts)
  ) {
    return false;
  }
  if (raw.flags !== undefined && !isObjectRecord(raw.flags)) return false;
  return true;
}

export function validateAudioAsset(raw: unknown): raw is ProceduralAudioAsset {
  if (!isObjectRecord(raw)) return false;
  return (
    (raw.format === 'jdata-audio-v1' || raw.format === 'jdata-audio-v2') &&
    typeof raw.id === 'string' &&
    typeof raw.kind === 'string'
  );
}

export function validateLightbarAsset(raw: unknown): raw is LightbarAssetDef {
  if (!isObjectRecord(raw)) return false;
  return (
    (raw.format === 'jdata-lightbar-v3' || raw.format === 'jdata-lightbar-v4') &&
    typeof raw.id === 'string' &&
    typeof raw.name === 'string' &&
    typeof raw.hardwareStyle === 'string' &&
    typeof raw.patternType === 'string' &&
    Array.isArray(raw.emitters)
  );
}

export function validateVehicleAsset(raw: unknown): raw is VehicleAssetDef {
  if (!isObjectRecord(raw)) return false;
  return (
    (raw.format === 'jdata-vehicle-v3' || raw.format === 'jdata-vehicle-v4') &&
    typeof raw.id === 'string' &&
    typeof raw.vehicleKind === 'string' &&
    typeof raw.modelRef === 'string' &&
    isObjectRecord(raw.chassis)
  );
}

export function validateAnimationAsset(raw: unknown): raw is HumanoidAnimationsAsset {
  if (!isObjectRecord(raw)) return false;
  return (
    raw.format === 'jdata-anim-v1' &&
    typeof raw.id === 'string' &&
    isObjectRecord(raw.clips)
  );
}

export function validateMaterialsRecord(raw: unknown): raw is Record<string, ModelMaterialDef> {
  if (!isObjectRecord(raw)) return false;
  for (const val of Object.values(raw)) {
    if (!isObjectRecord(val) || typeof val.color !== 'string') return false;
  }
  return true;
}

export function parseSingleModelJson(text: string): ProceduralModelAsset {
  const parsed = JSON.parse(text) as unknown;
  if (!validateModelAsset(parsed)) {
    throw new Error('JSON file is not a valid jdata-model-v1/v2 model asset.');
  }
  return parsed;
}

export function parseSingleTextureJson(text: string): ProceduralTextureAsset {
  const parsed = JSON.parse(text) as unknown;
  if (!validateTextureAsset(parsed)) {
    throw new Error('JSON file is not a valid jdata-texture-v1/v2 texture asset.');
  }
  return parsed;
}

export function parseSingleAudioJson(text: string): ProceduralAudioAsset {
  const parsed = JSON.parse(text) as unknown;
  if (!validateAudioAsset(parsed)) {
    throw new Error('JSON file is not a valid jdata-audio-v1/v2 audio asset.');
  }
  return parsed;
}

export function parseSingleMapJson(text: string): CustomMapAsset {
  const parsed = JSON.parse(text) as unknown;
  if (!validateMapAsset(parsed)) {
    throw new Error('JSON file is not a valid jdata-map-v1/v2/v3 map asset.');
  }
  return parsed;
}

export function parseSingleLightbarJson(text: string): LightbarAssetDef {
  const parsed = JSON.parse(text) as unknown;
  if (!validateLightbarAsset(parsed)) {
    throw new Error('JSON file is not a valid jdata-lightbar-v3/v4 lightbar asset.');
  }
  return parsed;
}

export function syncMapOwnedConfig(map: CustomMapAsset, config: EngineConfigAsset): void {
  if (map.stationBays && map.stationBays.length > 0) {
    config.vehicles.stationBays = map.stationBays.map((b) => ({
      ...b,
      parkPos: [...b.parkPos] as [number, number, number],
    }));
  } else if (!map.stationBays && config.vehicles.stationBays?.length) {
    map.stationBays = config.vehicles.stationBays.map((b) => ({
      ...b,
      parkPos: [...b.parkPos] as [number, number, number],
    }));
  }
  if (map.treePalette && map.treePalette.length > 0) {
    config.world.treePalette = [...map.treePalette];
  } else if (!map.treePalette && config.world.treePalette?.length) {
    map.treePalette = [...config.world.treePalette];
  }
  if (typeof map.trafficCount === 'number') {
    config.world.trafficCount = map.trafficCount;
  } else {
    map.trafficCount = config.world.trafficCount;
  }
  if (typeof map.pedestrianCount === 'number') {
    config.world.pedestrianCount = map.pedestrianCount;
  } else {
    map.pedestrianCount = config.world.pedestrianCount;
  }
  if (map.districts && map.districts.length > 0) {
    config.world.districts = [...map.districts];
  }
  config.world.surfaceHeights = { ...map.surfaceHeights };
  config.world.roadWidth = map.roadNetwork.roadWidth;
  config.world.laneOffset = map.roadNetwork.laneOffset;
  config.world.townHalfSize = map.bounds.halfSize;
  if (map.cameraOverview) {
    config.camera.overviewPos = [...map.cameraOverview.pos] as [number, number, number];
    config.camera.overviewTarget = [...map.cameraOverview.target] as [number, number, number];
  } else {
    map.cameraOverview = {
      pos: [...config.camera.overviewPos] as [number, number, number],
      target: [...config.camera.overviewTarget] as [number, number, number],
    };
  }
}

function finalizeConfigNormalization(
  config: EngineConfigAsset,
  vehicleDefs: Record<string, VehicleAssetDef>,
  lightbars: Record<string, LightbarAssetDef>,
  activeMap: CustomMapAsset,
): void {
  // Ensure default lightbars exist
  const defaults = createBuiltinDefaultLightbars();
  for (const [k, def] of Object.entries(defaults)) {
    if (!lightbars[k]) {
      lightbars[k] = def;
    }
  }

  // Merge vehicleDefs chassis into runtime config.vehicles.chassis and synthesize missing vehicleDefs
  for (const veh of Object.values(vehicleDefs)) {
    if (!config.vehicles.chassis[veh.vehicleKind]) {
      config.vehicles.chassis[veh.vehicleKind] = veh.chassis;
    }
  }
  for (const [kind, chassis] of Object.entries(config.vehicles.chassis)) {
    const policeId = `police_${kind}`;
    if (!vehicleDefs[policeId]) {
      vehicleDefs[policeId] = {
        format: 'jdata-vehicle-v3',
        id: policeId,
        role: 'police',
        label: `Police ${kind.toUpperCase()}`,
        vehicleKind: kind,
        modelRef: chassis.modelRef,
        defaultLiveryId: kind === 'van' || kind === 'apc' ? 'tactical_swat' : 'classic_bw',
        defaultLightbarId: 'led_array',
        weaponKind: kind === 'suv' || kind === 'apc' ? 'rifle' : 'pistol',
        isHeavyUnit: kind === 'apc',
        chassis,
      };
    }
  }

  if (!Array.isArray(config.world.roadCoords)) config.world.roadCoords = [-150, -75, 0, 75, 150];
  if (!Array.isArray(config.world.blockCenters)) config.world.blockCenters = [-112.5, -37.5, 37.5, 112.5];
  if (!Array.isArray(config.world.civilianVariants)) config.world.civilianVariants = ['sedan', 'hatch', 'taxi', 'van'];
  if (!Array.isArray(config.world.civilianColors)) config.world.civilianColors = ['#94a3b8', '#3b82f6', '#10b981'];
  if (!Array.isArray(config.world.getawayColors)) config.world.getawayColors = ['#991b1b', '#1e293b', '#7c2d12'];
  if (!Array.isArray(config.world.pedestrianShirtColors)) config.world.pedestrianShirtColors = ['#475569', '#0f766e'];
  if (!Array.isArray(config.vehicles.stationBays)) config.vehicles.stationBays = [];

  if (!config.physics) {
    config.physics = {
      defaultMaxPhysicsParts: 120,
      debrisRestitution: 0.36,
      debrisHumanImpactSpeed: 6.2,
    };
  }
  if (!config.aiGoals) {
    config.aiGoals = {
      police: [
        { id: 'AWAIT_TOW', label: 'Await Roadside Recovery', enabled: true, priority: 100 },
        { id: 'RETREAT_TO_PRECINCT', label: 'Retreat / Casualties', enabled: true, priority: 90 },
        { id: 'MANUAL_FOOT_PATROL', label: 'Free-Roam Patrol / Combat', enabled: true, priority: 80 },
        { id: 'DISMOUNT_COMBAT', label: 'Dismount & Engage Foot Target', enabled: true, priority: 75, params: { dismountDist: 22 } },
        { id: 'PURSUE_INTERCEPT', label: 'Vehicle Pursuit & PIT', enabled: true, priority: 70, params: { ramRange: 20 } },
        { id: 'DEPLOY_NAIL_MAT', label: 'Deploy Road Spike Strip', enabled: true, priority: 65 },
        { id: 'RESPOND_TO_CALL', label: 'Code-3 Respond to Scene', enabled: true, priority: 60, params: { approachDist: 16 } },
        { id: 'BOARD_CRUISER', label: 'Board Vehicle After Scene', enabled: true, priority: 50 },
        { id: 'RETURN_TO_PRECINCT', label: 'RTB & Park in Station Bay', enabled: true, priority: 35 },
        { id: 'PARKED_STANDBY', label: 'Standby at Precinct', enabled: true, priority: 10 },
      ],
      pedestrian: [
        { id: 'RAGDOLL_INCAPACITATED', label: 'Ragdoll / Downed', enabled: true, priority: 100 },
        { id: 'EVADE_VEHICLE', label: 'Dodge & Dive Approaching Vehicle', enabled: true, priority: 90, params: { ttcHorizon: 1.85, detectRadius: 22, sprintSpeed: 6.4, jumpThresholdTtc: 0.95 } },
        { id: 'FLEE_THREAT', label: 'Flee Active Shootout', enabled: true, priority: 75, params: { fleeRadius: 34, fleeSpeed: 5.2 } },
        { id: 'AVOID_OBSTACLE', label: 'Avoid Pedestrians & Obstacles', enabled: true, priority: 55, params: { crowdRadius: 1.65, lookahead: 2.4 } },
        { id: 'SIDEWALK_STROLL', label: 'Normal Sidewalk Patrol', enabled: true, priority: 20, params: { walkSpeed: 1.8 } },
      ],
    };
  }
  if (!config.world.buildingModels) {
    config.world.buildingModels = {
      storefront: 'building_storefront',
      brick: 'building_brick',
      concrete: 'building_concrete',
      limestone: 'building_limestone',
      office: 'building_office',
      station_hall: 'building_station_hall',
      station_glass: 'building_station_glass',
      trim: 'building_trim',
      fountain: 'prop_fountain',
      sign: 'prop_sign',
      beacon: 'prop_beacon',
    };
  }
  if (!config.world.propModels) {
    config.world.propModels = {
      tree: 'prop_tree',
      streetlight: 'prop_streetlight',
      fountain: 'prop_fountain',
      sign: 'prop_sign',
      beacon: 'prop_beacon',
      roadSign: 'prop_road_sign',
    };
  }

  syncMapOwnedConfig(activeMap, config);
}

function logAssetIssue(issue: AssetIssue): void {
  const prefix = issue.severity === 'fatal' ? '[FATAL ASSET ERROR]' : '[ASSET ERROR]';
  console.error(`${prefix} (${issue.category}:${issue.id}) ${issue.path} -> ${issue.message}`);
  simEventLog.log(
    issue.severity === 'fatal' ? 'fatal' : 'error',
    'asset',
    `${issue.category}:${issue.id}`,
    issue.message,
    issue.path,
  );
}

async function fetchJsonStrict<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading ${url}`);
  }
  return (await res.json()) as T;
}

function guessMimeType(path: string, kind: MediaKind, explicit?: string): string {
  if (explicit && explicit.trim()) return explicit;
  const lower = path.toLowerCase();
  if (kind === 'image') {
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.svg')) return 'image/svg+xml';
    return 'image/png';
  }
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.webm')) return 'audio/webm';
  return 'audio/wav';
}

function sanitizeMediaId(rawName: string): string {
  const base = rawName.replace(/\.[^/.]+$/, '').toLowerCase();
  const clean = base.replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return clean || `media_${Date.now()}`;
}

function decodeImageElement(objectUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode image asset'));
    img.src = objectUrl;
  });
}

async function createMediaAssetFromBytes(
  id: string,
  kind: MediaKind,
  path: string,
  bytes: Uint8Array,
  mimeType?: string,
  filename?: string,
): Promise<ImportedMediaAsset> {
  const resolvedMime = guessMimeType(path, kind, mimeType);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: resolvedMime });
  const objectUrl = URL.createObjectURL(blob);
  const asset: ImportedMediaAsset = {
    id,
    kind,
    path,
    mimeType: resolvedMime,
    bytes: copy,
    objectUrl,
    filename: filename ?? path.split('/').pop() ?? `${id}.${kind === 'image' ? 'png' : 'wav'}`,
  };
  if (kind === 'image') {
    const img = await decodeImageElement(objectUrl);
    asset.imageElement = img;
    asset.width = img.naturalWidth || img.width;
    asset.height = img.naturalHeight || img.height;
  }
  return asset;
}

export async function importMediaImageFile(
  file: File,
  customId?: string,
): Promise<ImportedMediaAsset> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const id = customId || sanitizeMediaId(file.name);
  const ext = file.name.split('.').pop()?.toLowerCase() || 'png';
  const path = `media/${id}.${ext}`;
  return await createMediaAssetFromBytes(id, 'image', path, bytes, file.type, file.name);
}

export async function importMediaAudioFile(
  file: File,
  customId?: string,
): Promise<ImportedMediaAsset> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const id = customId || sanitizeMediaId(file.name);
  const ext = file.name.split('.').pop()?.toLowerCase() || 'wav';
  const path = `media/${id}.${ext}`;
  return await createMediaAssetFromBytes(id, 'audio', path, bytes, file.type, file.name);
}

export function revokeMediaObjectUrls(media: Record<string, ImportedMediaAsset>): void {
  for (const item of Object.values(media)) {
    if (item.objectUrl) {
      URL.revokeObjectURL(item.objectUrl);
    }
  }
}

export async function loadJsonAssetBundle(
  manifestUrl = 'packages/metro_precinct_core/pack.smpk',
): Promise<AssetLoadResult> {
  const issues: AssetIssue[] = [];
  const baseHref = typeof window !== 'undefined' ? window.location.href : 'http://localhost/';
  let effectiveUrl = manifestUrl;
  try {
    const resolved = new URL(manifestUrl, baseHref);
    effectiveUrl =
      resolved.origin === new URL(baseHref).origin
        ? `${resolved.pathname}${resolved.search}${resolved.hash}`
        : resolved.toString();
  } catch {
    effectiveUrl = manifestUrl;
  }

  // If targeting an experimental .smpk binary package (or server responds with SMPK magic), load directly
  if (/\.smpk(\?.*)?$/i.test(effectiveUrl)) {
    try {
      const res = await fetch(effectiveUrl, { cache: 'no-store' });
      if (res.ok) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (SmpkCodec.isSmpkBuffer(bytes)) {
          return await loadAssetBundleFromSmpk(bytes, effectiveUrl);
        }
      } else if (/pack\.smpk(\?.*)?$/i.test(effectiveUrl)) {
        // Backward-compatible fallback to loose portable pack.json if pack.smpk is absent
        effectiveUrl = effectiveUrl.replace(/pack\.smpk(\?.*)?$/i, 'pack.json$1');
      } else {
        throw new Error(`HTTP ${res.status} loading ${effectiveUrl}`);
      }
    } catch (err) {
      if (!/pack\.smpk(\?.*)?$/i.test(effectiveUrl)) {
        const msg = err instanceof Error ? err.message : String(err);
        const issue: AssetIssue = {
          severity: 'fatal',
          category: 'manifest',
          id: 'smpk_package',
          path: effectiveUrl,
          message: msg,
        };
        logAssetIssue(issue);
        issues.push(issue);
        return {
          assets: null,
          config: null,
          issues,
          fatalError: `Fatal SMPK Package Failure (${effectiveUrl}): ${msg}`,
          sourceLabel: effectiveUrl,
        };
      }
      effectiveUrl = effectiveUrl.replace(/pack\.smpk(\?.*)?$/i, 'pack.json$1');
    }
  }

  const rawPackageFiles: Record<string, Uint8Array> = {};

  let manifest: AssetManifest;
  try {
    manifest = await fetchJsonStrict<AssetManifest>(effectiveUrl);
    if (!isObjectRecord(manifest) || typeof manifest.config !== 'string') {
      throw new Error('Manifest missing required "config" JSON reference.');
    }
    if (typeof manifest.map !== 'string' && (!isObjectRecord(manifest.maps) || Object.keys(manifest.maps).length === 0)) {
      throw new Error('Manifest missing required "map" or "maps" JSON reference.');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'manifest',
      id: 'manifest',
      path: effectiveUrl,
      message: msg,
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config: null,
      issues,
      fatalError: `Fatal Manifest Failure (${effectiveUrl}): ${msg}`,
      sourceLabel: effectiveUrl,
    };
  }

  const configUrl = resolvePackAssetUrl(effectiveUrl, manifest.config);
  let config: EngineConfigAsset;
  try {
    const rawConfig = await fetchJsonStrict<unknown>(configUrl);
    if (!validateEngineConfig(rawConfig)) {
      throw new Error('Engine config JSON failed schema validation (missing required sections).');
    }
    config = rawConfig;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'config',
      id: 'engine_config',
      path: manifest.config,
      message: msg,
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config: null,
      issues,
      fatalError: `Fatal Engine Config Failure (${manifest.config}): ${msg}`,
      sourceLabel: manifest.packName || effectiveUrl,
    };
  }

  const maps: Record<string, CustomMapAsset> = {};
  const mapPathsToLoad: Record<string, string> = {};
  if (isObjectRecord(manifest.maps)) {
    for (const [k, v] of Object.entries(manifest.maps)) {
      if (typeof v === 'string') mapPathsToLoad[k] = v;
    }
  }
  if (typeof manifest.map === 'string' && manifest.map.trim()) {
    const primaryKey = manifest.defaultMap || 'metro_default';
    if (!Object.values(mapPathsToLoad).includes(manifest.map)) {
      mapPathsToLoad[primaryKey] = manifest.map;
    }
  }

  await Promise.all(
    Object.entries(mapPathsToLoad).map(async ([mapKey, mapPath]) => {
      const resolvedUrl = resolvePackAssetUrl(effectiveUrl, mapPath);
      try {
        const rawMap = await fetchJsonStrict<unknown>(resolvedUrl);
        if (!validateMapAsset(rawMap)) {
          throw new Error('Map JSON failed schema validation.');
        }
        const resolvedId = rawMap.id || mapKey;
        maps[resolvedId] = rawMap;
      } catch (err) {
        const issue: AssetIssue = {
          severity: 'error',
          category: 'map',
          id: mapKey,
          path: mapPath,
          message: err instanceof Error ? err.message : String(err),
        };
        logAssetIssue(issue);
        issues.push(issue);
      }
    }),
  );

  const mapIds = Object.keys(maps);
  if (mapIds.length === 0) {
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'map',
      id: 'world_map',
      path: manifest.map || effectiveUrl,
      message: 'Failed to load any valid map JSON.',
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config,
      issues,
      fatalError: `Fatal Map Failure: no playable maps loaded from ${manifest.packName || effectiveUrl}.`,
      sourceLabel: manifest.packName || effectiveUrl,
    };
  }

  const activeMapId =
    manifest.defaultMap && maps[manifest.defaultMap] ? manifest.defaultMap : mapIds[0];
  const map = maps[activeMapId];

  const materials: Record<string, ModelMaterialDef> = {};
  if (typeof manifest.materials === 'string' && manifest.materials.trim()) {
    const matUrl = resolvePackAssetUrl(effectiveUrl, manifest.materials);
    try {
      const rawMats = await fetchJsonStrict<unknown>(matUrl);
      if (!validateMaterialsRecord(rawMats)) {
        throw new Error('Invalid shared materials JSON format.');
      }
      Object.assign(materials, rawMats);
    } catch (err) {
      const issue: AssetIssue = {
        severity: 'error',
        category: 'material',
        id: 'materials',
        path: manifest.materials,
        message: err instanceof Error ? err.message : String(err),
      };
      logAssetIssue(issue);
      issues.push(issue);
    }
  }

  const lightbars: Record<string, LightbarAssetDef> = {};
  const vehicleDefs: Record<string, VehicleAssetDef> = {};
  const animations: Record<string, HumanoidAnimClipDef> = {};
  const textures: Record<string, ProceduralTextureAsset> = {};
  const models: Record<string, ProceduralModelAsset> = {};
  const audio: Record<string, ProceduralAudioAsset> = {};
  const media: Record<string, ImportedMediaAsset> = {};

  await Promise.all([
    Promise.all(
      Object.entries(manifest.lightbars ?? {}).map(async ([key, rawPath]) => {
        const resolvedUrl = resolvePackAssetUrl(effectiveUrl, rawPath);
        try {
          const data = await fetchJsonStrict<unknown>(resolvedUrl);
          if (!validateLightbarAsset(data)) throw new Error('Invalid jdata-lightbar-v3/v4 format.');
          lightbars[data.id || key] = data;
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'lightbar',
            id: key,
            path: rawPath,
            message: err instanceof Error ? err.message : String(err),
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.vehicles ?? {}).map(async ([key, rawPath]) => {
        const resolvedUrl = resolvePackAssetUrl(effectiveUrl, rawPath);
        try {
          const data = await fetchJsonStrict<unknown>(resolvedUrl);
          if (!validateVehicleAsset(data)) throw new Error('Invalid jdata-vehicle-v3/v4 format.');
          vehicleDefs[data.id || key] = data;
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'vehicle',
            id: key,
            path: rawPath,
            message: err instanceof Error ? err.message : String(err),
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.animations ?? {}).map(async ([key, rawPath]) => {
        const resolvedUrl = resolvePackAssetUrl(effectiveUrl, rawPath);
        try {
          const data = await fetchJsonStrict<unknown>(resolvedUrl);
          if (!validateAnimationAsset(data)) throw new Error('Invalid jdata-anim-v1 format.');
          for (const [clipKey, clip] of Object.entries(data.clips)) {
            animations[clip.id || clipKey] = clip;
          }
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'animation',
            id: key,
            path: rawPath,
            message: err instanceof Error ? err.message : String(err),
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.textures ?? {}).map(async ([key, rawPath]) => {
        const resolvedUrl = resolvePackAssetUrl(effectiveUrl, rawPath);
        try {
          const isImageUrl = /\.(png|webp|jpe?g)(\?.*)?$/i.test(rawPath);
          const compiledMeta = manifest.compiledAssets?.textures?.[key];
          if (isImageUrl || compiledMeta) {
            const res = await fetch(resolvedUrl, { cache: 'no-store' });
            if (!res.ok) throw new Error(`HTTP ${res.status} fetching compiled texture ${resolvedUrl}`);
            const bytes = new Uint8Array(await res.arrayBuffer());
            const extFmt = rawPath.toLowerCase().endsWith('.webp') ? 'webp' : 'png';
            const mime = extFmt === 'webp' ? 'image/webp' : 'image/png';
            rawPackageFiles[`textures/${key}.${extFmt}`] = bytes;
            const objUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
            const img = await decodeImageElement(objUrl);
            URL.revokeObjectURL(objUrl);
            textures[key] = {
              format: 'jdata-texture-v2',
              id: key,
              seed: 1,
              width: compiledMeta?.width ?? (img.naturalWidth || img.width || 256),
              height: compiledMeta?.height ?? (img.naturalHeight || img.height || 256),
              colorSpace: compiledMeta?.colorSpace ?? 'srgb',
              targetFormat: compiledMeta?.format ?? extFmt,
              compiledUrl: resolvedUrl,
              compiledFormat: compiledMeta?.format ?? extFmt,
              compiledImage: img,
              repeat: compiledMeta?.repeat,
              anisotropy: compiledMeta?.anisotropy,
              layers: [],
            };
            return;
          }
          const data = await fetchJsonStrict<unknown>(resolvedUrl);
          if (!validateTextureAsset(data)) throw new Error('Invalid jdata-texture format.');
          textures[key] = data;
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'texture',
            id: key,
            path: rawPath,
            message: `${err instanceof Error ? err.message : String(err)} (using magenta fallback)`,
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.models ?? {}).map(async ([key, rawPath]) => {
        const resolvedUrl = resolvePackAssetUrl(effectiveUrl, rawPath);
        try {
          const isBinaryModel = /\.bobj(\?.*)?$/i.test(rawPath);
          if (isBinaryModel || manifest.compiledAssets?.models?.[key]) {
            const res = await fetch(resolvedUrl, { cache: 'no-store' });
            if (!res.ok) throw new Error(`HTTP ${res.status} fetching compiled model ${resolvedUrl}`);
            const buf = new Uint8Array(await res.arrayBuffer());
            rawPackageFiles[`models/${key}.bobj`] = buf;
            const decoded = decodeBobjBinaryModel(buf);
            models[key] = {
              format: 'jdata-model-v2',
              id: decoded.id || key,
              seed: decoded.seed,
              flags: decoded.flags,
              materials: decoded.materials,
              parts: [],
              compiledUrl: resolvedUrl,
              compiledBinary: decoded,
            };
            return;
          }
          const data = await fetchJsonStrict<unknown>(resolvedUrl);
          if (!validateModelAsset(data)) throw new Error('Invalid jdata-model format.');
          models[key] = data;
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'model',
            id: key,
            path: rawPath,
            message: `${err instanceof Error ? err.message : String(err)} (using magenta cube fallback)`,
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.audio ?? {}).map(async ([key, rawPath]) => {
        const resolvedUrl = resolvePackAssetUrl(effectiveUrl, rawPath);
        try {
          const isAudioFile = /\.(wav|mp3|ogg)(\?.*)?$/i.test(rawPath);
          const compiledMeta = manifest.compiledAssets?.audio?.[key];
          if (isAudioFile || compiledMeta) {
            const extFmt = rawPath.toLowerCase().endsWith('.mp3') ? 'mp3' : 'wav';
            audio[key] = {
              format: 'jdata-audio-v2',
              id: key,
              seed: 1,
              kind: compiledMeta?.kind ?? (key.startsWith('siren_') ? 'siren_sweep' : 'filtered_noise_burst'),
              targetFormat: compiledMeta?.format ?? extFmt,
              compiledUrl: resolvedUrl,
              compiledFormat: compiledMeta?.format ?? extFmt,
              loopDurationSec: compiledMeta?.durationSec,
              gain: compiledMeta?.gain ?? 0.35,
            };
            return;
          }
          const data = await fetchJsonStrict<unknown>(resolvedUrl);
          if (!validateAudioAsset(data)) throw new Error('Invalid jdata-audio format.');
          audio[key] = data;
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'audio',
            id: key,
            path: rawPath,
            message: err instanceof Error ? err.message : String(err),
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.media ?? {}).map(async ([key, meta]) => {
        const resolvedUrl = resolvePackAssetUrl(effectiveUrl, meta.path);
        try {
          const res = await fetch(resolvedUrl, { cache: 'no-store' });
          if (!res.ok) throw new Error(`HTTP ${res.status} loading media ${resolvedUrl}`);
          const bytes = new Uint8Array(await res.arrayBuffer());
          media[key] = await createMediaAssetFromBytes(
            key,
            meta.kind,
            meta.path,
            bytes,
            meta.mimeType,
            meta.filename,
          );
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'media',
            id: key,
            path: meta.path,
            message: err instanceof Error ? err.message : String(err),
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
  ]);

  finalizeConfigNormalization(config, vehicleDefs, lightbars, map);
  simEventLog.info(
    'asset',
    'Pack Loaded',
    `Loaded "${manifest.packName}" (${manifest.formatVersion}) with ${mapIds.length} map(s), ${Object.keys(lightbars).length} lightbar(s).`,
    effectiveUrl,
  );

  return {
    assets: {
      manifest,
      config,
      activeMapId,
      map,
      maps,
      materials,
      lightbars,
      vehicleDefs,
      animations,
      textures,
      models,
      audio,
      media,
      rawPackageFiles,
    },
    config,
    issues,
    fatalError: null,
    sourceLabel: `Portable (${manifest.packName} v${manifest.formatVersion})`,
  };
}

function normalizeZipLookupCandidates(manifestDir: string, assetPath: string): string[] {
  const clean = assetPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const strippedPrefix = clean.replace(/^jdataassets\//, '');
  const candidates = new Set<string>([
    clean,
    strippedPrefix,
    manifestDir ? `${manifestDir}/${clean}` : clean,
    manifestDir ? `${manifestDir}/${strippedPrefix}` : strippedPrefix,
  ]);
  const basename = clean.split('/').pop();
  if (basename) {
    candidates.add(basename);
  }
  return Array.from(candidates);
}

function findZipEntry(
  zip: JSZip,
  manifestDir: string,
  assetPath: string,
): JSZip.JSZipObject | null {
  const candidates = normalizeZipLookupCandidates(manifestDir, assetPath);
  for (const c of candidates) {
    const direct = zip.file(c);
    if (direct && !direct.dir) return direct;
  }

  const cleanLower = assetPath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const strippedLower = cleanLower.replace(/^jdataassets\//, '');
  let matched: JSZip.JSZipObject | null = null;
  zip.forEach((relativePath, entry) => {
    if (matched || entry.dir) return;
    const norm = relativePath.replace(/\\/g, '/').toLowerCase();
    if (
      norm.endsWith(`/${cleanLower}`) ||
      norm === cleanLower ||
      norm.endsWith(`/${strippedLower}`) ||
      norm === strippedLower
    ) {
      matched = entry;
    }
  });
  return matched;
}

export async function loadJsonAssetBundleFromZip(file: File): Promise<AssetLoadResult> {
  const issues: AssetIssue[] = [];

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'manifest',
      id: 'zip_archive',
      path: file.name,
      message: `Unable to open ZIP archive: ${msg}`,
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config: null,
      issues,
      fatalError: `Fatal ZIP Error (${file.name}): ${msg}`,
      sourceLabel: `ZIP: ${file.name}`,
    };
  }

  let manifestEntry: JSZip.JSZipObject | null = zip.file('manifest.json') ?? zip.file('pack.json');
  let manifestDir = '';
  if (!manifestEntry) {
    zip.forEach((relPath, entry) => {
      if (manifestEntry || entry.dir) return;
      const lower = relPath.replace(/\\/g, '/').toLowerCase();
      if (
        lower.endsWith('/manifest.json') ||
        lower === 'manifest.json' ||
        lower.endsWith('/pack.json') ||
        lower === 'pack.json'
      ) {
        manifestEntry = entry;
        const idx = relPath.lastIndexOf('/');
        manifestDir = idx >= 0 ? relPath.slice(0, idx) : '';
      }
    });
  }

  if (!manifestEntry) {
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'manifest',
      id: 'manifest',
      path: `${file.name}/manifest.json`,
      message: 'ZIP pack does not contain a manifest.json or pack.json file.',
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config: null,
      issues,
      fatalError: `Fatal Pack Error: "${file.name}" is missing manifest.json / pack.json.`,
      sourceLabel: `ZIP: ${file.name}`,
    };
  }

  let manifest: AssetManifest;
  try {
    const rawText = await manifestEntry.async('string');
    manifest = JSON.parse(rawText) as AssetManifest;
    if (!isObjectRecord(manifest) || typeof manifest.config !== 'string') {
      throw new Error('Manifest inside ZIP is missing required "config" path.');
    }
    if (typeof manifest.map !== 'string' && (!isObjectRecord(manifest.maps) || Object.keys(manifest.maps).length === 0)) {
      throw new Error('Manifest inside ZIP is missing required "map" or "maps" path.');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'manifest',
      id: 'manifest',
      path: `${file.name}/manifest.json`,
      message: msg,
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config: null,
      issues,
      fatalError: `Fatal Manifest Error in "${file.name}": ${msg}`,
      sourceLabel: `ZIP: ${file.name}`,
    };
  }

  let config: EngineConfigAsset;
  const configEntry = findZipEntry(zip, manifestDir, manifest.config);
  if (!configEntry) {
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'config',
      id: 'engine_config',
      path: manifest.config,
      message: `Missing required engine config file "${manifest.config}" inside ZIP.`,
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config: null,
      issues,
      fatalError: `Fatal Engine Config Missing in "${file.name}": ${manifest.config}`,
      sourceLabel: `ZIP: ${file.name}`,
    };
  }

  try {
    const rawConfig = JSON.parse(await configEntry.async('string')) as unknown;
    if (!validateEngineConfig(rawConfig)) {
      throw new Error('Engine config inside ZIP failed schema validation.');
    }
    config = rawConfig;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'config',
      id: 'engine_config',
      path: manifest.config,
      message: msg,
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config: null,
      issues,
      fatalError: `Fatal Engine Config Error in "${file.name}": ${msg}`,
      sourceLabel: `ZIP: ${file.name}`,
    };
  }

  const maps: Record<string, CustomMapAsset> = {};
  const mapPathsToLoad: Record<string, string> = {};
  if (isObjectRecord(manifest.maps)) {
    for (const [k, v] of Object.entries(manifest.maps)) {
      if (typeof v === 'string') mapPathsToLoad[k] = v;
    }
  }
  if (typeof manifest.map === 'string' && manifest.map.trim()) {
    const primaryKey = manifest.defaultMap || 'metro_default';
    if (!Object.values(mapPathsToLoad).includes(manifest.map)) {
      mapPathsToLoad[primaryKey] = manifest.map;
    }
  }

  await Promise.all(
    Object.entries(mapPathsToLoad).map(async ([mapKey, mapPath]) => {
      try {
        const entry = findZipEntry(zip, manifestDir, mapPath);
        if (!entry) throw new Error(`Map "${mapPath}" not found in ZIP.`);
        const rawMap = JSON.parse(await entry.async('string')) as unknown;
        if (!validateMapAsset(rawMap)) throw new Error('Invalid map JSON schema.');
        const resolvedId = rawMap.id || mapKey;
        maps[resolvedId] = rawMap;
      } catch (err) {
        const issue: AssetIssue = {
          severity: 'error',
          category: 'map',
          id: mapKey,
          path: mapPath,
          message: err instanceof Error ? err.message : String(err),
        };
        logAssetIssue(issue);
        issues.push(issue);
      }
    }),
  );

  const mapIds = Object.keys(maps);
  if (mapIds.length === 0) {
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'map',
      id: 'world_map',
      path: manifest.map || file.name,
      message: 'No valid map files could be loaded from ZIP.',
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config,
      issues,
      fatalError: `Fatal Map Error in "${file.name}": no valid maps loaded.`,
      sourceLabel: `ZIP: ${file.name}`,
    };
  }

  const activeMapId =
    manifest.defaultMap && maps[manifest.defaultMap] ? manifest.defaultMap : mapIds[0];
  const map = maps[activeMapId];

  const materials: Record<string, ModelMaterialDef> = {};
  if (typeof manifest.materials === 'string' && manifest.materials.trim()) {
    try {
      const matEntry = findZipEntry(zip, manifestDir, manifest.materials);
      if (matEntry) {
        const parsed = JSON.parse(await matEntry.async('string')) as unknown;
        if (!validateMaterialsRecord(parsed)) throw new Error('Invalid materials JSON schema');
        Object.assign(materials, parsed);
      }
    } catch (err) {
      const issue: AssetIssue = {
        severity: 'error',
        category: 'material',
        id: 'materials',
        path: manifest.materials,
        message: err instanceof Error ? err.message : String(err),
      };
      logAssetIssue(issue);
      issues.push(issue);
    }
  }

  const lightbars: Record<string, LightbarAssetDef> = {};
  const vehicleDefs: Record<string, VehicleAssetDef> = {};
  const animations: Record<string, HumanoidAnimClipDef> = {};
  const textures: Record<string, ProceduralTextureAsset> = {};
  const models: Record<string, ProceduralModelAsset> = {};
  const audio: Record<string, ProceduralAudioAsset> = {};
  const media: Record<string, ImportedMediaAsset> = {};
  const rawPackageFiles: Record<string, Uint8Array> = {};

  await Promise.all([
    Promise.all(
      Object.entries(manifest.lightbars ?? {}).map(async ([key, path]) => {
        try {
          const entry = findZipEntry(zip, manifestDir, path);
          if (!entry) throw new Error('File not found in ZIP');
          const parsed = JSON.parse(await entry.async('string')) as unknown;
          if (!validateLightbarAsset(parsed)) throw new Error('Invalid lightbar JSON schema');
          lightbars[parsed.id || key] = parsed;
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'lightbar',
            id: key,
            path,
            message: err instanceof Error ? err.message : String(err),
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.vehicles ?? {}).map(async ([key, path]) => {
        try {
          const entry = findZipEntry(zip, manifestDir, path);
          if (!entry) throw new Error('File not found in ZIP');
          const parsed = JSON.parse(await entry.async('string')) as unknown;
          if (!validateVehicleAsset(parsed)) throw new Error('Invalid vehicle JSON schema');
          vehicleDefs[parsed.id || key] = parsed;
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'vehicle',
            id: key,
            path,
            message: err instanceof Error ? err.message : String(err),
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.animations ?? {}).map(async ([key, path]) => {
        try {
          const entry = findZipEntry(zip, manifestDir, path);
          if (!entry) throw new Error('File not found in ZIP');
          const parsed = JSON.parse(await entry.async('string')) as unknown;
          if (!validateAnimationAsset(parsed)) throw new Error('Invalid animation JSON schema');
          for (const [clipKey, clip] of Object.entries(parsed.clips)) {
            animations[clip.id || clipKey] = clip;
          }
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'animation',
            id: key,
            path,
            message: err instanceof Error ? err.message : String(err),
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.textures ?? {}).map(async ([key, path]) => {
        try {
          const entry = findZipEntry(zip, manifestDir, path);
          if (!entry) throw new Error('File not found in ZIP');
          const isImageFile = /\.(png|webp|jpe?g)(\?.*)?$/i.test(path);
          const compiledMeta = manifest.compiledAssets?.textures?.[key];
          if (isImageFile || compiledMeta) {
            const bytes = await entry.async('uint8array');
            const copy = new Uint8Array(bytes.byteLength);
            copy.set(bytes);
            const extFmt = path.toLowerCase().endsWith('.webp') ? 'webp' : 'png';
            const mime = extFmt === 'webp' ? 'image/webp' : 'image/png';
            rawPackageFiles[`textures/${key}.${extFmt}`] = copy;
            const objUrl = URL.createObjectURL(new Blob([copy], { type: mime }));
            const img = await decodeImageElement(objUrl);
            URL.revokeObjectURL(objUrl);
            textures[key] = {
              format: 'jdata-texture-v2',
              id: key,
              seed: 1,
              width: compiledMeta?.width ?? (img.naturalWidth || img.width || 256),
              height: compiledMeta?.height ?? (img.naturalHeight || img.height || 256),
              colorSpace: compiledMeta?.colorSpace ?? 'srgb',
              targetFormat: compiledMeta?.format ?? extFmt,
              compiledUrl: path,
              compiledFormat: compiledMeta?.format ?? extFmt,
              compiledImage: img,
              repeat: compiledMeta?.repeat,
              anisotropy: compiledMeta?.anisotropy,
              layers: [],
            };
            return;
          }
          const parsed = JSON.parse(await entry.async('string')) as unknown;
          if (!validateTextureAsset(parsed)) throw new Error('Invalid texture JSON schema');
          textures[key] = parsed;
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'texture',
            id: key,
            path,
            message: `${err instanceof Error ? err.message : String(err)} (using magenta fallback)`,
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.models ?? {}).map(async ([key, path]) => {
        try {
          const entry = findZipEntry(zip, manifestDir, path);
          if (!entry) throw new Error('File not found in ZIP');
          const isBinaryModel = /\.bobj(\?.*)?$/i.test(path);
          if (isBinaryModel || manifest.compiledAssets?.models?.[key]) {
            const bytes = await entry.async('uint8array');
            rawPackageFiles[`models/${key}.bobj`] = bytes;
            const decoded = decodeBobjBinaryModel(bytes);
            models[key] = {
              format: 'jdata-model-v2',
              id: decoded.id || key,
              seed: decoded.seed,
              flags: decoded.flags,
              materials: decoded.materials,
              parts: [],
              compiledUrl: path,
              compiledBinary: decoded,
            };
            return;
          }
          const parsed = JSON.parse(await entry.async('string')) as unknown;
          if (!validateModelAsset(parsed)) throw new Error('Invalid model JSON schema');
          models[key] = parsed;
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'model',
            id: key,
            path,
            message: `${err instanceof Error ? err.message : String(err)} (using magenta cube fallback)`,
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.audio ?? {}).map(async ([key, path]) => {
        try {
          const entry = findZipEntry(zip, manifestDir, path);
          if (!entry) throw new Error('File not found in ZIP');
          const isAudioFile = /\.(wav|mp3|ogg)(\?.*)?$/i.test(path);
          const compiledMeta = manifest.compiledAssets?.audio?.[key];
          if (isAudioFile || compiledMeta) {
            const bytes = await entry.async('uint8array');
            const extFmt = path.toLowerCase().endsWith('.mp3') ? 'mp3' : 'wav';
            rawPackageFiles[`audio/${key}.${extFmt}`] = bytes;
            const mediaItem = await createMediaAssetFromBytes(
              `__zip_audio_${key}`,
              'audio',
              path,
              bytes,
              undefined,
              `${key}.${extFmt}`,
            );
            media[mediaItem.id] = mediaItem;
            audio[key] = {
              format: 'jdata-audio-v2',
              id: key,
              seed: 1,
              kind: compiledMeta?.kind ?? (key.startsWith('siren_') ? 'siren_sweep' : 'filtered_noise_burst'),
              targetFormat: compiledMeta?.format ?? extFmt,
              compiledUrl: mediaItem.objectUrl,
              compiledFormat: compiledMeta?.format ?? extFmt,
              loopDurationSec: compiledMeta?.durationSec,
              gain: compiledMeta?.gain ?? 0.35,
            };
            return;
          }
          const parsed = JSON.parse(await entry.async('string')) as unknown;
          if (!validateAudioAsset(parsed)) throw new Error('Invalid audio JSON schema');
          audio[key] = parsed;
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'audio',
            id: key,
            path,
            message: err instanceof Error ? err.message : String(err),
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.media ?? {}).map(async ([key, meta]) => {
        try {
          const entry = findZipEntry(zip, manifestDir, meta.path);
          if (!entry) throw new Error(`Media "${meta.path}" not found in ZIP`);
          const bytes = await entry.async('uint8array');
          media[key] = await createMediaAssetFromBytes(
            key,
            meta.kind,
            meta.path,
            bytes,
            meta.mimeType,
            meta.filename,
          );
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'media',
            id: key,
            path: meta.path,
            message: err instanceof Error ? err.message : String(err),
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
  ]);

  finalizeConfigNormalization(config, vehicleDefs, lightbars, map);
  simEventLog.info(
    'asset',
    'ZIP Pack Imported',
    `Imported "${manifest.packName}" from ${file.name} (${mapIds.length} map(s)).`,
    file.name,
  );

  return {
    assets: {
      manifest,
      config,
      activeMapId,
      map,
      maps,
      materials,
      lightbars,
      vehicleDefs,
      animations,
      textures,
      models,
      audio,
      media,
      rawPackageFiles,
    },
    config,
    issues,
    fatalError: null,
    sourceLabel: `ZIP: ${file.name} (${manifest.packName})`,
  };
}

let cachedSourceManifestPromise: Promise<AssetManifest | null> | null = null;

async function getSourceManifestCached(): Promise<AssetManifest | null> {
  if (!cachedSourceManifestPromise) {
    cachedSourceManifestPromise = fetchJsonStrict<AssetManifest>('/jdataassets/manifest.json').catch(
      () => null,
    );
  }
  return cachedSourceManifestPromise;
}

export async function hydrateCompiledModelSource(
  id: string,
  assets: LoadedJsonAssets,
): Promise<boolean> {
  const existing = assets.models[id];
  if (!existing || existing.parts.length > 0) return false;
  const srcManifest = await getSourceManifestCached();
  const path = srcManifest?.models?.[id];
  if (!path) return false;
  try {
    const raw = await fetchJsonStrict<unknown>(path);
    if (!validateModelAsset(raw)) return false;
    // Re-check in case user already began editing
    if (assets.models[id]?.parts.length === 0) {
      assets.models[id] = {
        ...raw,
        compiledBinary: existing.compiledBinary,
        compiledUrl: existing.compiledUrl,
      };
      return true;
    }
  } catch {
    // ignore missing source json
  }
  return false;
}

export async function hydrateCompiledTextureSource(
  id: string,
  assets: LoadedJsonAssets,
): Promise<boolean> {
  const existing = assets.textures[id];
  if (!existing || existing.layers.length > 0) return false;
  const srcManifest = await getSourceManifestCached();
  const path = srcManifest?.textures?.[id];
  if (!path) return false;
  try {
    const raw = await fetchJsonStrict<unknown>(path);
    if (!validateTextureAsset(raw)) return false;
    if (assets.textures[id]?.layers.length === 0) {
      assets.textures[id] = {
        ...raw,
        compiledImage: existing.compiledImage,
        compiledUrl: existing.compiledUrl,
        compiledFormat: existing.compiledFormat,
      };
      return true;
    }
  } catch {
    // ignore missing source json
  }
  return false;
}

export async function hydrateCompiledAudioSource(
  id: string,
  assets: LoadedJsonAssets,
): Promise<boolean> {
  const existing = assets.audio[id];
  if (!existing || existing.siren || existing.chirp || existing.noiseBurst || existing.clip) {
    return false;
  }
  const srcManifest = await getSourceManifestCached();
  const path = srcManifest?.audio?.[id];
  if (!path) return false;
  try {
    const raw = await fetchJsonStrict<unknown>(path);
    if (!validateAudioAsset(raw)) return false;
    const cur = assets.audio[id];
    if (cur && !cur.siren && !cur.chirp && !cur.noiseBurst && !cur.clip) {
      assets.audio[id] = {
        ...raw,
        compiledUrl: cur.compiledUrl,
        compiledFormat: cur.compiledFormat,
      };
      return true;
    }
  } catch {
    // ignore missing source json
  }
  return false;
}

export async function exportAssetBundleToZip(assets: LoadedJsonAssets): Promise<Blob> {
  const zip = new JSZip();

  await Promise.all([
    ...Object.keys(assets.models).map((id) => hydrateCompiledModelSource(id, assets)),
    ...Object.keys(assets.textures).map((id) => hydrateCompiledTextureSource(id, assets)),
    ...Object.keys(assets.audio).map((id) => hydrateCompiledAudioSource(id, assets)),
  ]);

  syncMapOwnedConfig(assets.map, assets.config);
  const allMaps: Record<string, CustomMapAsset> = {
    ...assets.maps,
    [assets.activeMapId || assets.map.id]: assets.map,
  };
  const primaryId = assets.activeMapId || assets.map.id || Object.keys(allMaps)[0] || 'metro_default';
  const primaryMapRel = `maps/${primaryId}.json`;

  const mediaKeys = Object.keys(assets.media ?? {}).filter((k) => !k.startsWith('__zip_audio_'));
  const hasMaterials = Object.keys(assets.materials ?? {}).length > 0;
  const hasMedia = mediaKeys.length > 0;
  const hasLightbars = Object.keys(assets.lightbars ?? {}).length > 0;
  const hasVehicles = Object.keys(assets.vehicleDefs ?? {}).length > 0;
  const hasAnimations = Object.keys(assets.animations ?? {}).length > 0;

  const exportedManifest: AssetManifest = {
    formatVersion: '1.5.0',
    packName: assets.manifest.packName,
    config: 'engine_config.json',
    map: primaryMapRel,
    defaultMap: primaryId,
    maps: {},
    ...(hasMaterials ? { materials: 'materials.json' } : {}),
    ...(hasLightbars ? { lightbars: {} } : {}),
    ...(hasVehicles ? { vehicles: {} } : {}),
    ...(hasAnimations ? { animations: {} } : {}),
    textures: {},
    models: {},
    audio: {},
    ...(hasMedia ? { media: {} } : {}),
  };

  const exportedConfig: EngineConfigAsset = {
    ...assets.config,
    format: 'jdata-config-v3',
    version: '1.5.0',
  };
  zip.file('engine_config.json', JSON.stringify(exportedConfig, null, 2));

  for (const [id, mapAsset] of Object.entries(allMaps)) {
    const rel = `maps/${id}.json`;
    exportedManifest.maps![id] = rel;
    zip.file(rel, JSON.stringify({ ...mapAsset, format: 'jdata-map-v3' }, null, 2));
  }

  if (hasMaterials) {
    zip.file('materials.json', JSON.stringify(assets.materials, null, 2));
  }

  if (hasLightbars && exportedManifest.lightbars) {
    for (const [id, lb] of Object.entries(assets.lightbars)) {
      const rel = `lightbars/${id}.json`;
      exportedManifest.lightbars[id] = rel;
      zip.file(rel, JSON.stringify({ ...lb, format: lb.format ?? 'jdata-lightbar-v4' }, null, 2));
    }
  }

  if (hasVehicles && exportedManifest.vehicles) {
    for (const [id, veh] of Object.entries(assets.vehicleDefs)) {
      const rel = `vehicles/${id}.json`;
      exportedManifest.vehicles[id] = rel;
      zip.file(rel, JSON.stringify({ ...veh, format: veh.format ?? 'jdata-vehicle-v4' }, null, 2));
    }
  }

  if (hasAnimations && exportedManifest.animations && assets.animations) {
    const animRel = 'animations/humanoid_anims.json';
    exportedManifest.animations.humanoid_core = animRel;
    const animAsset: HumanoidAnimationsAsset = {
      format: 'jdata-anim-v1',
      id: 'humanoid_core',
      clips: assets.animations,
    };
    zip.file(animRel, JSON.stringify(animAsset, null, 2));
  }

  for (const [id, tex] of Object.entries(assets.textures)) {
    if (tex.layers.length === 0 && tex.compiledImage) {
      const ext = tex.compiledFormat === 'webp' || tex.targetFormat === 'webp' ? 'webp' : 'png';
      const rel = `textures/${id}.${ext}`;
      const cachedBytes = assets.rawPackageFiles?.[rel];
      const extracted = cachedBytes ? null : await extractImageRgbaAndBlob(tex.compiledImage);
      const fileBytes = cachedBytes ?? extracted?.pngBytes;
      if (fileBytes && fileBytes.length > 0) {
        const finalExt = cachedBytes ? ext : 'png';
        const finalRel = `textures/${id}.${finalExt}`;
        exportedManifest.textures[id] = finalRel;
        exportedManifest.compiledAssets ??= {};
        exportedManifest.compiledAssets.textures ??= {};
        exportedManifest.compiledAssets.textures[id] = {
          url: finalRel,
          format: finalExt,
          width: extracted?.width ?? tex.width,
          height: extracted?.height ?? tex.height,
          colorSpace: tex.colorSpace,
          repeat: tex.repeat,
          anisotropy: tex.anisotropy,
          byteSize: fileBytes.length,
        };
        zip.file(finalRel, fileBytes);
        continue;
      }
    }
    const rel = `textures/${id}.json`;
    exportedManifest.textures[id] = rel;
    const { compiledImage: _ci, compiledUrl: _cu, compiledFormat: _cf, ...cleanTex } = tex;
    zip.file(rel, JSON.stringify(cleanTex, null, 2));
  }

  for (const [id, model] of Object.entries(assets.models)) {
    const rawBobj = assets.rawPackageFiles?.[`models/${id}.bobj`];
    if (model.parts.length === 0 && rawBobj && rawBobj.length > 0) {
      const rel = `models/${id}.bobj`;
      exportedManifest.models[id] = rel;
      const meta = assets.manifest.compiledAssets?.models?.[id];
      if (meta) {
        exportedManifest.compiledAssets ??= {};
        exportedManifest.compiledAssets.models ??= {};
        exportedManifest.compiledAssets.models[id] = { ...meta, url: rel };
      }
      zip.file(rel, rawBobj);
    } else {
      const rel = `models/${id}.json`;
      exportedManifest.models[id] = rel;
      const { compiledBinary: _cb, compiledUrl: _cu, ...cleanModel } = model;
      zip.file(rel, JSON.stringify(cleanModel, null, 2));
    }
  }

  for (const [id, aud] of Object.entries(assets.audio)) {
    const ext = aud.compiledFormat === 'mp3' || aud.targetFormat === 'mp3' ? 'mp3' : 'wav';
    const relBin = `audio/${id}.${ext}`;
    const hasJsonSource = Boolean(aud.siren || aud.chirp || aud.noiseBurst || aud.clip);
    if (!hasJsonSource && aud.compiledUrl) {
      let bytes = assets.rawPackageFiles?.[relBin];
      if (!bytes) {
        try {
          const res = await fetch(aud.compiledUrl);
          if (res.ok) bytes = new Uint8Array(await res.arrayBuffer());
        } catch {
          bytes = undefined;
        }
      }
      if (bytes && bytes.length > 0) {
        exportedManifest.audio[id] = relBin;
        exportedManifest.compiledAssets ??= {};
        exportedManifest.compiledAssets.audio ??= {};
        exportedManifest.compiledAssets.audio[id] = {
          url: relBin,
          format: ext,
          kind: aud.kind,
          gain: aud.gain,
          durationSec: aud.loopDurationSec,
          byteSize: bytes.length,
        };
        zip.file(relBin, bytes);
        continue;
      }
    }
    const rel = `audio/${id}.json`;
    exportedManifest.audio[id] = rel;
    const { compiledUrl: _cu, compiledFormat: _cf, ...cleanAudio } = aud;
    zip.file(rel, JSON.stringify(cleanAudio, null, 2));
  }

  if (hasMedia && exportedManifest.media) {
    for (const id of mediaKeys) {
      const item = assets.media[id];
      const safeName = (item.filename || `${id}.${item.kind === 'image' ? 'png' : 'wav'}`)
        .replace(/[^a-zA-Z0-9._-]+/g, '_');
      const rel = item.path.startsWith('media/') ? item.path : `media/${safeName}`;
      exportedManifest.media[id] = {
        kind: item.kind,
        path: rel,
        mimeType: item.mimeType,
        filename: item.filename,
      };
      zip.file(rel, item.bytes);
    }
  }

  zip.file('manifest.json', JSON.stringify(exportedManifest, null, 2));
  return await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

function findSmpkEntry(
  entries: Map<string, SmpkUnpackedEntry>,
  assetPath: string,
): SmpkUnpackedEntry | null {
  const cleaned = assetPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const stripped = cleaned.replace(/^packages\/[^/]+\//, '').replace(/^jdataassets\//, '');
  const candidates = [cleaned, stripped];
  for (const c of candidates) {
    const direct = entries.get(c);
    if (direct) return direct;
  }
  const lowerClean = cleaned.toLowerCase();
  const lowerStripped = stripped.toLowerCase();
  for (const [k, v] of entries.entries()) {
    const lk = k.toLowerCase();
    if (
      lk === lowerClean ||
      lk === lowerStripped ||
      lk.endsWith(`/${lowerClean}`) ||
      lk.endsWith(`/${lowerStripped}`)
    ) {
      return v;
    }
  }
  return null;
}

export async function loadAssetBundleFromSmpk(
  smpkBytes: Uint8Array,
  sourceLabel: string,
): Promise<AssetLoadResult> {
  const issues: AssetIssue[] = [];
  const decoder = new TextDecoder();

  let unpacked: ReturnType<typeof SmpkCodec.unpack>;
  try {
    unpacked = SmpkCodec.unpack(smpkBytes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'manifest',
      id: 'smpk_archive',
      path: sourceLabel,
      message: msg,
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config: null,
      issues,
      fatalError: `Fatal SMPK Archive Error (${sourceLabel}): ${msg}`,
      sourceLabel,
    };
  }

  const manifestEntry =
    unpacked.entries.get('pack.json') ?? unpacked.entries.get('manifest.json');
  if (!manifestEntry) {
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'manifest',
      id: 'manifest',
      path: `${sourceLabel}/pack.json`,
      message: 'SMPK archive does not contain pack.json or manifest.json.',
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config: null,
      issues,
      fatalError: `Fatal Pack Error (${sourceLabel}): missing pack.json inside SMPK.`,
      sourceLabel,
    };
  }

  let manifest: AssetManifest;
  try {
    manifest = JSON.parse(decoder.decode(manifestEntry.bytes)) as AssetManifest;
    if (!isObjectRecord(manifest) || typeof manifest.config !== 'string') {
      throw new Error('Manifest inside SMPK missing required "config" reference.');
    }
    if (
      typeof manifest.map !== 'string' &&
      (!isObjectRecord(manifest.maps) || Object.keys(manifest.maps).length === 0)
    ) {
      throw new Error('Manifest inside SMPK missing required "map" or "maps" reference.');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'manifest',
      id: 'manifest',
      path: `${sourceLabel}/pack.json`,
      message: msg,
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config: null,
      issues,
      fatalError: `Fatal SMPK Manifest Error: ${msg}`,
      sourceLabel,
    };
  }

  const rawPackageFiles: Record<string, Uint8Array> = {};
  for (const [entryPath, entryVal] of unpacked.entries.entries()) {
    if (entryVal.bytes.length > 0) {
      rawPackageFiles[entryPath] = entryVal.bytes;
    }
  }

  const configEntry = findSmpkEntry(unpacked.entries, manifest.config);
  if (!configEntry) {
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'config',
      id: 'engine_config',
      path: manifest.config,
      message: `Missing required engine config "${manifest.config}" inside SMPK.`,
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config: null,
      issues,
      fatalError: `Fatal Engine Config Missing inside SMPK: ${manifest.config}`,
      sourceLabel,
    };
  }

  let config: EngineConfigAsset;
  try {
    const rawConfig = JSON.parse(decoder.decode(configEntry.bytes)) as unknown;
    if (!validateEngineConfig(rawConfig)) {
      throw new Error('Engine config inside SMPK failed schema validation.');
    }
    config = rawConfig;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'config',
      id: 'engine_config',
      path: manifest.config,
      message: msg,
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config: null,
      issues,
      fatalError: `Fatal Engine Config Error inside SMPK: ${msg}`,
      sourceLabel,
    };
  }

  const maps: Record<string, CustomMapAsset> = {};
  const mapPathsToLoad: Record<string, string> = {};
  if (isObjectRecord(manifest.maps)) {
    for (const [k, v] of Object.entries(manifest.maps)) {
      if (typeof v === 'string') mapPathsToLoad[k] = v;
    }
  }
  if (typeof manifest.map === 'string' && manifest.map.trim()) {
    const primaryKey = manifest.defaultMap || 'metro_default';
    if (!Object.values(mapPathsToLoad).includes(manifest.map)) {
      mapPathsToLoad[primaryKey] = manifest.map;
    }
  }

  for (const [mapKey, mapPath] of Object.entries(mapPathsToLoad)) {
    try {
      const entry = findSmpkEntry(unpacked.entries, mapPath);
      if (!entry) throw new Error(`Map "${mapPath}" not found in SMPK.`);
      const rawMap = JSON.parse(decoder.decode(entry.bytes)) as unknown;
      if (!validateMapAsset(rawMap)) throw new Error('Invalid map JSON schema.');
      maps[rawMap.id || mapKey] = rawMap;
    } catch (err) {
      const issue: AssetIssue = {
        severity: 'error',
        category: 'map',
        id: mapKey,
        path: mapPath,
        message: err instanceof Error ? err.message : String(err),
      };
      logAssetIssue(issue);
      issues.push(issue);
    }
  }

  const mapIds = Object.keys(maps);
  if (mapIds.length === 0) {
    const issue: AssetIssue = {
      severity: 'fatal',
      category: 'map',
      id: 'world_map',
      path: manifest.map || sourceLabel,
      message: 'No valid map files could be decoded from SMPK.',
    };
    logAssetIssue(issue);
    issues.push(issue);
    return {
      assets: null,
      config,
      issues,
      fatalError: `Fatal Map Error inside SMPK: no playable maps loaded.`,
      sourceLabel,
    };
  }

  const activeMapId =
    manifest.defaultMap && maps[manifest.defaultMap] ? manifest.defaultMap : mapIds[0];
  const map = maps[activeMapId];

  const materials: Record<string, ModelMaterialDef> = {};
  if (typeof manifest.materials === 'string' && manifest.materials.trim()) {
    try {
      const matEntry = findSmpkEntry(unpacked.entries, manifest.materials);
      if (matEntry) {
        const parsed = JSON.parse(decoder.decode(matEntry.bytes)) as unknown;
        if (!validateMaterialsRecord(parsed)) throw new Error('Invalid materials JSON schema.');
        Object.assign(materials, parsed);
      }
    } catch (err) {
      const issue: AssetIssue = {
        severity: 'error',
        category: 'material',
        id: 'materials',
        path: manifest.materials,
        message: err instanceof Error ? err.message : String(err),
      };
      logAssetIssue(issue);
      issues.push(issue);
    }
  }

  const lightbars: Record<string, LightbarAssetDef> = {};
  const vehicleDefs: Record<string, VehicleAssetDef> = {};
  const animations: Record<string, HumanoidAnimClipDef> = {};
  const textures: Record<string, ProceduralTextureAsset> = {};
  const models: Record<string, ProceduralModelAsset> = {};
  const audio: Record<string, ProceduralAudioAsset> = {};
  const media: Record<string, ImportedMediaAsset> = {};

  for (const [key, rawPath] of Object.entries(manifest.lightbars ?? {})) {
    try {
      const entry = findSmpkEntry(unpacked.entries, rawPath);
      if (!entry) throw new Error('File not found in SMPK');
      const parsed = JSON.parse(decoder.decode(entry.bytes)) as unknown;
      if (!validateLightbarAsset(parsed)) throw new Error('Invalid lightbar JSON schema');
      lightbars[parsed.id || key] = parsed;
    } catch (err) {
      const issue: AssetIssue = {
        severity: 'error',
        category: 'lightbar',
        id: key,
        path: rawPath,
        message: err instanceof Error ? err.message : String(err),
      };
      logAssetIssue(issue);
      issues.push(issue);
    }
  }

  for (const [key, rawPath] of Object.entries(manifest.vehicles ?? {})) {
    try {
      const entry = findSmpkEntry(unpacked.entries, rawPath);
      if (!entry) throw new Error('File not found in SMPK');
      const parsed = JSON.parse(decoder.decode(entry.bytes)) as unknown;
      if (!validateVehicleAsset(parsed)) throw new Error('Invalid vehicle JSON schema');
      vehicleDefs[parsed.id || key] = parsed;
    } catch (err) {
      const issue: AssetIssue = {
        severity: 'error',
        category: 'vehicle',
        id: key,
        path: rawPath,
        message: err instanceof Error ? err.message : String(err),
      };
      logAssetIssue(issue);
      issues.push(issue);
    }
  }

  for (const [key, rawPath] of Object.entries(manifest.animations ?? {})) {
    try {
      const entry = findSmpkEntry(unpacked.entries, rawPath);
      if (!entry) throw new Error('File not found in SMPK');
      const parsed = JSON.parse(decoder.decode(entry.bytes)) as unknown;
      if (!validateAnimationAsset(parsed)) throw new Error('Invalid animation JSON schema');
      for (const [clipKey, clip] of Object.entries(parsed.clips)) {
        animations[clip.id || clipKey] = clip;
      }
    } catch (err) {
      const issue: AssetIssue = {
        severity: 'error',
        category: 'animation',
        id: key,
        path: rawPath,
        message: err instanceof Error ? err.message : String(err),
      };
      logAssetIssue(issue);
      issues.push(issue);
    }
  }

  for (const [key, rawPath] of Object.entries(manifest.models ?? {})) {
    try {
      const entry = findSmpkEntry(unpacked.entries, rawPath);
      if (!entry) throw new Error('Model not found in SMPK');
      const isBinaryModel = /\.bobj(\?.*)?$/i.test(rawPath) || entry.kind === 'bobj';
      if (isBinaryModel || manifest.compiledAssets?.models?.[key]) {
        const decoded = decodeBobjBinaryModel(entry.bytes);
        models[key] = {
          format: 'jdata-model-v2',
          id: decoded.id || key,
          seed: decoded.seed,
          flags: decoded.flags,
          materials: decoded.materials,
          parts: [],
          compiledUrl: rawPath,
          compiledBinary: decoded,
        };
      } else {
        const parsed = JSON.parse(decoder.decode(entry.bytes)) as unknown;
        if (!validateModelAsset(parsed)) throw new Error('Invalid model JSON schema');
        models[key] = parsed;
      }
    } catch (err) {
      const issue: AssetIssue = {
        severity: 'error',
        category: 'model',
        id: key,
        path: rawPath,
        message: `${err instanceof Error ? err.message : String(err)} (using magenta cube fallback)`,
      };
      logAssetIssue(issue);
      issues.push(issue);
    }
  }

  await Promise.all([
    Promise.all(
      Object.entries(manifest.textures ?? {}).map(async ([key, rawPath]) => {
        try {
          const entry = findSmpkEntry(unpacked.entries, rawPath);
          if (!entry) throw new Error('Texture not found in SMPK');
          const compiledMeta = manifest.compiledAssets?.textures?.[key];
          if (entry.rgba && entry.width && entry.height) {
            const canvas = rgbaToCanvasElement(entry.rgba, entry.width, entry.height);
            const extFmt = rawPath.toLowerCase().endsWith('.webp') ? 'webp' : 'png';
            textures[key] = {
              format: 'jdata-texture-v2',
              id: key,
              seed: 1,
              width: entry.width,
              height: entry.height,
              colorSpace: compiledMeta?.colorSpace ?? 'srgb',
              targetFormat: compiledMeta?.format ?? extFmt,
              compiledUrl: rawPath,
              compiledFormat: compiledMeta?.format ?? extFmt,
              compiledImage: canvas,
              repeat: compiledMeta?.repeat,
              anisotropy: compiledMeta?.anisotropy,
              layers: [],
            };
            return;
          }
          const isImageFile = /\.(png|webp|jpe?g)(\?.*)?$/i.test(rawPath) || entry.kind === 'texture';
          if (isImageFile || compiledMeta) {
            const extFmt = rawPath.toLowerCase().endsWith('.webp') ? 'webp' : 'png';
            const mime = entry.mimeType ?? (extFmt === 'webp' ? 'image/webp' : 'image/png');
            const copy = new Uint8Array(entry.bytes.length);
            copy.set(entry.bytes);
            const objUrl = URL.createObjectURL(new Blob([copy], { type: mime }));
            const img = await decodeImageElement(objUrl);
            URL.revokeObjectURL(objUrl);
            textures[key] = {
              format: 'jdata-texture-v2',
              id: key,
              seed: 1,
              width: compiledMeta?.width ?? (img.naturalWidth || img.width || 256),
              height: compiledMeta?.height ?? (img.naturalHeight || img.height || 256),
              colorSpace: compiledMeta?.colorSpace ?? 'srgb',
              targetFormat: compiledMeta?.format ?? extFmt,
              compiledUrl: rawPath,
              compiledFormat: compiledMeta?.format ?? extFmt,
              compiledImage: img,
              repeat: compiledMeta?.repeat,
              anisotropy: compiledMeta?.anisotropy,
              layers: [],
            };
            return;
          }
          const parsed = JSON.parse(decoder.decode(entry.bytes)) as unknown;
          if (!validateTextureAsset(parsed)) throw new Error('Invalid texture JSON schema');
          textures[key] = parsed;
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'texture',
            id: key,
            path: rawPath,
            message: `${err instanceof Error ? err.message : String(err)} (using magenta fallback)`,
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.audio ?? {}).map(async ([key, rawPath]) => {
        try {
          const entry = findSmpkEntry(unpacked.entries, rawPath);
          if (!entry) throw new Error('Audio not found in SMPK');
          const isAudioFile = /\.(wav|mp3|ogg)(\?.*)?$/i.test(rawPath) || entry.kind === 'wav';
          const compiledMeta = manifest.compiledAssets?.audio?.[key];
          if (isAudioFile || compiledMeta) {
            const extFmt = rawPath.toLowerCase().endsWith('.mp3') ? 'mp3' : 'wav';
            const mediaItem = await createMediaAssetFromBytes(
              `__zip_audio_${key}`,
              'audio',
              rawPath,
              entry.bytes,
              entry.mimeType,
              `${key}.${extFmt}`,
            );
            media[mediaItem.id] = mediaItem;
            audio[key] = {
              format: 'jdata-audio-v2',
              id: key,
              seed: 1,
              kind: compiledMeta?.kind ?? (key.startsWith('siren_') ? 'siren_sweep' : 'filtered_noise_burst'),
              targetFormat: compiledMeta?.format ?? extFmt,
              compiledUrl: mediaItem.objectUrl,
              compiledFormat: compiledMeta?.format ?? extFmt,
              loopDurationSec: compiledMeta?.durationSec,
              gain: compiledMeta?.gain ?? 0.35,
            };
            return;
          }
          const parsed = JSON.parse(decoder.decode(entry.bytes)) as unknown;
          if (!validateAudioAsset(parsed)) throw new Error('Invalid audio JSON schema');
          audio[key] = parsed;
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'audio',
            id: key,
            path: rawPath,
            message: err instanceof Error ? err.message : String(err),
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
    Promise.all(
      Object.entries(manifest.media ?? {}).map(async ([key, meta]) => {
        try {
          const entry = findSmpkEntry(unpacked.entries, meta.path);
          if (!entry) throw new Error(`Media "${meta.path}" not found in SMPK`);
          media[key] = await createMediaAssetFromBytes(
            key,
            meta.kind,
            meta.path,
            entry.bytes,
            meta.mimeType,
            meta.filename,
          );
        } catch (err) {
          const issue: AssetIssue = {
            severity: 'error',
            category: 'media',
            id: key,
            path: meta.path,
            message: err instanceof Error ? err.message : String(err),
          };
          logAssetIssue(issue);
          issues.push(issue);
        }
      }),
    ),
  ]);

  finalizeConfigNormalization(config, vehicleDefs, lightbars, map);
  const ratioPct =
    unpacked.totalRawBytes > 0
      ? ((1 - unpacked.compressedBytes / unpacked.totalRawBytes) * 100).toFixed(1)
      : '0.0';
  simEventLog.info(
    'asset',
    'SMPK Pack Loaded',
    `Loaded "${manifest.packName}" (${Math.round(unpacked.compressedBytes / 1024)} KB SMPK, ${ratioPct}% smaller than ${Math.round(unpacked.totalRawBytes / 1024)} KB raw).`,
    sourceLabel,
  );

  return {
    assets: {
      manifest,
      config,
      activeMapId,
      map,
      maps,
      materials,
      lightbars,
      vehicleDefs,
      animations,
      textures,
      models,
      audio,
      media,
      rawPackageFiles,
    },
    config,
    issues,
    fatalError: null,
    sourceLabel: `SMPK (${manifest.packName} · ${Math.round(unpacked.compressedBytes / 1024)} KB)`,
  };
}

export async function loadAssetBundleFromFile(file: File): Promise<AssetLoadResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (SmpkCodec.isSmpkBuffer(bytes)) {
    return await loadAssetBundleFromSmpk(bytes, `SMPK: ${file.name}`);
  }
  return await loadJsonAssetBundleFromZip(file);
}

export async function exportAssetBundleToSmpk(assets: LoadedJsonAssets): Promise<{
  bytes: Uint8Array;
  totalRawBytes: number;
  compressedBytes: number;
}> {
  syncMapOwnedConfig(assets.map, assets.config);
  const encoder = new TextEncoder();
  const smpkFiles: SmpkInputFile[] = [];

  const allMaps: Record<string, CustomMapAsset> = {
    ...assets.maps,
    [assets.activeMapId || assets.map.id]: assets.map,
  };
  const primaryId =
    assets.activeMapId || assets.map.id || Object.keys(allMaps)[0] || 'metro_default';

  const mediaKeys = Object.keys(assets.media ?? {}).filter((k) => !k.startsWith('__zip_audio_'));
  const hasMaterials = Object.keys(assets.materials ?? {}).length > 0;
  const hasMedia = mediaKeys.length > 0;
  const hasLightbars = Object.keys(assets.lightbars ?? {}).length > 0;
  const hasVehicles = Object.keys(assets.vehicleDefs ?? {}).length > 0;
  const hasAnimations = Object.keys(assets.animations ?? {}).length > 0;

  const packManifest: AssetManifest = {
    formatVersion: assets.manifest.formatVersion || '1.5.0',
    packName: assets.manifest.packName || 'metro_precinct_core',
    formatType: 'compiled-pack',
    config: 'config/engine_config.json',
    map: `maps/${primaryId}.json`,
    defaultMap: primaryId,
    maps: {},
    ...(hasMaterials ? { materials: 'config/materials.json' } : {}),
    ...(hasLightbars ? { lightbars: {} } : {}),
    ...(hasVehicles ? { vehicles: {} } : {}),
    ...(hasAnimations ? { animations: {} } : {}),
    textures: {},
    models: {},
    audio: {},
    compiledAssets: {
      textures: {},
      audio: {},
      models: {},
    },
    ...(hasMedia ? { media: {} } : {}),
  };

  const exportedConfig: EngineConfigAsset = {
    ...assets.config,
    format: 'jdata-config-v3',
    version: assets.manifest.formatVersion || '1.5.0',
  };
  smpkFiles.push({
    path: packManifest.config,
    kind: 'json',
    bytes: encoder.encode(JSON.stringify(exportedConfig)),
  });

  for (const [id, mapAsset] of Object.entries(allMaps)) {
    const rel = `maps/${id}.json`;
    packManifest.maps![id] = rel;
    smpkFiles.push({
      path: rel,
      kind: 'json',
      bytes: encoder.encode(JSON.stringify({ ...mapAsset, format: 'jdata-map-v3' })),
    });
  }

  if (hasMaterials && packManifest.materials) {
    smpkFiles.push({
      path: packManifest.materials,
      kind: 'json',
      bytes: encoder.encode(JSON.stringify(assets.materials)),
    });
  }

  if (hasLightbars && packManifest.lightbars) {
    for (const [id, lb] of Object.entries(assets.lightbars)) {
      const rel = `lightbars/${id}.json`;
      packManifest.lightbars[id] = rel;
      smpkFiles.push({
        path: rel,
        kind: 'json',
        bytes: encoder.encode(JSON.stringify({ ...lb, format: lb.format ?? 'jdata-lightbar-v4' })),
      });
    }
  }

  if (hasVehicles && packManifest.vehicles) {
    for (const [id, veh] of Object.entries(assets.vehicleDefs)) {
      const rel = `vehicles/${id}.json`;
      packManifest.vehicles[id] = rel;
      smpkFiles.push({
        path: rel,
        kind: 'json',
        bytes: encoder.encode(JSON.stringify({ ...veh, format: veh.format ?? 'jdata-vehicle-v4' })),
      });
    }
  }

  if (hasAnimations && packManifest.animations && assets.animations) {
    const animRel = 'animations/humanoid_anims.json';
    packManifest.animations.humanoid_core = animRel;
    const animAsset: HumanoidAnimationsAsset = {
      format: 'jdata-anim-v1',
      id: 'humanoid_core',
      clips: assets.animations,
    };
    smpkFiles.push({
      path: animRel,
      kind: 'json',
      bytes: encoder.encode(JSON.stringify(animAsset)),
    });
  }

  for (const [id, model] of Object.entries(assets.models)) {
    const rawBobj = assets.rawPackageFiles?.[`models/${id}.bobj`];
    if (model.parts.length === 0 && rawBobj && rawBobj.length > 0) {
      const rel = `models/${id}.bobj`;
      packManifest.models[id] = rel;
      const meta = assets.manifest.compiledAssets?.models?.[id];
      if (meta) {
        packManifest.compiledAssets!.models![id] = { ...meta, url: rel };
      }
      smpkFiles.push({
        path: rel,
        kind: 'bobj',
        bytes: rawBobj,
      });
    } else {
      const rel = `models/${id}.json`;
      packManifest.models[id] = rel;
      const { compiledBinary: _cb, compiledUrl: _cu, ...cleanModel } = model;
      smpkFiles.push({
        path: rel,
        kind: 'json',
        bytes: encoder.encode(JSON.stringify(cleanModel)),
      });
    }
  }

  for (const [id, tex] of Object.entries(assets.textures)) {
    if (tex.layers.length === 0 && tex.compiledImage) {
      const ext = tex.compiledFormat === 'webp' || tex.targetFormat === 'webp' ? 'webp' : 'png';
      const rel = `textures/${id}.${ext}`;
      packManifest.textures[id] = rel;
      const cachedBytes = assets.rawPackageFiles?.[rel];
      const extracted = await extractImageRgbaAndBlob(tex.compiledImage);
      const fileBytes = cachedBytes ?? extracted?.pngBytes;
      if (fileBytes) {
        packManifest.compiledAssets!.textures![id] = {
          url: rel,
          format: cachedBytes ? ext : 'png',
          width: extracted?.width ?? tex.width,
          height: extracted?.height ?? tex.height,
          colorSpace: tex.colorSpace,
          repeat: tex.repeat,
          anisotropy: tex.anisotropy,
          byteSize: fileBytes.length,
        };
        smpkFiles.push({
          path: rel,
          kind: 'texture',
          bytes: fileBytes,
          rgba: extracted?.rgba,
          width: extracted?.width ?? tex.width,
          height: extracted?.height ?? tex.height,
          mimeType: ext === 'webp' ? 'image/webp' : 'image/png',
        });
        continue;
      }
    }
    const rel = `textures/${id}.json`;
    packManifest.textures[id] = rel;
    const { compiledImage: _ci, compiledUrl: _cu, compiledFormat: _cf, ...cleanTex } = tex;
    smpkFiles.push({
      path: rel,
      kind: 'json',
      bytes: encoder.encode(JSON.stringify(cleanTex)),
    });
  }

  for (const [id, aud] of Object.entries(assets.audio)) {
    const ext = aud.compiledFormat === 'mp3' || aud.targetFormat === 'mp3' ? 'mp3' : 'wav';
    const relBin = `audio/${id}.${ext}`;
    const hasJsonSource = Boolean(aud.siren || aud.chirp || aud.noiseBurst || aud.clip);
    if (!hasJsonSource && aud.compiledUrl) {
      let bytes = assets.rawPackageFiles?.[relBin];
      if (!bytes) {
        try {
          const res = await fetch(aud.compiledUrl);
          if (res.ok) bytes = new Uint8Array(await res.arrayBuffer());
        } catch {
          bytes = undefined;
        }
      }
      if (bytes && bytes.length > 0) {
        packManifest.audio[id] = relBin;
        packManifest.compiledAssets!.audio![id] = {
          url: relBin,
          format: ext,
          kind: aud.kind,
          gain: aud.gain,
          durationSec: aud.loopDurationSec,
          byteSize: bytes.length,
        };
        smpkFiles.push({
          path: relBin,
          kind: ext === 'wav' ? 'wav' : 'binary',
          bytes,
          mimeType: ext === 'mp3' ? 'audio/mpeg' : 'audio/wav',
        });
        continue;
      }
    }
    const rel = `audio/${id}.json`;
    packManifest.audio[id] = rel;
    const { compiledUrl: _cu, compiledFormat: _cf, ...cleanAudio } = aud;
    smpkFiles.push({
      path: rel,
      kind: 'json',
      bytes: encoder.encode(JSON.stringify(cleanAudio)),
    });
  }

  if (hasMedia && packManifest.media) {
    for (const id of mediaKeys) {
      const item = assets.media[id];
      const safeName = (item.filename || `${id}.${item.kind === 'image' ? 'png' : 'wav'}`)
        .replace(/[^a-zA-Z0-9._-]+/g, '_');
      const rel = item.path.startsWith('media/') ? item.path : `media/${safeName}`;
      packManifest.media[id] = {
        kind: item.kind,
        path: rel,
        mimeType: item.mimeType,
        filename: item.filename,
      };
      smpkFiles.push({
        path: rel,
        kind: 'binary',
        bytes: item.bytes,
        mimeType: item.mimeType,
      });
    }
  }

  smpkFiles.push({
    path: 'pack.json',
    kind: 'json',
    bytes: encoder.encode(JSON.stringify(packManifest)),
  });

  const packed = SmpkCodec.pack(smpkFiles, {
    packName: packManifest.packName,
    formatVersion: packManifest.formatVersion,
  });

  return {
    bytes: packed.bytes,
    totalRawBytes: packed.totalRawBytes,
    compressedBytes: packed.compressedBytes,
  };
}
