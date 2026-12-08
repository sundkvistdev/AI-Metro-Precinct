import * as THREE from 'three';
import {
  AssetIssue,
  CustomMapAsset,
  EngineConfigAsset,
  LoadedJsonAssets,
} from '../assets/assetTypes';
import { JsonAudioSynth } from '../assets/jsonAudioSynth';
import { simEventLog } from '../assets/simEventLog';
import { TextureRegistry } from '../assets/textureRegistry';
import { StaticObstacleBVH } from './bvh';
import { CombatSystem } from './combatSystem';
import {
  AvoidanceVehicleProxy,
  ImpatienceReverseState,
  computeAvoidanceSteerAndSpeed,
  updateImpatienceAndReverse,
} from './drivingAvoidance';
import { FootNavGrid } from './footNav';
import { isPointNearArmedNailMat } from './nailMatSystem';
import { dismountUnit, dispatchNearestUnit } from './policeUnitSystem';
import { getSurfaceHeight, TownRoadGraph, WorldConfig } from './roadGraph';
import { disposeGroupContents, SceneWorldHierarchy } from './sceneHierarchy';
import {
  ActiveCrime,
  AssailantActor,
  CivilianVehicle,
  createActorTraits,
  createFootNavState,
  createHumanoidAnimState,
  NailMatActor,
  OfficerActor,
  PedestrianActor,
  PersistentCorpse,
  PersistentWreck,
  PoliceUnit,
  resolveCrimePrimaryAssailant,
  resolveUnitOfficers,
} from './simActors';
import {
  CrimeType,
  CustodyState,
  DrivingMode,
  IncidentStatus,
  SuspectArsenalKind,
  UnitStatus,
  UrgencyLevel,
  WeaponKind,
  WeatherCondition,
} from './types';
import {
  CivilianCarRig,
  createCivilianCar,
  createHumanoid,
  HumanoidRig,
  syncHumanoidArsenalVisuals,
} from './vehicleModels';
import {
  applyVehicleWheelVisuals,
  createVehicleDynState,
  normalizeAngle,
  stepVehicleDynamics,
} from './vehiclePhysics';
import {
  createRagdollState,
  SimVfxManager,
  stepRagdollPhysics,
} from './vfx';

let assailantIdSeq = 1;

function disposeEntityObject(obj: THREE.Object3D): void {
  const wrapper = new THREE.Group();
  wrapper.add(obj);
  disposeGroupContents(wrapper);
}

export function computeUrgencyLevel(urgency: number): UrgencyLevel {
  if (urgency >= 86) return 'critical';
  if (urgency >= 66) return 'high';
  if (urgency >= 42) return 'medium';
  return 'low';
}

function pickSuspectWantedAndArsenal(
  type: CrimeType,
  isPursuit: boolean,
  rifleChance: number,
  rng: () => number,
): {
  arsenal: SuspectArsenalKind;
  weaponKind: WeaponKind;
  wantedLevel: number;
  wantedReason: string;
} {
  const r = rng();
  if (isPursuit || type === CrimeType.VehiclePursuit) {
    const arsenal: SuspectArsenalKind =
      r < 0.24 ? 'unarmed' : r < 0.36 ? 'knife' : r < 0.44 ? 'rifle' : 'pistol';
    const reasons = [
      'Felony Vehicle Evasion',
      'Stolen Vehicle Pursuit',
      'Reckless Endangerment',
    ];
    return {
      arsenal,
      weaponKind: arsenal === 'rifle' ? 'rifle' : 'pistol',
      wantedLevel: arsenal === 'rifle' ? 4 : arsenal === 'pistol' ? 3 : 2,
      wantedReason: reasons[Math.floor(rng() * reasons.length)] ?? 'Felony Vehicle Evasion',
    };
  }
  switch (type) {
    case CrimeType.StorefrontHeist: {
      const arsenal: SuspectArsenalKind =
        r < 0.38 ? 'unarmed' : r < 0.68 ? 'knife' : r < 0.86 ? 'bat' : 'pistol';
      return {
        arsenal,
        weaponKind: 'pistol',
        wantedLevel: arsenal === 'pistol' ? 3 : arsenal === 'unarmed' ? 1 : 2,
        wantedReason: arsenal === 'unarmed' ? 'Shoplifting / Theft' : 'Storefront Burglary',
      };
    }
    case CrimeType.StreetAssault: {
      const arsenal: SuspectArsenalKind =
        r < 0.24 ? 'unarmed' : r < 0.58 ? 'knife' : r < 0.86 ? 'bat' : 'pistol';
      return {
        arsenal,
        weaponKind: 'pistol',
        wantedLevel: arsenal === 'pistol' ? 3 : arsenal === 'unarmed' ? 1 : 2,
        wantedReason: arsenal === 'unarmed' ? 'Disturbing the Peace' : 'Aggravated Battery',
      };
    }
    case CrimeType.ArmedRobbery: {
      const arsenal: SuspectArsenalKind =
        r < rifleChance * 0.85
          ? 'rifle'
          : r < 0.72
          ? 'pistol'
          : r < 0.88
          ? 'knife'
          : 'bat';
      return {
        arsenal,
        weaponKind: arsenal === 'rifle' ? 'rifle' : 'pistol',
        wantedLevel: arsenal === 'rifle' ? 5 : arsenal === 'pistol' ? 4 : 3,
        wantedReason:
          arsenal === 'pistol' || arsenal === 'rifle' ? 'Armed Robbery' : 'Strong-Arm Robbery',
      };
    }
    case CrimeType.ShotsFired:
    default: {
      const arsenal: SuspectArsenalKind =
        r < rifleChance ? 'rifle' : r < 0.9 ? 'pistol' : 'knife';
      return {
        arsenal,
        weaponKind: arsenal === 'rifle' ? 'rifle' : 'pistol',
        wantedLevel: arsenal === 'rifle' ? 5 : 4,
        wantedReason: 'Shots Fired / Felony Assault',
      };
    }
  }
}

function computeInitialUrgency(
  type: CrimeType,
  weaponKind: WeaponKind,
  arsenal: SuspectArsenalKind,
  wantedLevel: number,
  rng: () => number,
): number {
  let base = 50;
  switch (type) {
    case CrimeType.StorefrontHeist:
      base = 30 + Math.round(rng() * 16);
      break;
    case CrimeType.StreetAssault:
      base = 44 + Math.round(rng() * 16);
      break;
    case CrimeType.ArmedRobbery:
      base = 62 + Math.round(rng() * 14);
      break;
    case CrimeType.ShotsFired:
      base = 76 + Math.round(rng() * 16);
      break;
    case CrimeType.VehiclePursuit:
      base = 70 + Math.round(rng() * 16);
      break;
  }
  if (arsenal === 'unarmed') base -= 14;
  else if (arsenal === 'knife' || arsenal === 'bat') base -= 5;
  else if (weaponKind === 'rifle' && type !== CrimeType.VehiclePursuit) base += 10;
  base += (wantedLevel - 2) * 3;
  return THREE.MathUtils.clamp(base, 18, 96);
}

function attachWeaponAndRingToConvertedPed(
  rig: HumanoidRig,
  weaponKind: WeaponKind,
  arsenal: SuspectArsenalKind,
): void {
  if (!rig.muzzleFlash) {
    const gunMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      metalness: 0.82,
      roughness: 0.28,
    });
    const gripMat = new THREE.MeshStandardMaterial({
      color: 0x0f131a,
      roughness: 0.75,
    });
    const barrelLen = weaponKind === 'rifle' ? 0.52 : 0.28;
    const barrel = new THREE.Mesh(
      new THREE.BoxGeometry(0.048, barrelLen, 0.072),
      gunMat,
    );
    barrel.name = 'gun_barrel';
    barrel.position.set(0, -0.49 - barrelLen * 0.35, 0.045);
    barrel.castShadow = true;
    const grip = new THREE.Mesh(
      new THREE.BoxGeometry(0.042, 0.075, 0.12),
      gripMat,
    );
    grip.name = 'gun_grip';
    grip.position.set(0, -0.48, -0.035);
    const flash = new THREE.Mesh(
      new THREE.SphereGeometry(0.11, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xfef08a }),
    );
    flash.position.set(0, -0.58 - barrelLen * 0.65, 0.045);
    flash.visible = false;
    rig.rightArm.add(barrel);
    rig.rightArm.add(grip);
    rig.rightArm.add(flash);
    rig.gunMeshes.push(barrel, grip);
    rig.muzzleFlash = flash;
  }

  if (!rig.threatRing) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.9, 1.25, 28).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: 0xef4444,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
      }),
    );
    ring.position.y = 0.06;
    rig.root.add(ring);
    rig.threatRing = ring;
  }
  rig.threatRing.visible = true;
  syncHumanoidArsenalVisuals(rig, arsenal, 'free');
}

