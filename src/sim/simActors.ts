import * as THREE from 'three';
import { SeatCapabilities, SeatPartSpec } from '../assets/assetTypes';
import { BuiltHingeRef } from '../assets/jsonModelBuilder';
import { createHumanoidAnimState, HumanoidAnimState } from './humanoidAnim';
import {
  CaseAssignmentRole,
  CrimeType,
  CustodyState,
  IncidentStatus,
  LightbarStage,
  PoliceLiveryId,
  PoliceUnitGoalId,
  PoliceVehicleKind,
  SuspectArsenalKind,
  UnitStatus,
  UrgencyLevel,
  WeaponKind,
} from './types';
import { CivilianCarRig, HumanoidRig, PoliceCruiserRig } from './vehicleModels';
import { VehicleDynState } from './vehiclePhysics';
import { RagdollState } from './vfx';

export type CowardiceState = 'steady' | 'suppressed' | 'fleeing';

export type BoardingState = 'dismounted' | 'entering' | 'seated' | 'exiting';

export interface ActorTraits {
  bravery: number;
  curiosity: number;
  sociability: number;
  diligence: number;
  impatience: number;
}

export interface FootNavState {
  path: THREE.Vector3[];
  idx: number;
  goalX: number;
  goalZ: number;
  repathTimer: number;
  stuckTimer: number;
  avoidSign: 1 | -1;
  avoidTimer: number;
  lastPos: THREE.Vector3;
}

export type PedSideQuestKind =
  | 'none'
  | 'visit_poi'
  | 'chat_partner'
  | 'rubberneck'
  | 'aid_injured'
  | 'panic_cower';

export interface PedSideQuestState {
  kind: PedSideQuestKind;
  targetPos: THREE.Vector3;
  lookPos: THREE.Vector3;
  targetEntityId: string | null;
  timer: number;
  maxTimer: number;
  cooldown: number;
  arrived: boolean;
  label: string;
}

export type OfficerSideQuestKind =
  | 'none'
  | 'aid_civilian'
  | 'investigate_wreck'
  | 'interview_witness'
  | 'foot_beat';

export interface OfficerSideQuestState {
  kind: OfficerSideQuestKind;
  targetPos: THREE.Vector3;
  lookPos: THREE.Vector3;
  targetEntityId: string | null;
  timer: number;
  cooldown: number;
  arrived: boolean;
  label: string;
}

export function createActorTraits(rng: () => number, heavyBias = false): ActorTraits {
  return {
    bravery: THREE.MathUtils.clamp((heavyBias ? 0.65 : 0.2) + rng() * 0.65, 0, 1),
    curiosity: rng(),
    sociability: rng(),
    diligence: THREE.MathUtils.clamp((heavyBias ? 0.55 : 0.3) + rng() * 0.6, 0, 1),
    impatience: rng(),
  };
}

export function createFootNavState(pos: THREE.Vector3): FootNavState {
  return {
    path: [],
    idx: 0,
    goalX: pos.x,
    goalZ: pos.z,
    repathTimer: 0,
    stuckTimer: 0,
    avoidSign: 1,
    avoidTimer: 0,
    lastPos: pos.clone(),
  };
}

export function createPedSideQuestState(pos: THREE.Vector3): PedSideQuestState {
  return {
    kind: 'none',
    targetPos: pos.clone(),
    lookPos: pos.clone(),
    targetEntityId: null,
    timer: 0,
    maxTimer: 0,
    cooldown: 0,
    arrived: false,
    label: '',
  };
}

export function createOfficerSideQuestState(pos: THREE.Vector3): OfficerSideQuestState {
  return {
    kind: 'none',
    targetPos: pos.clone(),
    lookPos: pos.clone(),
    targetEntityId: null,
    timer: 0,
    cooldown: 0,
    arrived: false,
    label: '',
  };
}

export { createHumanoidAnimState };

export interface VehicleSeatState {
  slotIndex: number;
  role: SeatPartSpec['role'];
  spec: SeatPartSpec;
  localOffset: THREE.Vector3;
  enterOffset: THREE.Vector3;
  exitOffset: THREE.Vector3;
  mountPoint: THREE.Vector3;
  hingePartId?: string;
  hingeRef?: BuiltHingeRef;
  seatedPitch: number;
  capabilities: Required<SeatCapabilities>;
  occupantOfficerId: string | null;
  occupantSuspectId: string | null;
  doorOpenTimer: number;
}