export interface SpawnCrimeParams {
  forcePursuit: boolean;
  crimes: ActiveCrime[];
  crimeCounter: number;
  units: PoliceUnit[];
  officersById: Map<string, OfficerActor>;
  assailants: AssailantActor[];
  civilianCars?: CivilianVehicle[];
  pedestrians?: PedestrianActor[];
  hierarchy: SceneWorldHierarchy;
  roadGraph: TownRoadGraph;
  staticBvh: StaticObstacleBVH;
  config: EngineConfigAsset;
  assets: LoadedJsonAssets;
  textures: TextureRegistry;
  drivingMode: DrivingMode;
  audio: JsonAudioSynth | null;
  rng: () => number;
  map?: CustomMapAsset;
  onAssetIssue?: (issue: AssetIssue) => void;
}

export function spawnCrime(params: SpawnCrimeParams): ActiveCrime | null {
  const {
    forcePursuit,
    crimes,
    crimeCounter,
    units,
    officersById,
    assailants,
    civilianCars,
    pedestrians,
    hierarchy,
    roadGraph,
    staticBvh,
    config,
    assets,
    textures,
    drivingMode,
    audio,
    rng,
    map,
    onAssetIssue,
  } = params;

  const surface = map ?? config.world;
  if (crimes.length >= config.simulation.maxActiveCrimes) return null;

  const isPursuit = forcePursuit || rng() < config.simulation.pursuitTriggerChance;

  // 1) For pursuits, convert an existing active civilian vehicle whenever available
  if (isPursuit && civilianCars && civilianCars.length > 0) {
    const stationClear = civilianCars.filter((c) => !c.immobilized && c.pos.x > -40);
    const pool = stationClear.length > 0 ? stationClear : civilianCars.filter((c) => !c.immobilized);
    if (pool.length > 0) {
      const picked = pool[Math.floor(rng() * pool.length)];
      return promoteCivilianToPursuit({
        civilian: picked,
        civilianCars,
        crimeCounter,
        crimes,
        units,
        officersById,
        assailants,
        hierarchy,
        roadGraph,
        staticBvh,
        config,
        assets,
        textures,
        drivingMode,
        audio,
        rng,
        reason: 'Civilian suspect fled in vehicle',
        map,
        onAssetIssue,
        initiallySpotted: false,
      });
    }
  }

  const footTypes = [
    CrimeType.ArmedRobbery,
    CrimeType.ShotsFired,
    CrimeType.StorefrontHeist,
    CrimeType.StreetAssault,
  ];
  const type = isPursuit
    ? CrimeType.VehiclePursuit
    : footTypes[crimeCounter % footTypes.length];
  const id = `crime-${crimeCounter}`;

  const weaponRoll = pickSuspectWantedAndArsenal(
    type,
    isPursuit,
    config.simulation.suspectRifleChance,
    rng,
  );
  const suspectArsenal = weaponRoll.arsenal;
  const suspectWeaponKind = weaponRoll.weaponKind;
  const wantedLevel = weaponRoll.wantedLevel;
  const wantedReason = weaponRoll.wantedReason;
  const suspectArmor =
    suspectArsenal === 'rifle' ? 40 : suspectArsenal === 'pistol' ? 15 : 0;
  const magSize = config.weapons[suspectWeaponKind].magSize;

  // 2) For foot crimes, convert an existing living pedestrian into the suspect whenever available
  let convertedPed: PedestrianActor | null = null;
  if (!isPursuit && pedestrians && pedestrians.length > 0) {
    const candidates = pedestrians.filter(
      (p) => !p.dead && !p.ragdoll.active && p.pos.x > -42,
    );
    const pool =
      candidates.length > 0
        ? candidates
        : pedestrians.filter((p) => !p.dead && !p.ragdoll.active);
    if (pool.length > 0) {
      const chosen = pool[Math.floor(rng() * pool.length)];
      const idx = pedestrians.indexOf(chosen);
      if (idx >= 0) {
        pedestrians.splice(idx, 1);
        convertedPed = chosen;
      }
    }
  }

  let spot = roadGraph.generateRandomCrimeSpot(rng);
  let pos = new THREE.Vector3(spot.x, 0, spot.z);
  let suspectRig: HumanoidRig;

  if (convertedPed) {
    pos = convertedPed.pos.clone();
    staticBvh.resolveCircle(pos, 0.52);
    pos.y = getSurfaceHeight(pos.x, pos.z, surface);
    suspectRig = convertedPed.rig;
    attachWeaponAndRingToConvertedPed(suspectRig, suspectWeaponKind, suspectArsenal);
    suspectRig.root.position.copy(pos);
    suspectRig.root.visible = true;

    const entry = roadGraph.findNearestRoadEntryPoint(pos.x, pos.z, staticBvh);
    const segNodes = entry.nearestNode.neighbors;
    const neighborId = segNodes[0] ?? entry.nearestNode.id;
    const neighborNode = roadGraph.getNodeById(neighborId);
    const pullYaw = neighborNode
      ? Math.atan2(
          neighborNode.x - entry.nearestNode.x,
          neighborNode.z - entry.nearestNode.z,
        )
      : 0;
    const districts = map?.districts?.length ? map.districts : config.world.districts;
    spot = {
      x: pos.x,
      z: pos.z,
      roadPullOverPos: entry.point.clone(),
      roadPullOverYaw: pullYaw,
      nearestNodeId: entry.nearestNode.id,
      segmentNodeA: entry.nearestNode.id,
      segmentNodeB: neighborId,
      district: districts[crimeCounter % districts.length] ?? spot.district,
    };
  } else {
    suspectRig = createHumanoid(
      'suspect',
      assets,
      textures,
      undefined,
      onAssetIssue,
    );
    syncHumanoidArsenalVisuals(suspectRig, suspectArsenal, 'free');
    staticBvh.resolveCircle(pos, 0.52);
    pos.y = getSurfaceHeight(pos.x, pos.z, surface);
    suspectRig.root.position.copy(pos);
    suspectRig.root.visible = !isPursuit;
    hierarchy.addEntity(suspectRig.root);
  }

  let vehicleRig: CivilianCarRig | null = null;
  let vehicleThreatRing: THREE.Mesh | null = null;
  const vehiclePos = new THREE.Vector3();
  const vehicleDyn = createVehicleDynState();
  let vehicleYaw = 0;
  let vehicleNodeId = spot.nearestNodeId;
  let vehicleNextNodeId = spot.nearestNodeId;

  if (isPursuit) {
    const startNode = roadGraph.getNodeById(spot.nearestNodeId) ?? roadGraph.nodes[0];
    if (startNode) {
      vehicleNextNodeId =
        startNode.neighbors.length > 0
          ? startNode.neighbors[Math.floor(rng() * startNode.neighbors.length)]
          : startNode.id;
      const nextNode = roadGraph.getNodeById(vehicleNextNodeId) ?? startNode;
      const dx = nextNode.x - startNode.x;
      const dz = nextNode.z - startNode.z;
      const len = Math.hypot(dx, dz) || 1;
      const ux = dx / len;
      const uz = dz / len;
      const laneOffset = roadGraph.laneOffset;
      const vx0 = startNode.x + ux * 16 - uz * laneOffset;
      const vz0 = startNode.z + uz * 16 + ux * laneOffset;
      vehiclePos.set(vx0, getSurfaceHeight(vx0, vz0, surface), vz0);
      vehicleYaw = Math.atan2(ux, uz);
      vehicleDyn.vx = ux * 11;
      vehicleDyn.vz = uz * 11;
      vehicleNodeId = startNode.id;
    }

    const variants: ('sedan' | 'hatch')[] = ['sedan', 'hatch'];
    const paletteHexes = config.world.getawayColors.map((c) =>
      parseInt(c.replace('#', ''), 16),
    );
    const colorHex = paletteHexes[crimeCounter % paletteHexes.length] ?? 0x991b1b;
    vehicleRig = createCivilianCar(
      variants[crimeCounter % variants.length],
      colorHex,
      assets,
      textures,
      onAssetIssue,
    );
    vehicleRig.root.position.copy(vehiclePos);
    vehicleRig.root.rotation.y = vehicleYaw;

    vehicleThreatRing = new THREE.Mesh(
      new THREE.RingGeometry(1.75, 2.25, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: 0xef4444,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
      }),
    );
    vehicleThreatRing.position.y = 0.06;
    vehicleRig.root.add(vehicleThreatRing);
    hierarchy.addEntity(vehicleRig.root);
  }

  const assailantId = `assailant-${assailantIdSeq++}`;
  const assailantInitPos = isPursuit ? vehiclePos.clone() : pos.clone();
  const assailant: AssailantActor = {
    id: assailantId,
    crimeId: id,
    rig: suspectRig,
    anim: convertedPed ? convertedPed.anim : createHumanoidAnimState(),
    footNav: createFootNavState(assailantInitPos),
    traits: convertedPed ? convertedPed.traits : createActorTraits(rng, true),
    pos: assailantInitPos,
    yaw: convertedPed ? convertedPed.yaw : rng() * Math.PI * 2,
    velX: 0,
    velZ: 0,
    hp: 100,
    maxHp: 100,
    armor: suspectArmor,
    maxArmor: suspectArmor,
    weaponKind: suspectWeaponKind,
    arsenal: suspectArsenal,
    wantedLevel,
    wantedReason,
    custodyState: 'free' as CustodyState,
    cuffedByOfficerId: null,
    escortingOfficerId: null,
    occupiedUnitId: null,
    occupiedSeatIndex: null,
    surrenderTimer: 0,
    meleeCooldown: 0,
    alive: true,
    inVehicle: isPursuit,
    ammo: magSize,
    reloadTimer: 0,
    recoilKick: 0,
    strafeDir: rng() < 0.5 ? 1 : -1,
    moveTimer: 1.5,
    walkPhase: 0,
    ragdoll: createRagdollState(),
    lastHitDir: new THREE.Vector3(0, 0, 1),
    fireCooldown: 1.1,
    muzzleTimer: 0,
    roamTarget: null,
    roamTimer: 0,
  };
  assailants.push(assailant);

  const baseUrgency = computeInitialUrgency(
    type,
    suspectWeaponKind,
    suspectArsenal,
    wantedLevel,
    rng,
  );
  const initialSpot = isPursuit ? vehiclePos.clone() : pos.clone();

  const crime: ActiveCrime = {
    id,
    caseNumber: 100 + crimeCounter,
    type,
    district: spot.district,
    incidentStatus: isPursuit ? 'pursuit' : 'reported',
    baseUrgency,
    urgency: baseUrgency,
    urgencyLevel: computeUrgencyLevel(baseUrgency),
    pos: initialSpot.clone(),
    roadPullOverPos: isPursuit ? vehiclePos.clone() : spot.roadPullOverPos.clone(),
    roadPullOverYaw: spot.roadPullOverYaw,
    nearestNodeId: spot.nearestNodeId,
    segmentNodeA: spot.segmentNodeA,
    segmentNodeB: spot.segmentNodeB,
    assailantRefs: [assailantId],
    primaryAssailantId: assailantId,
    assignedOfficerRefs: [],
    inVehiclePursuit: isPursuit,
    vehicleRig,
    vehicleThreatRing,
    vehiclePos,
    vehicleYaw,
    vehicleSpeed: isPursuit ? 11 : 0,
    vehicleDyn,
    vehicleMaxSpeed: 18.2 + rng() * 2.4,
    vehicleHp: 100,
    vehicleNodeId,
    vehicleNextNodeId,
    vehicleTurnApex: null,
    vehicleLaneIndex: crimeCounter % 2,
    vehicleLaneLateralPos: undefined,
    vehicleLaneChangeCooldown: 0,
    vehiclePinnedTimer: 0,
    vehicleStuckTimer: 0,
    vehicleImpatience: 0,
    vehicleReverseTimer: 0,
    vehicleReverseSteerDir: 1,
    vehicleImmobilized: false,
    vehicleImmobilizeTilt: 0,
    vehicleTireBlowoutTimer: 0,
    vehicleSmokeTimer: 0,
    vehicleSmokeAccum: 0,
    assignedUnitId: null,
    assignedUnitIds: [],
    backupDispatched: false,
    heavyDeployed: false,
    nailMatAttempts: 0,
    cleanupTimer: 4.5,
    elapsedSec: 0,
    engagedSec: 0,
    reportedPos: initialSpot.clone(),
    lastKnownPos: initialSpot.clone(),
    lastKnownVel: new THREE.Vector3(),
    predictedPos: initialSpot.clone(),
    lastSeenSimTime: -1,
    everSpotted: false,
    hasLineOfSight: false,
    sightLostSec: 0,
    convertedFromPedId: convertedPed?.id,
  };

  crimes.push(crime);
  simEventLog.info(
    'dispatch',
    `New Case #${crime.caseNumber}: ${crime.type}`,
    `${crime.district} • Urgency ${crime.urgency}${
      convertedPed ? ` • Suspect ${convertedPed.id}` : ''
    }${isPursuit ? ' (Vehicle Pursuit)' : ''}`,
  );
  dispatchNearestUnit(
    crime,
    units,
    officersById,
    roadGraph,
    config,
    drivingMode,
    audio,
    false,
    false,
    undefined,
    staticBvh,
    map,
  );
  return crime;
}

export interface PromoteCivilianPursuitParams {
  civilian: CivilianVehicle;
  civilianCars: CivilianVehicle[];
  crimeCounter: number;
  crimes: ActiveCrime[];
  units: PoliceUnit[];
  officersById: Map<string, OfficerActor>;
  assailants: AssailantActor[];
  hierarchy: SceneWorldHierarchy;
  roadGraph: TownRoadGraph;
  staticBvh: StaticObstacleBVH;
  config: EngineConfigAsset;
  assets: LoadedJsonAssets;
  textures: TextureRegistry;
  drivingMode: DrivingMode;
  audio: JsonAudioSynth | null;
  rng: () => number;
  reason: string;
  map?: CustomMapAsset;
  onAssetIssue?: (issue: AssetIssue) => void;
  initiallySpotted?: boolean;
}

export function promoteCivilianToPursuit(
  params: PromoteCivilianPursuitParams,
): ActiveCrime | null {
  const {
    civilian,
    civilianCars,
    crimeCounter,
    crimes,
    units,
    officersById,
    assailants,
    hierarchy,
    roadGraph,
    staticBvh,
    config,
    assets,
    textures,
    drivingMode,
    audio,
    rng,
    reason,
    map,
    onAssetIssue,
    initiallySpotted = true,
  } = params;

  if (civilian.immobilized) return null;
  const civIdx = civilianCars.indexOf(civilian);
  if (civIdx < 0) return null;
  if (crimes.length >= config.simulation.maxActiveCrimes + 2) return null;

  civilianCars.splice(civIdx, 1);

  const id = `crime-${crimeCounter}`;
  const nearestNode = roadGraph.findNearestNode(civilian.pos.x, civilian.pos.z);
  const districts = map?.districts?.length ? map.districts : config.world.districts;
  const district = districts[crimeCounter % districts.length] ?? 'Downtown';

  const suspectRig = createHumanoid(
    'suspect',
    assets,
    textures,
    undefined,
    onAssetIssue,
  );
  suspectRig.root.position.copy(civilian.pos);
  suspectRig.root.visible = false;
  hierarchy.addEntity(suspectRig.root);

  const vehicleThreatRing = new THREE.Mesh(
    new THREE.RingGeometry(1.75, 2.25, 32).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
    }),
  );
  vehicleThreatRing.position.y = 0.06;
  civilian.rig.root.add(vehicleThreatRing);

  const pursuitRoll = pickSuspectWantedAndArsenal(
    CrimeType.VehiclePursuit,
    true,
    config.simulation.suspectRifleChance,
    rng,
  );
  syncHumanoidArsenalVisuals(suspectRig, pursuitRoll.arsenal, 'free');

  const magSize = config.weapons[pursuitRoll.weaponKind].magSize;
  const assailantId = `assailant-${assailantIdSeq++}`;
  const assailantInitPos = civilian.pos.clone();
  const assailant: AssailantActor = {
    id: assailantId,
    crimeId: id,
    rig: suspectRig,
    anim: createHumanoidAnimState(),
    footNav: createFootNavState(assailantInitPos),
    traits: createActorTraits(rng, true),
    pos: assailantInitPos,
    yaw: civilian.yaw,
    velX: 0,
    velZ: 0,
    hp: 100,
    maxHp: 100,
    armor: pursuitRoll.arsenal === 'rifle' ? 35 : pursuitRoll.arsenal === 'pistol' ? 15 : 0,
    maxArmor: pursuitRoll.arsenal === 'rifle' ? 35 : pursuitRoll.arsenal === 'pistol' ? 15 : 0,
    weaponKind: pursuitRoll.weaponKind,
    arsenal: pursuitRoll.arsenal,
    wantedLevel: pursuitRoll.wantedLevel,
    wantedReason: reason || pursuitRoll.wantedReason,
    custodyState: 'free',
    cuffedByOfficerId: null,
    escortingOfficerId: null,
    occupiedUnitId: null,
    occupiedSeatIndex: null,
    surrenderTimer: 0,
    meleeCooldown: 0,
    alive: true,
    inVehicle: true,
    ammo: magSize,
    reloadTimer: 0,
    recoilKick: 0,
    strafeDir: rng() < 0.5 ? 1 : -1,
    moveTimer: 1.5,
    walkPhase: 0,
    ragdoll: createRagdollState(),
    lastHitDir: new THREE.Vector3(0, 0, 1),
    fireCooldown: 1.1,
    muzzleTimer: 0,
    roamTarget: null,
    roamTimer: 0,
  };
  assailants.push(assailant);

  const initVel = initiallySpotted
    ? new THREE.Vector3(
        Math.sin(civilian.yaw) * Math.max(8, Math.abs(civilian.speed)),
        0,
        Math.cos(civilian.yaw) * Math.max(8, Math.abs(civilian.speed)),
      )
    : new THREE.Vector3();

  const crime: ActiveCrime = {
    id,
    caseNumber: 100 + crimeCounter,
    type: CrimeType.VehiclePursuit,
    district,
    incidentStatus: 'pursuit',
    baseUrgency: 74,
    urgency: 74,
    urgencyLevel: computeUrgencyLevel(74),
    pos: civilian.pos.clone(),
    roadPullOverPos: civilian.pos.clone(),
    roadPullOverYaw: civilian.yaw,
    nearestNodeId: nearestNode.id,
    segmentNodeA: civilian.currentNodeId,
    segmentNodeB: civilian.nextNodeId,
    assailantRefs: [assailantId],
    primaryAssailantId: assailantId,
    assignedOfficerRefs: [],
    inVehiclePursuit: true,
    vehicleRig: civilian.rig,
    vehicleThreatRing,
    vehiclePos: civilian.pos.clone(),
    vehicleYaw: civilian.yaw,
    vehicleSpeed: Math.max(8, Math.abs(civilian.speed)),
    vehicleDyn: civilian.dyn,
    vehicleMaxSpeed: 18.8 + rng() * 2.2,
    vehicleHp: 90,
    vehicleNodeId: civilian.currentNodeId,
    vehicleNextNodeId: civilian.nextNodeId,
    vehicleTurnApex: null,
    vehicleLaneIndex: civilian.laneIndex ?? (crimeCounter % 2),
    vehicleLaneLateralPos: civilian.laneLateralPos,
    vehicleLaneChangeCooldown: 0,
    vehiclePinnedTimer: 0,
    vehicleStuckTimer: 0,
    vehicleImpatience: 0,
    vehicleReverseTimer: 0,
    vehicleReverseSteerDir: 1,
    vehicleImmobilized: false,
    vehicleImmobilizeTilt: 0,
    vehicleTireBlowoutTimer: 0,
    vehicleSmokeTimer: 0,
    vehicleSmokeAccum: 0,
    assignedUnitId: null,
    assignedUnitIds: [],
    backupDispatched: false,
    heavyDeployed: false,
    nailMatAttempts: 0,
    cleanupTimer: 4.5,
    elapsedSec: 0,
    engagedSec: 0,
    reportedPos: civilian.pos.clone(),
    lastKnownPos: civilian.pos.clone(),
    lastKnownVel: initVel,
    predictedPos: civilian.pos.clone(),
    lastSeenSimTime: initiallySpotted ? 0 : -1,
    everSpotted: initiallySpotted,
    hasLineOfSight: initiallySpotted,
    sightLostSec: 0,
    convertedFromCivId: civilian.id,
  };

  crimes.push(crime);
  simEventLog.warn(
    'dispatch',
    `Case #${crime.caseNumber}: Civilian suspect flagged (${reason})`,
    `${crime.district} • ${civilian.id}`,
  );
  dispatchNearestUnit(
    crime,
    units,
    officersById,
    roadGraph,
    config,
    drivingMode,
    audio,
    false,
    false,
    undefined,
    staticBvh,
    map,
  );
  return crime;
}