export interface OfficerActor {
  id: string;
  unitId: string | null;
  occupiedUnitId: string | null;
  occupiedSeatIndex: number | null;
  boardingState: BoardingState;
  targetUnitId: string | null;
  targetSeatIndex: number | null;
  assignedCrimeId: string | null;
  cuffingSuspectId?: string | null;
  cuffProgress?: number;
  escortingSuspectId?: string | null;
  rig: HumanoidRig;
  anim: HumanoidAnimState;
  footNav: FootNavState;
  traits: ActorTraits;
  sideQuest: OfficerSideQuestState;
  activeGoal: string;
  goalHoldTimer: number;
  pos: THREE.Vector3;
  yaw: number;
  velX: number;
  velZ: number;
  hp: number;
  maxHp: number;
  armor: number;
  maxArmor: number;
  weaponKind: WeaponKind;
  isHeavy: boolean;
  officerClass: 0 | 1;
  morale: number;
  cowardiceState: CowardiceState;
  ragdoll: RagdollState;
  fireCooldown: number;
  muzzleTimer: number;
  walkPhase: number;
  ammo: number;
  reloadTimer: number;
  recoilKick: number;
  strafeSign: 1 | -1;
  strafeTimer: number;
  roamTarget: THREE.Vector3 | null;
  roamTimer: number;
  roamPauseTimer: number;
  mountPhase: 'walk' | 'boarding';
  boardTimer: number;
  walkBoardTimer?: number;
  underFireTimer?: number;
  locationState: 'field' | 'entering_precinct' | 'in_precinct' | 'exiting_precinct';
}

export interface AssailantActor {
  id: string;
  crimeId: string | null;
  rig: HumanoidRig;
  anim: HumanoidAnimState;
  footNav: FootNavState;
  traits: ActorTraits;
  pos: THREE.Vector3;
  yaw: number;
  velX: number;
  velZ: number;
  hp: number;
  maxHp: number;
  armor: number;
  maxArmor: number;
  weaponKind: WeaponKind;
  arsenal: SuspectArsenalKind;
  wantedLevel: number;
  wantedReason: string;
  custodyState: CustodyState;
  cuffedByOfficerId: string | null;
  escortingOfficerId: string | null;
  occupiedUnitId: string | null;
  occupiedSeatIndex: number | null;
  surrenderTimer: number;
  meleeCooldown: number;
  alive: boolean;
  inVehicle: boolean;
  ammo: number;
  reloadTimer: number;
  recoilKick: number;
  strafeDir: 1 | -1;
  moveTimer: number;
  walkPhase: number;
  ragdoll: RagdollState;
  lastHitDir: THREE.Vector3;
  fireCooldown: number;
  muzzleTimer: number;
  roamTarget: THREE.Vector3 | null;
  roamTimer: number;
}