export function bailOutGetawaySuspect(
  crime: ActiveCrime,
  units: PoliceUnit[],
  officersById: Map<string, OfficerActor>,
  assailantsById: Map<string, AssailantActor>,
  roadGraph: TownRoadGraph,
  staticBvh: StaticObstacleBVH,
  config: EngineConfigAsset,
  cowardiceLevel: number,
  rng: () => number,
  map?: CustomMapAsset,
): void {
  if (!crime.inVehiclePursuit) return;
  const surface = map ?? config.world;
  crime.inVehiclePursuit = false;
  crime.vehicleSpeed = 0;
  crime.vehicleDyn.vx = 0;
  crime.vehicleDyn.vz = 0;
  crime.vehicleSmokeTimer = 18;
  if (crime.vehicleThreatRing) {
    crime.vehicleThreatRing.visible = false;
  }

  const sideX = Math.cos(crime.vehicleYaw) * 1.8;
  const sideZ = -Math.sin(crime.vehicleYaw) * 1.8;
  const bailPos = new THREE.Vector3(crime.vehiclePos.x + sideX, 0, crime.vehiclePos.z + sideZ);
  staticBvh.resolveCircle(bailPos, 0.52);
  bailPos.y = getSurfaceHeight(bailPos.x, bailPos.z, surface);

  crime.assailantRefs.forEach((aid, idx) => {
    const a = assailantsById.get(aid);
    if (!a) return;
    a.inVehicle = false;
    a.pos.copy(bailPos);
    if (idx > 0) {
      a.pos.x += (idx % 2 === 1 ? 1 : -1) * 1.1;
      staticBvh.resolveCircle(a.pos, 0.52);
      a.pos.y = getSurfaceHeight(a.pos.x, a.pos.z, surface);
    }
    a.rig.root.position.copy(a.pos);
    a.rig.root.visible = true;
  });

  crime.pos.copy(bailPos);
  crime.roadPullOverPos.copy(crime.vehiclePos);
  crime.nearestNodeId = roadGraph.findNearestNode(crime.vehiclePos.x, crime.vehiclePos.z).id;
  crime.segmentNodeA = crime.vehicleNodeId;
  crime.segmentNodeB = crime.vehicleNextNodeId;
  crime.incidentStatus = 'on_scene';
  simEventLog.warn('combat', `Case #${crime.caseNumber} suspect bailed out on foot`, crime.district);

  for (const u of units) {
    if (u.targetCrimeId === crime.id && u.status === UnitStatus.Pursuing) {
      if (u.pos.distanceToSquared(crime.vehiclePos) < 22 * 22) {
        dismountUnit(u, officersById, cowardiceLevel, staticBvh, config, rng, false, map);
      } else {
        u.status = UnitStatus.Responding;
        u.repathTimer = 0;
      }
    }
  }
}