export interface PoliceUnit {
  id: string;
  callsign: string;
  bayIndex: number | null;
  vehicleKind: PoliceVehicleKind;
  liveryId: PoliceLiveryId;
  lightbarId: string;
  baseColorHex: number;
  isHeavyUnit: boolean;
  vehicleClass: 0 | 1;
  weaponKind: WeaponKind;
  wheelRadius: number;
  halfW: number;
  halfL: number;
  mass: number;
  rig: PoliceCruiserRig;
  pos: THREE.Vector3;
  yaw: number;
  speed: number;
  dyn: VehicleDynState;
  lateralOffset: number;
  status: UnitStatus;
  activeGoal: PoliceUnitGoalId;
  goalReason: string;
  goalHoldTimer: number;
  mounted: boolean;
  freeRoam: boolean;
  dismountTimer: number;
  mountTimer: number;
  mountCooldown?: number;
  dismountCooldown?: number;
  manualHoldMounted?: boolean;
  isSpawned?: boolean;
  immobilized: boolean;
  immobilizeTilt: number;
  lightsActive: boolean;
  sirensActive: boolean;
  lightbarStage: LightbarStage;
  lightbarUserOverride?: boolean;
  takedownsOn: boolean;
  alleyOn: boolean;
  advisorOn: boolean;
  retreatingToStation?: boolean;
  waypoints: THREE.Vector3[];
  waypointIndex: number;
  routeNodeIds?: number[];
  laneIndex?: number;
  laneLateralPos?: number;
  laneChangeCooldown?: number;
  repathTimer: number;
  avoidanceSteer: number;
  damageSmokeTimer: number;
  smokeAccum: number;
  lightPhaseOffset: number;
  lightRateMult: number;
  targetCrimeId: string | null;
  assignedCaseNumber: number | null;
  assignedRole: CaseAssignmentRole | null;
  pursuitRole: 'direct' | 'nail_mat';
  officerRefs: string[];
  seats: VehicleSeatState[];
  hinges: Record<string, BuiltHingeRef>;
  holdTimer: number;
  stuckTimer: number;
  impatience: number;
  reverseTimer: number;
  reverseSteerDir: 1 | -1;
  stallCount: number;
  reverseElapsed?: number;
  reverseAnchorX?: number;
  reverseAnchorZ?: number;
  reverseProgressTimer?: number;
  postReverseTimer?: number;
  postReverseDir?: 1 | -1;
  towRequested: boolean;
  beingTowed: boolean;
  debugAvoidActive?: boolean;
  debugAvoidTargets?: Array<{ x: number; z: number; kind: 'wall' | 'vehicle' | 'ped' | 'prop' }>;
  debugAvoidDest?: { x: number; z: number } | null;
  debugLookaheadPos?: { x: number; z: number } | null;
  debugLosActive?: boolean;
  committedTargetPos?: THREE.Vector3 | null;
  committedTargetSegA?: number;
  committedTargetSegB?: number;
  targetCommitTimer?: number;
  plannedStops?: THREE.Vector3[];
  lastDetourMode?: 'direct' | 'splice_ahead' | 'full_repath';
  patrolTimer?: number;
  patrolPauseTimer?: number;
  patrolTargetNodeId?: number | null;
  sceneSecureTimer?: number;
  stalledGoalTimer?: number;
  bayApproachTimer?: number;
  bayBlockedTimer?: number;
  investigateScenePos: THREE.Vector3 | null;
  investigateTimer: number;
  investigateWaypoints: THREE.Vector3[];
  investigateIdx: number;
  investigateStopDwell?: number;
  investigateStallTimer?: number;
  searchWaypoints: THREE.Vector3[];
  searchIdx: number;
  searchTimer: number;
  searchCooldown?: number;
  pursuitCanvassNodeId?: number | null;
}

export type NailMatPhase = 'en_route' | 'deploying' | 'armed' | 'recovering';

export interface NailMatActor {
  id: string;
  crimeId: string;
  unitId: string;
  officerId: string;
  phase: NailMatPhase;
  roadCenter: THREE.Vector3;
  perpX: number;
  perpZ: number;
  roadDirX: number;
  roadDirZ: number;
  halfSpan: number;
  stagingPos: THREE.Vector3;
  stagingYaw: number;
  curbSideSign: 1 | -1;
  deployProgress: number;
  armedTimer: number;
  recheckTimer: number;
  enRouteElapsed?: number;
  targetNodeId?: number;
  triggeredBySuspect: boolean;
  group: THREE.Group;
  stripPivot: THREE.Group;
  warningBeacon: THREE.Mesh;
}

export interface ActiveCrime {
  id: string;
  caseNumber: number;
  type: CrimeType;
  district: string;
  incidentStatus: IncidentStatus;
  baseUrgency: number;
  urgency: number;
  urgencyLevel: UrgencyLevel;
  pos: THREE.Vector3;
  roadPullOverPos: THREE.Vector3;
  roadPullOverYaw: number;
  nearestNodeId: number;
  segmentNodeA: number;
  segmentNodeB: number;
  assailantRefs: string[];
  primaryAssailantId: string | null;
  assignedOfficerRefs: string[];
  inVehiclePursuit: boolean;
  vehicleRig: CivilianCarRig | null;
  vehicleThreatRing: THREE.Mesh | null;
  vehiclePos: THREE.Vector3;
  vehicleYaw: number;
  vehicleSpeed: number;
  vehicleDyn: VehicleDynState;
  vehicleMaxSpeed: number;
  vehicleHp: number;
  vehicleNodeId: number;
  vehicleNextNodeId: number;
  vehicleTurnApex: THREE.Vector3 | null;
  vehiclePinnedTimer: number;
  vehicleStuckTimer: number;
  vehicleImpatience: number;
  vehicleReverseTimer: number;
  vehicleReverseSteerDir: 1 | -1;
  vehicleStallCount?: number;
  vehicleAvoidanceSteer?: number;
  vehicleLaneIndex?: number;
  vehicleLaneLateralPos?: number;
  vehicleLaneChangeCooldown?: number;
  vehicleReverseElapsed?: number;
  vehicleReverseAnchorX?: number;
  vehicleReverseAnchorZ?: number;
  vehicleReverseProgressTimer?: number;
  vehiclePostReverseTimer?: number;
  vehiclePostReverseDir?: 1 | -1;
  vehicleImmobilized: boolean;
  vehicleImmobilizeTilt: number;
  vehicleTireBlowoutTimer: number;
  vehicleSmokeTimer: number;
  vehicleSmokeAccum: number;
  assignedUnitId: string | null;
  assignedUnitIds: string[];
  backupDispatched: boolean;
  heavyDeployed: boolean;
  nailMatAttempts: number;
  cleanupTimer: number;
  elapsedSec: number;
  engagedSec: number;
  reportedPos: THREE.Vector3;
  lastKnownPos: THREE.Vector3;
  lastKnownVel: THREE.Vector3;
  predictedPos: THREE.Vector3;
  lastSeenSimTime: number;
  everSpotted: boolean;
  hasLineOfSight: boolean;
  sightLostSec: number;
  convertedFromCivId?: string;
  convertedFromPedId?: string;
}