export function updateGetawayVehicle(
  crime: ActiveCrime,
  units: PoliceUnit[],
  officersById: Map<string, OfficerActor>,
  assailantsById: Map<string, AssailantActor>,
  pedestrians: PedestrianActor[],
  allVehicles: AvoidanceVehicleProxy[],
  nailMats: NailMatActor[],
  roadGraph: TownRoadGraph,
  staticBvh: StaticObstacleBVH,
  config: EngineConfigAsset,
  vfx: SimVfxManager,
  weather: WeatherCondition,
  cowardiceLevel: number,
  simTime: number,
  rng: () => number,
  dt: number,
  map?: CustomMapAsset,
): void {
  const surface = map ?? config.world;
  const laneOffset = roadGraph.laneOffset;
  const primary = resolveCrimePrimaryAssailant(crime, assailantsById);

  if (crime.vehicleTireBlowoutTimer > 0 && !crime.vehicleImmobilized) {
    crime.vehicleTireBlowoutTimer = Math.max(0, crime.vehicleTireBlowoutTimer - dt);
    if (crime.vehicleSpeed > 3.5 && rng() < 0.65) {
      vfx.spawnImpactSparks(
        crime.vehiclePos.x + (rng() - 0.5) * 1.4,
        0.2,
        crime.vehiclePos.z + (rng() - 0.5) * 1.4,
        2,
        0.85,
        0,
        0,
      );
    }
    if (crime.vehicleTireBlowoutTimer <= 0) {
      crime.vehicleImmobilized = true;
      crime.vehicleImmobilizeTilt = (rng() < 0.5 ? 1 : -1) * 0.16;
      crime.vehicleSmokeTimer = Math.max(crime.vehicleSmokeTimer, 18);
    }
  }

  if (crime.vehicleImmobilized) {
    const yawState = { yaw: crime.vehicleYaw, speed: crime.vehicleSpeed };
    stepVehicleDynamics(
      crime.vehiclePos,
      yawState,
      crime.vehicleDyn,
      crime.vehicleRig!.bodyGroup,
      {
        targetSpeed: 0,
        desiredYaw: crime.vehicleYaw,
        maxAccel: 0,
        maxBrake: 12,
        maxSteerRate: 0.4,
        lateralGrip: 8.0,
        mass: 1.15,
      },
      dt,
    );
    crime.vehicleYaw = yawState.yaw;
    crime.vehicleSpeed = yawState.speed;
    crime.vehicleRig!.bodyGroup.rotation.z = THREE.MathUtils.damp(
      crime.vehicleRig!.bodyGroup.rotation.z,
      crime.vehicleImmobilizeTilt,
      6,
      dt,
    );
    crime.vehiclePos.y = THREE.MathUtils.damp(
      crime.vehiclePos.y,
      getSurfaceHeight(crime.vehiclePos.x, crime.vehiclePos.z, surface, crime.vehiclePos.y),
      14,
      dt,
    );
    crime.vehicleRig!.root.position.copy(crime.vehiclePos);
    crime.vehicleRig!.root.rotation.y = crime.vehicleYaw;
    bailOutGetawaySuspect(
      crime,
      units,
      officersById,
      assailantsById,
      roadGraph,
      staticBvh,
      config,
      cowardiceLevel,
      rng,
      map,
    );
    return;
  }

  const currNode = roadGraph.getNodeById(crime.vehicleNodeId) ?? roadGraph.nodes[0];
  const nextNode = roadGraph.getNodeById(crime.vehicleNextNodeId) ?? currNode;
  if (!currNode || !nextNode) return;

  crime.vehicleLaneChangeCooldown = Math.max(0, (crime.vehicleLaneChangeCooldown ?? 0) - dt);
  const curLaneIdx = crime.vehicleLaneIndex ?? 0;
  let edgeInfo = roadGraph.getEdgeLaneInfo(currNode.id, nextNode.id, curLaneIdx);

  const exitSample = roadGraph.sampleDirectedEdge(currNode, nextNode, 0.94);
  const ux = exitSample.tx;
  const uz = exitSample.tz;
  const vehFwdX = Math.sin(crime.vehicleYaw);
  const vehFwdZ = Math.cos(crime.vehicleYaw);
  const vehRightX = Math.cos(crime.vehicleYaw);
  const vehRightZ = -Math.sin(crime.vehicleYaw);

  // Aggressive multi-lane weaving around slower vehicles ahead
  if (!crime.vehicleTurnApex && edgeInfo.dirLanes >= 2 && (crime.vehicleLaneChangeCooldown ?? 0) <= 0) {
    const progNow = roadGraph.findDirectedEdgeProgress(
      crime.vehiclePos.x,
      crime.vehiclePos.z,
      currNode,
      nextNode,
    );
    const roadRightX = -progNow.tz;
    const roadRightZ = progNow.tx;
    let blockedAhead = false;
    for (const other of allVehicles) {
      if (other.id === `getaway-${crime.id}`) continue;
      const odx = other.x - crime.vehiclePos.x;
      const odz = other.z - crime.vehiclePos.z;
      const fwdD = odx * vehFwdX + odz * vehFwdZ;
      if (fwdD < 2.5 || fwdD > 18.0) continue;
      const latD = Math.abs(odx * vehRightX + odz * vehRightZ);
      if (latD < edgeInfo.laneWidth * 0.65 && other.speed < Math.abs(crime.vehicleSpeed) + 1.0) {
        blockedAhead = true;
        break;
      }
    }
    if (blockedAhead) {
      const candLane = (edgeInfo.clampedLane + 1) % edgeInfo.dirLanes;
      const candInfo = roadGraph.getEdgeLaneInfo(currNode.id, nextNode.id, candLane);
      let candClear = true;
      for (const other of allVehicles) {
        if (other.id === `getaway-${crime.id}`) continue;
        const odx = other.x - crime.vehiclePos.x;
        const odz = other.z - crime.vehiclePos.z;
        const fwdD = odx * progNow.tx + odz * progNow.tz;
        if (fwdD < -7.5 || fwdD > 14.0) continue;
        const otherLat = (other.x - progNow.projX) * roadRightX + (other.z - progNow.projZ) * roadRightZ;
        if (Math.abs(otherLat - candInfo.laneOffset) < candInfo.laneWidth * 0.68) {
          candClear = false;
          break;
        }
      }
      if (candClear) {
        crime.vehicleLaneIndex = candLane;
        crime.vehicleLaneChangeCooldown = 1.8;
        edgeInfo = candInfo;
      }
    }
  }

  if (crime.vehicleLaneLateralPos === undefined) {
    crime.vehicleLaneLateralPos = edgeInfo.laneOffset;
  }
  crime.vehicleLaneLateralPos = THREE.MathUtils.damp(
    crime.vehicleLaneLateralPos,
    edgeInfo.laneOffset,
    5.4,
    dt,
  );

  const laneOff = crime.vehicleLaneLateralPos;
  const rx = -uz * laneOff;
  const rz = ux * laneOff;

  const endTargetX = nextNode.x - ux * 7.5 + rx;
  const endTargetZ = nextNode.z - uz * 7.5 + rz;
  let targetX = endTargetX;
  let targetZ = endTargetZ;

  const lookDist = THREE.MathUtils.clamp(8.0 + Math.abs(crime.vehicleSpeed) * 0.36, 8.0, 17.5);
  const guidance = !crime.vehicleTurnApex
    ? roadGraph.computeLaneFollowGuidance(
        crime.vehiclePos.x,
        crime.vehiclePos.z,
        currNode,
        nextNode,
        crime.vehicleLaneIndex ?? 0,
        lookDist,
        laneOff - edgeInfo.laneOffset,
        true,
      )
    : null;

  if (crime.vehicleTurnApex) {
    targetX = crime.vehicleTurnApex.x;
    targetZ = crime.vehicleTurnApex.z;
  } else if (guidance && (guidance.progressT < 0.88 || nextNode.nodeType === 'join')) {
    targetX = guidance.aimX;
    targetZ = guidance.aimZ;
  }

  const dx = targetX - crime.vehiclePos.x;
  const dz = targetZ - crime.vehiclePos.z;
  const dist = Math.hypot(dx, dz);
  const endDist = crime.vehicleTurnApex
    ? dist
    : Math.hypot(endTargetX - crime.vehiclePos.x, endTargetZ - crime.vehiclePos.z);
  const passedTarget =
    !crime.vehicleTurnApex &&
    (endTargetX - crime.vehiclePos.x) * vehFwdX +
      (endTargetZ - crime.vehiclePos.z) * vehFwdZ <
      -1.0 &&
    endDist < 16;

  let activeDx = dx;
  let activeDz = dz;
  let activeDist = dist;
  let activeEndDist = endDist;
  let activeNextNode = nextNode;
  let activeGuidance = guidance;

  if (endDist < 5.5 || passedTarget) {
    if (crime.vehicleTurnApex) {
      crime.vehicleTurnApex = null;
      activeDx = endTargetX - crime.vehiclePos.x;
      activeDz = endTargetZ - crime.vehiclePos.z;
      activeDist = Math.hypot(activeDx, activeDz);
      activeEndDist = activeDist;
    } else {
      const candidates = nextNode.neighbors.filter((n) => n !== crime.vehicleNodeId);
      const pool = candidates.length > 0 ? candidates : nextNode.neighbors;
      let pick = pool[0] ?? nextNode.id;
      let bestScore = -Infinity;
      const edgeBound = Math.max(80, roadGraph.townHalfSize - 2);

      for (const candId of pool) {
        const cand = roadGraph.getNodeById(candId);
        if (!cand) continue;
        let minWeightedCopDist = Infinity;
        for (const u of units) {
          const d = Math.hypot(cand.x - u.pos.x, cand.z - u.pos.z);
          const weight =
            u.status === UnitStatus.Pursuing || u.status === UnitStatus.Responding ? 0.65 : 1.0;
          const wd = d * weight;
          if (wd < minWeightedCopDist) minWeightedCopDist = wd;
        }
        const cDx = cand.x - nextNode.x;
        const cDz = cand.z - nextNode.z;
        const cLen = Math.hypot(cDx, cDz) || 1;
        const momentumBonus = ((cDx / cLen) * vehFwdX + (cDz / cLen) * vehFwdZ) * 34;
        const edgePenalty = Math.abs(cand.x) >= edgeBound || Math.abs(cand.z) >= edgeBound ? -18 : 0;
        const score = minWeightedCopDist + momentumBonus + edgePenalty + rng() * 18;
        if (score > bestScore) {
          bestScore = score;
          pick = candId;
        }
      }

      const afterNode = roadGraph.getNodeById(pick) ?? nextNode;
      const nextEntry = roadGraph.sampleDirectedEdge(nextNode, afterNode, 0.06);
      const nextEdgeLane = roadGraph.getEdgeLaneOffset(
        nextNode.id,
        afterNode.id,
        false,
        crime.vehicleLaneIndex ?? 0,
      );
      const nrx = -nextEntry.tz * nextEdgeLane;
      const nrz = nextEntry.tx * nextEdgeLane;
      const turnDot = ux * nextEntry.tx + uz * nextEntry.tz;

      if (nextNode.nodeType !== 'join' && turnDot < 0.92) {
        crime.vehicleTurnApex = new THREE.Vector3(
          nextNode.x + (rx + nrx) * 0.52,
          nextNode.y,
          nextNode.z + (rz + nrz) * 0.52,
        );
      }
      crime.vehicleNodeId = crime.vehicleNextNodeId;
      crime.vehicleNextNodeId = pick;

      activeNextNode = afterNode;
      if (crime.vehicleTurnApex) {
        activeDx = crime.vehicleTurnApex.x - crime.vehiclePos.x;
        activeDz = crime.vehicleTurnApex.z - crime.vehiclePos.z;
        activeDist = Math.hypot(activeDx, activeDz);
        activeEndDist = activeDist;
        activeGuidance = null;
      } else {
        const nextEndX = afterNode.x - nextEntry.tx * 7.5 + nrx;
        const nextEndZ = afterNode.z - nextEntry.tz * 7.5 + nrz;
        activeGuidance = roadGraph.computeLaneFollowGuidance(
          crime.vehiclePos.x,
          crime.vehiclePos.z,
          nextNode,
          afterNode,
          crime.vehicleLaneIndex ?? 0,
          lookDist,
          0,
          true,
        );
        const aimX =
          activeGuidance && (activeGuidance.progressT < 0.88 || afterNode.nodeType === 'join')
            ? activeGuidance.aimX
            : nextEndX;
        const aimZ =
          activeGuidance && (activeGuidance.progressT < 0.88 || afterNode.nodeType === 'join')
            ? activeGuidance.aimZ
            : nextEndZ;
        activeDx = aimX - crime.vehiclePos.x;
        activeDz = aimZ - crime.vehiclePos.z;
        activeDist = Math.hypot(activeDx, activeDz);
        activeEndDist = Math.hypot(nextEndX - crime.vehiclePos.x, nextEndZ - crime.vehiclePos.z);
      }
    }
  }

  const baseDesiredYaw = activeDist > 0.05 ? Math.atan2(activeDx, activeDz) : crime.vehicleYaw;
  const yawDiff = normalizeAngle(baseDesiredYaw - crime.vehicleYaw);
  const absYawDiff = Math.abs(yawDiff);
  const approachSlow =
    !crime.vehicleTurnApex && activeEndDist < 24 && activeNextNode.nodeType !== 'join'
      ? THREE.MathUtils.clamp(0.54 + (activeEndDist / 24) * 0.46, 0.56, 1.0)
      : 1.0;
  const cornerPenalty = Math.min(
    approachSlow,
    absYawDiff > 0.85 ? 0.46 : absYawDiff > 0.38 ? 0.7 : 1.0,
  );
  const blowoutActive = crime.vehicleTireBlowoutTimer > 0;
  const grip = blowoutActive ? 1.55 : weather === WeatherCondition.Rain ? 4.4 : 6.4;
  const speedFactor = blowoutActive ? 0.38 : cornerPenalty;

  const corridorForAvoid =
    activeGuidance && activeGuidance.progressT > 0.08 && activeGuidance.progressT < 0.88
      ? activeGuidance.corridor
      : null;

  const avoid = computeAvoidanceSteerAndSpeed({
    selfId: `getaway-${crime.id}`,
    pos: crime.vehiclePos,
    yaw: crime.vehicleYaw,
    speed: Math.abs(crime.vehicleSpeed),
    selfHalfW: 0.92,
    selfHalfL: 2.24,
    baseDesiredYaw,
    baseSpeed: crime.vehicleMaxSpeed * speedFactor,
    prevSteerBias: crime.vehicleAvoidanceSteer ?? 0,
    canOvertake: true,
    allVehicles,
    pedestrians,
    staticBvh,
    dt,
    recklessness: 0.82,
    impatience: crime.vehicleImpatience,
    postReverseTimer: crime.vehiclePostReverseTimer,
    postReverseDir: crime.vehiclePostReverseDir,
    laneCorridor: corridorForAvoid,
  });
  crime.vehicleAvoidanceSteer = avoid.nextSteerBias;

  const revState: ImpatienceReverseState = {
    impatience: crime.vehicleImpatience,
    stuckTimer: crime.vehicleStuckTimer,
    reverseTimer: crime.vehicleReverseTimer,
    reverseSteerDir: crime.vehicleReverseSteerDir,
    stallCount: crime.vehicleStallCount,
    reverseElapsed: crime.vehicleReverseElapsed,
    reverseAnchorX: crime.vehicleReverseAnchorX,
    reverseAnchorZ: crime.vehicleReverseAnchorZ,
    reverseProgressTimer: crime.vehicleReverseProgressTimer,
    postReverseTimer: crime.vehiclePostReverseTimer,
    postReverseDir: crime.vehiclePostReverseDir,
  };
  const revStep = updateImpatienceAndReverse(revState, {
    pos: crime.vehiclePos,
    baseGoalSpeed: crime.vehicleMaxSpeed * speedFactor,
    actualSpeed: crime.vehicleSpeed,
    avoid,
    patienceRate: 0.55,
    reverseThresholdSec: 1.25,
    reverseDurationSec: 1.25,
    dt,
  });
  crime.vehicleImpatience = revState.impatience;
  crime.vehicleStuckTimer = revState.stuckTimer;
  crime.vehicleReverseTimer = revState.reverseTimer;
  crime.vehicleReverseSteerDir = revState.reverseSteerDir;
  crime.vehicleStallCount = revState.stallCount ?? 0;
  crime.vehicleReverseElapsed = revState.reverseElapsed;
  crime.vehicleReverseAnchorX = revState.reverseAnchorX;
  crime.vehicleReverseAnchorZ = revState.reverseAnchorZ;
  crime.vehicleReverseProgressTimer = revState.reverseProgressTimer;
  crime.vehiclePostReverseTimer = revState.postReverseTimer;
  crime.vehiclePostReverseDir = revState.postReverseDir;

  if (revStep.justFinishedReverse && activeDist < 18) {
    crime.vehicleTurnApex = null;
    const pool = activeNextNode.neighbors.filter((n) => n !== crime.vehicleNodeId);
    if (pool.length > 0) {
      crime.vehicleNodeId = crime.vehicleNextNodeId;
      crime.vehicleNextNodeId = pool[Math.floor(rng() * pool.length)];
    }
  }

  let targetYaw = avoid.desiredYaw;
  if (
    !revStep.isReversing &&
    !blowoutActive &&
    isPointNearArmedNailMat(crime.vehiclePos.x, crime.vehiclePos.z, vehFwdX, vehFwdZ, nailMats)
  ) {
    targetYaw += (crime.id.charCodeAt(crime.id.length - 1) % 2 === 0 ? 1 : -1) * 0.12;
  }

  const yawState = { yaw: crime.vehicleYaw, speed: crime.vehicleSpeed };
  const signedSpeed = stepVehicleDynamics(
    crime.vehiclePos,
    yawState,
    crime.vehicleDyn,
    crime.vehicleRig!.bodyGroup,
    {
      targetSpeed: revStep.isReversing ? -4.8 : avoid.speedCap,
      desiredYaw: targetYaw,
      maxAccel: blowoutActive ? 1.5 : 11.0,
      maxBrake: 12.0,
      maxSteerRate: blowoutActive ? 1.35 : 2.75,
      lateralGrip: grip,
      mass: 1.2,
      wheelbase: 2.76,
      reverseTurnDir: revStep.isReversing ? crime.vehicleReverseSteerDir : 0,
    },
    dt,
  );
  crime.vehicleYaw = yawState.yaw;
  crime.vehicleSpeed = signedSpeed;

  let policeAdjacent = false;
  for (const u of units) {
    if (u.status === UnitStatus.Pursuing && u.pos.distanceToSquared(crime.vehiclePos) < 5.5 * 5.5) {
      policeAdjacent = true;
      break;
    }
  }
  if (policeAdjacent && Math.abs(crime.vehicleSpeed) < 3.5) {
    crime.vehiclePinnedTimer += dt;
  } else {
    crime.vehiclePinnedTimer = Math.max(0, crime.vehiclePinnedTimer - dt);
  }

  if (
    !policeAdjacent &&
    (crime.vehicleStallCount ?? 0) >= 4 &&
    crime.vehicleStuckTimer > 1.2 &&
    crime.vehicleReverseTimer <= 0
  ) {
    const entry = roadGraph.findNearestRoadEntryPoint(
      crime.vehiclePos.x,
      crime.vehiclePos.z,
      staticBvh,
      crime.vehiclePos.y,
    );
    const cand = entry.point.clone();
    staticBvh.resolveCircle(cand, 2.45);
    const blockedVeh = allVehicles.some(
      (v) => v.id !== `getaway-${crime.id}` && (v.x - cand.x) ** 2 + (v.z - cand.z) ** 2 < 4.2 * 4.2,
    );
    if (!blockedVeh) {
      crime.vehiclePos.copy(cand);
      crime.vehicleYaw = Math.atan2(activeNextNode.x - cand.x, activeNextNode.z - cand.z);
      crime.vehicleSpeed = 0;
      crime.vehicleDyn.vx = 0;
      crime.vehicleDyn.vz = 0;
      crime.vehicleDyn.omega = 0;
      crime.vehicleTurnApex = null;
      crime.vehicleStallCount = 0;
      crime.vehicleStuckTimer = 0;
    }
  }

  crime.vehiclePos.y = THREE.MathUtils.damp(
    crime.vehiclePos.y,
    getSurfaceHeight(crime.vehiclePos.x, crime.vehiclePos.z, surface, crime.vehiclePos.y),
    14,
    dt,
  );
  crime.pos.copy(crime.vehiclePos);
  if (primary) {
    primary.pos.copy(crime.vehiclePos);
  }

  if (crime.vehicleRig) {
    crime.vehicleRig.root.position.copy(crime.vehiclePos);
    crime.vehicleRig.root.rotation.y = crime.vehicleYaw;
    applyVehicleWheelVisuals(
      crime.vehicleRig.wheels,
      crime.vehicleRig.frontWheels,
      crime.vehicleSpeed,
      crime.vehicleDyn.steerAngle,
      0.33,
      dt,
    );
  }

  if (crime.vehicleThreatRing) {
    const pulse = 1 + Math.sin(simTime * 6) * 0.1;
    crime.vehicleThreatRing.scale.set(pulse, pulse, 1);
  }

  if (crime.vehicleHp <= 0 || crime.vehiclePinnedTimer >= 2.2) {
    bailOutGetawaySuspect(
      crime,
      units,
      officersById,
      assailantsById,
      roadGraph,
      staticBvh,
      config,
      cowardiceLevel,
      rng,
      map,
    );
  }
}

function updateCrimeSightAndPrediction(
  c: ActiveCrime,
  units: PoliceUnit[],
  officers: OfficerActor[],
  officersById: Map<string, OfficerActor>,
  primary: AssailantActor | undefined,
  livingAssailants: AssailantActor[],
  staticBvh: StaticObstacleBVH,
  surface: CustomMapAsset | WorldConfig,
  simTime: number,
  mapHalfSize: number,
  dt: number,
): void {
  const targetsToCheck =
    c.inVehiclePursuit || livingAssailants.length <= 1
      ? [c.inVehiclePursuit ? c.vehiclePos : (primary?.pos ?? c.pos)]
      : livingAssailants.map((a) => a.pos);
  const sightRadiusSq = 76 * 76;
  let spotted = false;
  let spottedPos = targetsToCheck[0];

  for (const candPos of targetsToCheck) {
    for (const off of officers) {
      if (off.hp <= 0 || off.locationState === 'in_precinct') continue;
      const dx = candPos.x - off.pos.x;
      const dz = candPos.z - off.pos.z;
      if (dx * dx + dz * dz > sightRadiusSq) continue;
      if (staticBvh.raycastSegment(off.pos.x, off.pos.z, candPos.x, candPos.z).clear) {
        spotted = true;
        spottedPos = candPos;
        break;
      }
    }
    if (spotted) break;

    for (const u of units) {
      if (u.status === UnitStatus.AtStation || u.immobilized) continue;
      const hasLivingCrew = u.officerRefs.some((oid) => (officersById.get(oid)?.hp ?? 0) > 0);
      if (!hasLivingCrew) continue;
      const dx = candPos.x - u.pos.x;
      const dz = candPos.z - u.pos.z;
      if (dx * dx + dz * dz > sightRadiusSq) continue;
      if (staticBvh.raycastSegment(u.pos.x, u.pos.z, candPos.x, candPos.z).clear) {
        spotted = true;
        spottedPos = candPos;
        break;
      }
    }
    if (spotted) break;
  }

  if (spotted) {
    c.hasLineOfSight = true;
    c.everSpotted = true;
    c.sightLostSec = 0;
    c.lastSeenSimTime = simTime;
    if (c.inVehiclePursuit) {
      c.lastKnownVel.set(c.vehicleDyn.vx, 0, c.vehicleDyn.vz);
    } else if (primary && dt > 1e-4) {
      const vx = (spottedPos.x - c.lastKnownPos.x) / dt;
      const vz = (spottedPos.z - c.lastKnownPos.z) / dt;
      const spd = Math.hypot(vx, vz);
      if (spd > 8.5) {
        c.lastKnownVel.set((vx / spd) * 4.2, 0, (vz / spd) * 4.2);
      } else {
        c.lastKnownVel.set(vx, 0, vz);
      }
    }
    c.lastKnownPos.copy(spottedPos);
    c.predictedPos.copy(spottedPos);
  } else {
    c.hasLineOfSight = false;
    c.sightLostSec += dt;
    if (c.everSpotted) {
      // Extrapolate last known position along last seen velocity vector with smooth decay
      const tPred = Math.min(c.sightLostSec, 7.5) * 0.72;
      const maxCoord = Math.max(40, mapHalfSize - 10);
      c.predictedPos.set(
        THREE.MathUtils.clamp(c.lastKnownPos.x + c.lastKnownVel.x * tPred, -maxCoord, maxCoord),
        0,
        THREE.MathUtils.clamp(c.lastKnownPos.z + c.lastKnownVel.z * tPred, -maxCoord, maxCoord),
      );
      staticBvh.resolveCircle(c.predictedPos, 1.4);
      c.predictedPos.y = getSurfaceHeight(c.predictedPos.x, c.predictedPos.z, surface);
    } else {
      c.predictedPos.copy(c.reportedPos);
    }
  }
}