export interface PersistentWreck {
  id: string;
  kind: 'suspect_vehicle';
  object: THREE.Object3D;
  x: number;
  z: number;
  yaw: number;
  createdAt: number;
}

export interface PersistentCorpse {
  id: string;
  kind: 'suspect';
  object: THREE.Object3D;
  x: number;
  z: number;
  createdAt: number;
}

export interface CivilianVehicle {
  id: string;
  rig: CivilianCarRig;
  pos: THREE.Vector3;
  yaw: number;
  speed: number;
  dyn: VehicleDynState;
  maxSpeed: number;
  currentNodeId: number;
  nextNodeId: number;
  prevNodeId: number;
  routeQueue: number[];
  destinationNodeId?: number;
  junctionPauseTimer: number;
  junctionWaitNodeId?: number;
  debugNextTarget?: THREE.Vector3;
  debugAvoidActive?: boolean;
  debugAvoidTargets?: Array<{ x: number; z: number; kind: 'wall' | 'vehicle' | 'ped' | 'prop' }>;
  debugAvoidDest?: { x: number; z: number } | null;
  turnApex: THREE.Vector3 | null;
  lateralYield: number;
  stunTimer: number;
  impatience: number;
  patienceRate: number;
  stuckTimer: number;
  reverseTimer: number;
  reverseSteerDir: 1 | -1;
  stallCount: number;
  avoidanceSteer?: number;
  laneIndex?: number;
  laneLateralPos?: number;
  laneChangeCooldown?: number;
  mass?: number;
  reverseElapsed?: number;
  reverseAnchorX?: number;
  reverseAnchorZ?: number;
  reverseProgressTimer?: number;
  postReverseTimer?: number;
  postReverseDir?: 1 | -1;
  immobilized: boolean;
  immobilizeTilt: number;
  damageSmokeTimer: number;
  smokeAccum: number;
}

export interface PedestrianActor {
  id: string;
  rig: HumanoidRig;
  anim: HumanoidAnimState;
  footNav: FootNavState;
  traits: ActorTraits;
  sideQuest: PedSideQuestState;
  pos: THREE.Vector3;
  yaw: number;
  velX: number;
  velZ: number;
  jumpY: number;
  jumpVelY: number;
  activeGoal: string;
  goalHoldTimer: number;
  blockCx: number;
  blockCz: number;
  loopRadius: number;
  loopRect?: { cx: number; cz: number; halfW: number; halfD: number };
  cornerIdx: number;
  dir: 1 | -1;
  walkPhase: number;
  panicTimer: number;
  hp: number;
  maxHp: number;
  injured: boolean;
  dead: boolean;
  ragdoll: RagdollState;
  avoidSideSign?: 1 | -1;
  avoidSideTimer?: number;
}

export interface BulletTracer {
  mesh: THREE.Mesh;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  gravity: number;
  life: number;
  maxLife: number;
  isSuspect: boolean;
  weaponKind: WeaponKind;
  damage: number;
  armorPen: number;
  shooterUnitId: string | null;
}

export function resolveUnitOfficers(
  unit: PoliceUnit,
  officersById: Map<string, OfficerActor>,
): OfficerActor[] {
  const result: OfficerActor[] = [];
  for (const oid of unit.officerRefs) {
    const off = officersById.get(oid);
    if (off) result.push(off);
  }
  return result;
}

export function resolveCrimePrimaryAssailant(
  crime: ActiveCrime,
  assailantsById: Map<string, AssailantActor>,
): AssailantActor | undefined {
  if (crime.primaryAssailantId) {
    const a = assailantsById.get(crime.primaryAssailantId);
    if (a && a.alive) return a;
  }
  for (const aid of crime.assailantRefs) {
    const a = assailantsById.get(aid);
    if (a && a.alive) return a;
  }
  if (crime.primaryAssailantId) {
    const a = assailantsById.get(crime.primaryAssailantId);
    if (a) return a;
  }
  for (const aid of crime.assailantRefs) {
    const a = assailantsById.get(aid);
    if (a) return a;
  }
  return undefined;
}

export function getDefaultSeatCapabilities(
  role: SeatPartSpec['role'],
  slotIndex: number,
  explicit?: SeatCapabilities,
): Required<SeatCapabilities> {
  const isDriver = role === 'driver' || (slotIndex === 0 && role !== 'prisoner');
  const isFront = isDriver || role === 'passenger' || slotIndex <= 1;
  const isPrisonerRole = role === 'prisoner';
  const isCrew = role === 'crew';
  return {
    canDrive: explicit?.canDrive ?? isDriver,
    canOperateLights: explicit?.canOperateLights ?? isFront,
    canOperateSiren: explicit?.canOperateSiren ?? isFront,
    allowOfficer: explicit?.allowOfficer ?? !isPrisonerRole,
    allowPrisoner:
      explicit?.allowPrisoner ??
      (isPrisonerRole || isCrew || role === 'rear_left' || role === 'rear_right'),
  };
}

export function isSeatEmpty(seat: VehicleSeatState): boolean {
  return seat.occupantOfficerId === null && seat.occupantSuspectId === null;
}

export function hasActiveDriver(
  unit: PoliceUnit,
  officersById: Map<string, OfficerActor>,
): boolean {
  for (const seat of unit.seats) {
    if (!seat.capabilities.canDrive || !seat.occupantOfficerId) continue;
    const off = officersById.get(seat.occupantOfficerId);
    if (off && off.hp > 0 && off.boardingState === 'seated') return true;
  }
  return false;
}

export function canUnitOperateLights(
  unit: PoliceUnit,
  officersById: Map<string, OfficerActor>,
): boolean {
  for (const seat of unit.seats) {
    if (!seat.capabilities.canOperateLights || !seat.occupantOfficerId) continue;
    const off = officersById.get(seat.occupantOfficerId);
    if (off && off.hp > 0 && off.boardingState === 'seated') return true;
  }
  return false;
}

export function canUnitOperateSiren(
  unit: PoliceUnit,
  officersById: Map<string, OfficerActor>,
): boolean {
  for (const seat of unit.seats) {
    if (!seat.capabilities.canOperateSiren || !seat.occupantOfficerId) continue;
    const off = officersById.get(seat.occupantOfficerId);
    if (off && off.hp > 0 && off.boardingState === 'seated') return true;
  }
  return false;
}

export function findBestOfficerSeat(
  unit: PoliceUnit,
  preferredSlot?: number,
): VehicleSeatState | undefined {
  if (
    preferredSlot !== undefined &&
    unit.seats[preferredSlot] &&
    unit.seats[preferredSlot].capabilities.allowOfficer &&
    isSeatEmpty(unit.seats[preferredSlot])
  ) {
    return unit.seats[preferredSlot];
  }
  const driverSeat = unit.seats.find(
    (s) => s.capabilities.canDrive && s.capabilities.allowOfficer && isSeatEmpty(s),
  );
  if (driverSeat) return driverSeat;
  const frontControlSeat = unit.seats.find(
    (s) => s.capabilities.allowOfficer && s.capabilities.canOperateLights && isSeatEmpty(s),
  );
  if (frontControlSeat) return frontControlSeat;
  return unit.seats.find((s) => s.capabilities.allowOfficer && isSeatEmpty(s));
}

export function findBestPrisonerSeat(unit: PoliceUnit): VehicleSeatState | undefined {
  const dedicated = unit.seats.find(
    (s) => s.capabilities.allowPrisoner && s.role === 'prisoner' && isSeatEmpty(s),
  );
  if (dedicated) return dedicated;
  return unit.seats.find(
    (s) => s.capabilities.allowPrisoner && !s.capabilities.canDrive && isSeatEmpty(s),
  );
}