export interface UpdateCrimesParams {
  crimes: ActiveCrime[];
  units: PoliceUnit[];
  officers: OfficerActor[];
  officersById: Map<string, OfficerActor>;
  assailants: AssailantActor[];
  assailantsById: Map<string, AssailantActor>;
  pedestrians: PedestrianActor[];
  allVehicles: AvoidanceVehicleProxy[];
  nailMats: NailMatActor[];
  persistentWrecks?: PersistentWreck[];
  persistentCorpses?: PersistentCorpse[];
  hierarchy: SceneWorldHierarchy;
  roadGraph: TownRoadGraph;
  staticBvh: StaticObstacleBVH;
  footNav?: FootNavGrid | null;
  config: EngineConfigAsset;
  combat: CombatSystem;
  vfx: SimVfxManager;
  audio: JsonAudioSynth | null;
  weather: WeatherCondition;
  cowardiceLevel: number;
  simTime: number;
  rng: () => number;
  map?: CustomMapAsset;
  onCrimeCleared: () => void;
}

export function updateCrimes(params: UpdateCrimesParams, dt: number): void {
  const {
    crimes,
    units,
    officers,
    officersById,
    assailants,
    assailantsById,
    pedestrians,
    allVehicles,
    nailMats,
    persistentWrecks,
    persistentCorpses,
    hierarchy,
    roadGraph,
    staticBvh,
    footNav,
    config,
    combat,
    vfx,
    audio,
    weather,
    cowardiceLevel,
    simTime,
    rng,
    map,
    onCrimeCleared,
  } = params;
  const surface = map ?? config.world;
  const mapHalfSize = map?.bounds.halfSize ?? config.world.townHalfSize ?? 150;

  for (let i = crimes.length - 1; i >= 0; i--) {
    const c = crimes[i];
    c.elapsedSec += dt;

    const assignedUnits = units.filter(
      (u) => u.targetCrimeId === c.id && u.status !== UnitStatus.Retreating,
    );
    c.assignedUnitIds = assignedUnits.map((u) => u.id);
    c.assignedOfficerRefs = assignedUnits.flatMap((u) => u.officerRefs);

    const crimeAssailants: AssailantActor[] = [];
    for (const aid of c.assailantRefs) {
      const a = assailantsById.get(aid);
      if (a) crimeAssailants.push(a);
    }
    const prevPrimaryId = c.primaryAssailantId;
    const primary = resolveCrimePrimaryAssailant(c, assailantsById);
    const livingAssailants = crimeAssailants.filter(
      (a) => a.alive && (a.custodyState === 'free' || a.custodyState === 'surrendering'),
    );
    const unbookedLiving = crimeAssailants.filter(
      (a) => a.alive && a.custodyState !== 'booked',
    );
    const anyAlive = livingAssailants.length > 0;
    const anyActiveOrInCustody = unbookedLiving.length > 0;

    for (const a of crimeAssailants) {
      syncHumanoidArsenalVisuals(a.rig, a.arsenal, a.custodyState);
    }

    if (primary && primary.alive && primary.id !== prevPrimaryId) {
      c.primaryAssailantId = primary.id;
      c.lastKnownVel.set(0, 0, 0);
      c.hasLineOfSight = false;
      c.everSpotted = false;
      c.sightLostSec = 0;
    }

    if (primary && !c.inVehiclePursuit && primary.custodyState !== 'in_cruiser' && primary.custodyState !== 'booked') {
      c.pos.copy(primary.pos);
      if (
        c.roadPullOverPos.distanceToSquared(primary.pos) > 8.5 * 8.5 ||
        (prevPrimaryId !== null && primary.id !== prevPrimaryId)
      ) {
        const entry = roadGraph.findNearestRoadEntryPoint(
          primary.pos.x,
          primary.pos.z,
          staticBvh,
          primary.pos.y,
        );
        c.roadPullOverPos.copy(entry.point);
        c.nearestNodeId = entry.nearestNode.id;
        c.segmentNodeA = entry.segmentNodeA;
        c.segmentNodeB = entry.segmentNodeB;
        if (!c.everSpotted) {
          c.reportedPos.copy(entry.point);
          c.predictedPos.copy(entry.point);
        }
      }
    }

    if (anyAlive) {
      updateCrimeSightAndPrediction(
        c,
        units,
        officers,
        officersById,
        primary,
        livingAssailants,
        staticBvh,
        surface,
        simTime,
        mapHalfSize,
        dt,
      );
    }

    if (!anyActiveOrInCustody) {
      c.incidentStatus = 'resolved';
    } else if (!anyAlive) {
      // Suspect is cuffed or in cruiser — incident remains active until booked at station
      c.incidentStatus = 'on_scene';
    } else if (c.inVehiclePursuit) {
      c.incidentStatus = 'pursuit';
    } else if (
      assignedUnits.some(
        (u) => u.status === UnitStatus.Dismounting || u.status === UnitStatus.Engaging,
      )
    ) {
      c.incidentStatus = 'on_scene';
    } else if (assignedUnits.length > 0) {
      c.incidentStatus = 'dispatched';
    } else {
      c.incidentStatus = 'reported';
    }

    if (anyAlive) {
      const activelyEngaged = assignedUnits.some(
        (u) =>
          u.status === UnitStatus.Dismounting ||
          u.status === UnitStatus.Engaging ||
          (u.status === UnitStatus.Pursuing &&
            u.pos.distanceToSquared(c.vehiclePos) < 28 * 28),
      );
      if (activelyEngaged) {
        c.engagedSec += dt;
      }

      let kiaOfficers = 0;
      let injuredOfficers = 0;
      let fleeingOfficers = 0;
      for (const u of assignedUnits) {
        for (const o of resolveUnitOfficers(u, officersById)) {
          if (o.hp <= 0) kiaOfficers++;
          else if (o.hp < 65) injuredOfficers++;
          if (o.hp > 0 && o.cowardiceState === 'fleeing') fleeingOfficers++;
        }
      }

      const casualtyBoost = kiaOfficers * 24 + fleeingOfficers * 8 + injuredOfficers * 7;
      const delayBoost =
        c.incidentStatus === 'reported' || c.incidentStatus === 'dispatched'
          ? Math.min(16, c.elapsedSec * 0.45)
          : Math.min(12, c.elapsedSec * 0.25);
      c.urgency = THREE.MathUtils.clamp(
        Math.round(c.baseUrgency + casualtyBoost + delayBoost),
        10,
        100,
      );
      c.urgencyLevel = computeUrgencyLevel(c.urgency);
    }

    if (c.vehicleRig && c.vehicleSmokeTimer > 0) {
      c.vehicleSmokeTimer -= dt;
      c.vehicleSmokeAccum += dt;
      if (c.vehicleSmokeAccum >= 0.12) {
        c.vehicleSmokeAccum = 0;
        const hoodX = c.vehiclePos.x + Math.sin(c.vehicleYaw) * 1.65;
        const hoodZ = c.vehiclePos.z + Math.cos(c.vehicleYaw) * 1.65;
        vfx.spawnSmokePuff(hoodX, 1.0, hoodZ, 0.95, 0.48, 0.78, 2.5);
      }
    }

    if (anyAlive && c.inVehiclePursuit && c.vehicleRig) {
      updateGetawayVehicle(
        c,
        units,
        officersById,
        assailantsById,
        pedestrians,
        allVehicles,
        nailMats,
        roadGraph,
        staticBvh,
        config,
        vfx,
        weather,
        cowardiceLevel,
        simTime,
        rng,
        dt,
        map,
      );
      continue;
    }

    if (anyActiveOrInCustody) {
      for (const a of crimeAssailants) {
        combat.updateAssailantCombat(
          a,
          officers,
          cowardiceLevel,
          staticBvh,
          audio,
          simTime,
          dt,
          footNav,
          allVehicles,
        );
      }
    } else {
      for (const a of crimeAssailants) {
        if (a.custodyState !== 'booked') {
          stepRagdollPhysics(a.ragdoll, a.pos, a.rig, staticBvh, surface, dt);
        }
      }
      c.cleanupTimer -= dt;
      if (c.cleanupTimer <= 0) {
        // Persist dead suspect bodies and wrecked suspect vehicles; remove booked prisoners cleanly
        for (const a of crimeAssailants) {
          if (a.rig.threatRing) a.rig.threatRing.visible = false;
          if (a.rig.muzzleFlash) a.rig.muzzleFlash.visible = false;
          const aIdx = assailants.indexOf(a);
          if (aIdx >= 0) assailants.splice(aIdx, 1);
          assailantsById.delete(a.id);

          if (a.custodyState === 'booked') {
            hierarchy.removeEntity(a.rig.root);
            disposeEntityObject(a.rig.root);
          } else if (persistentCorpses && !a.inVehicle) {
            a.ragdoll.active = false;
            a.pos.y = getSurfaceHeight(a.pos.x, a.pos.z, surface) + 0.16;
            a.rig.root.position.copy(a.pos);
            a.rig.root.rotation.set(Math.PI * 0.5, a.yaw, 0);
            persistentCorpses.push({
              id: a.id,
              kind: 'suspect',
              object: a.rig.root,
              x: a.pos.x,
              z: a.pos.z,
              createdAt: simTime,
            });
          } else {
            hierarchy.removeEntity(a.rig.root);
            disposeEntityObject(a.rig.root);
          }
        }
        if (c.vehicleRig) {
          if (c.vehicleThreatRing) {
            c.vehicleRig.root.remove(c.vehicleThreatRing);
          }
          if (persistentWrecks) {
            persistentWrecks.push({
              id: `wreck-${c.id}`,
              kind: 'suspect_vehicle',
              object: c.vehicleRig.root,
              x: c.vehiclePos.x,
              z: c.vehiclePos.z,
              yaw: c.vehicleYaw,
              createdAt: simTime,
            });
          } else {
            hierarchy.removeEntity(c.vehicleRig.root);
            disposeEntityObject(c.vehicleRig.root);
          }
        }
        crimes.splice(i, 1);
        onCrimeCleared();
      }
    }
  }
}

