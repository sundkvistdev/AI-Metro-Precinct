import * as THREE from 'three';
import { HumanoidAnimClipDef } from '../assets/assetTypes';
import { HumanoidRig } from './vehicleModels';

export type HumanoidAnimMode =
  | 'idle'
  | 'idle_look'
  | 'walk'
  | 'run'
  | 'sprint'
  | 'crouch_cover'
  | 'seated'
  | 'boarding'
  | 'dismounting'
  | 'aim_pistol'
  | 'aim_rifle'
  | 'reload'
  | 'suppressed'
  | 'jump'
  | 'talk_gesture'
  | 'wave'
  | 'inspect_notepad'
  | 'examine_ground'
  | 'radio_call'
  | 'treat_injured'
  | 'panic_cower'
  | 'ragdoll_recover'
  | 'dead_flat'
  | 'arrest_cuff'
  | 'cuffed_idle'
  | 'cuffed_walk'
  | 'cuffed_seated'
  | 'surrender_hands'
  | 'investigate_sweep'
  | 'search_scan'
  | 'melee_strike';

export interface RigidPoseOptions {
  phase?: number;
  dt?: number;
  recoilKick?: number;
  headLookYaw?: number;
  headLookPitch?: number;
  isDriver?: boolean;
  seatedPitch?: number;
  torsoScaleY?: number;
  hipY?: number;
  snap?: boolean;
  upperMode?: HumanoidAnimMode | null;
  upperWeight?: number;
  steerAngle?: number;
  blendDuration?: number;
}

export interface JointPose {
  torsoYOffset: number;
  torsoScaleX: number;
  torsoScaleY: number;
  torsoScaleZ: number;
  torsoPitch: number;
  torsoYaw: number;
  torsoRoll: number;
  headPitch: number;
  headYaw: number;
  leftLegX: number;
  leftLegZ: number;
  rightLegX: number;
  rightLegZ: number;
  leftArmX: number;
  leftArmZ: number;
  rightArmX: number;
  rightArmZ: number;
  rootPitch: number;
}

export interface HumanoidAnimState {
  baseClip: HumanoidAnimMode;
  prevClip: HumanoidAnimMode;
  blendT: number;
  blendDuration: number;
  upperClip: HumanoidAnimMode | null;
  upperWeight: number;
  cyclePhase: number;
  timeInState: number;
  recoverBlend: number;
  recoverStartPitch: number;
  cur: JointPose;
}

function createNeutralJointPose(): JointPose {
  return {
    torsoYOffset: 0,
    torsoScaleX: 1,
    torsoScaleY: 1,
    torsoScaleZ: 1,
    torsoPitch: 0,
    torsoYaw: 0,
    torsoRoll: 0,
    headPitch: 0,
    headYaw: 0,
    leftLegX: 0,
    leftLegZ: 0,
    rightLegX: 0,
    rightLegZ: 0,
    leftArmX: -0.08,
    leftArmZ: 0.05,
    rightArmX: -0.08,
    rightArmZ: -0.05,
    rootPitch: 0,
  };
}

export function createHumanoidAnimState(): HumanoidAnimState {
  return {
    baseClip: 'idle',
    prevClip: 'idle',
    blendT: 1,
    blendDuration: 0.16,
    upperClip: null,
    upperWeight: 0,
    cyclePhase: 0,
    timeInState: 0,
    recoverBlend: 0,
    recoverStartPitch: 0,
    cur: createNeutralJointPose(),
  };
}

const _rigAnimFallbackCache = new WeakMap<HumanoidRig, HumanoidAnimState>();

let jsonAnimClips: Record<string, HumanoidAnimClipDef> = {};

export function registerJsonHumanoidAnimations(
  clips?: Record<string, HumanoidAnimClipDef>,
): void {
  jsonAnimClips = clips ? { ...clips } : {};
}

export function getRegisteredHumanoidAnimClips(): Record<string, HumanoidAnimClipDef> {
  return jsonAnimClips;
}

function getDefaultBlendDuration(from: HumanoidAnimMode, to: HumanoidAnimMode): number {
  if (to === 'dead_flat') return 0.14;
  if (to === 'jump' || to === 'suppressed' || to === 'panic_cower' || to === 'melee_strike') return 0.1;
  if (to === 'aim_pistol' || to === 'aim_rifle' || to === 'arrest_cuff') return 0.12;
  if (
    to === 'boarding' ||
    to === 'dismounting' ||
    to === 'seated' ||
    to === 'cuffed_seated'
  ) {
    return 0.22;
  }
  if (from === 'seated' || from === 'cuffed_seated' || to === 'ragdoll_recover') return 0.28;
  return 0.18;
}

function applyJsonPoseOverrides(base: JointPose, p: HumanoidAnimClipDef['keyframes'][number]['pose']): JointPose {
  return {
    ...base,
    torsoYOffset: p.torsoYOffset ?? base.torsoYOffset,
    torsoPitch: p.torsoPitch ?? base.torsoPitch,
    torsoYaw: p.torsoYaw ?? base.torsoYaw,
    torsoRoll: p.torsoRoll ?? base.torsoRoll,
    headPitch: p.headPitch ?? base.headPitch,
    headYaw: p.headYaw ?? base.headYaw,
    leftLegX: p.leftLegX ?? base.leftLegX,
    leftLegZ: p.leftLegZ ?? base.leftLegZ,
    rightLegX: p.rightLegX ?? base.rightLegX,
    rightLegZ: p.rightLegZ ?? base.rightLegZ,
    leftArmX: p.leftArmX ?? base.leftArmX,
    leftArmZ: p.leftArmZ ?? base.leftArmZ,
    rightArmX: p.rightArmX ?? base.rightArmX,
    rightArmZ: p.rightArmZ ?? base.rightArmZ,
  };
}

function sampleJsonClipPose(
  def: HumanoidAnimClipDef,
  clip: HumanoidAnimMode,
  torsoBaseY: number,
  phase: number,
  t: number,
  opts: RigidPoseOptions,
): JointPose {
  const kfs = def.keyframes;
  const duration = Math.max(0.05, def.duration || kfs[kfs.length - 1]?.t || 1);
  const localT = def.loop === false ? Math.min(duration, Math.max(0, t)) : ((t % duration) + duration) % duration;

  let k0 = kfs[0];
  let k1 = kfs[kfs.length - 1] ?? kfs[0];
  for (let i = 0; i < kfs.length - 1; i++) {
    if (localT >= kfs[i].t && localT <= kfs[i + 1].t) {
      k0 = kfs[i];
      k1 = kfs[i + 1];
      break;
    }
  }
  const span = Math.max(0.0001, k1.t - k0.t);
  const alpha = k0 === k1 ? 0 : THREE.MathUtils.clamp((localT - k0.t) / span, 0, 1);

  const neutral = createNeutralJointPose();
  const pose0 = applyJsonPoseOverrides(neutral, k0.pose);
  const pose1 = applyJsonPoseOverrides(neutral, k1.pose);
  const out = lerpJointPose(pose0, pose1, alpha);

  if (clip === 'cuffed_walk') {
    const stride = Math.sin(phase) * 0.46;
    out.leftLegX = stride;
    out.rightLegX = -stride;
    out.torsoYOffset += Math.abs(Math.sin(phase)) * 0.022;
  } else if (clip === 'cuffed_seated') {
    const hipY = opts.hipY ?? Math.max(0.44, torsoBaseY - 0.34);
    const seatedPitch = opts.seatedPitch ?? -1.46;
    out.torsoYOffset = hipY - torsoBaseY;
    out.torsoScaleX = 0.92;
    out.torsoScaleY = opts.torsoScaleY ?? 0.84;
    out.torsoScaleZ = 0.92;
    out.leftLegX = seatedPitch;
    out.rightLegX = seatedPitch;
  }

  out.headYaw += (opts.headLookYaw ?? 0) * 0.55;
  out.headPitch += (opts.headLookPitch ?? 0) * 0.55;
  return out;
}

function evalClipPose(
  clip: HumanoidAnimMode,
  torsoBaseY: number,
  phase: number,
  t: number,
  opts: RigidPoseOptions,
): JointPose {
  const jsonDef = jsonAnimClips[clip];
  if (jsonDef && jsonDef.keyframes.length > 0) {
    return sampleJsonClipPose(jsonDef, clip, torsoBaseY, phase, t, opts);
  }

  const recoil = opts.recoilKick ?? 0;
  const headLookYaw = opts.headLookYaw ?? 0;
  const headLookPitch = opts.headLookPitch ?? 0;
  const out = createNeutralJointPose();

  switch (clip) {
    case 'dead_flat': {
      out.torsoPitch = 0;
      out.headPitch = 0.15;
      out.headYaw = 0.12;
      out.leftLegX = 0.12;
      out.leftLegZ = 0.06;
      out.rightLegX = -0.08;
      out.rightLegZ = -0.06;
      out.leftArmX = -0.22;
      out.leftArmZ = 0.42;
      out.rightArmX = -0.18;
      out.rightArmZ = -0.42;
      return out;
    }

    case 'seated': {
      const hipY = opts.hipY ?? Math.max(0.44, torsoBaseY - 0.34);
      const seatedPitch = opts.seatedPitch ?? -1.46;
      const isDriver = Boolean(opts.isDriver);
      const steer = opts.steerAngle ?? 0;
      out.torsoYOffset = hipY - torsoBaseY;
      out.torsoScaleX = 0.92;
      out.torsoScaleY = opts.torsoScaleY ?? 0.84;
      out.torsoScaleZ = 0.92;
      out.torsoPitch = 0.06;
      out.headYaw = headLookYaw * 0.65;
      out.leftLegX = seatedPitch;
      out.rightLegX = seatedPitch;
      if (isDriver) {
        out.leftArmX = -0.82 + steer * 0.22;
        out.rightArmX = -0.82 - steer * 0.22;
        out.leftArmZ = -0.18;
        out.rightArmZ = 0.18;
      } else {
        out.leftArmX = -0.46 + Math.sin(t * 1.4) * 0.03;
        out.rightArmX = -0.46 - Math.sin(t * 1.4) * 0.03;
        out.leftArmZ = 0.08;
        out.rightArmZ = -0.08;
      }
      return out;
    }

    case 'boarding':
    case 'dismounting': {
      const entering = clip === 'boarding';
      const reach = Math.sin(Math.min(Math.PI, t * Math.PI * 1.8));
      const hipY = opts.hipY ?? Math.max(0.44, torsoBaseY - 0.34);
      const targetScaleY = opts.torsoScaleY ?? 0.84;
      const blendRatio = entering ? THREE.MathUtils.clamp(t * 2.2, 0, 1) : THREE.MathUtils.clamp(1 - t * 2.2, 0, 1);
      out.torsoYOffset = THREE.MathUtils.lerp(0, hipY - torsoBaseY, blendRatio);
      out.torsoScaleX = THREE.MathUtils.lerp(1, 0.94, blendRatio);
      out.torsoScaleY = THREE.MathUtils.lerp(1, targetScaleY, blendRatio);
      out.torsoScaleZ = THREE.MathUtils.lerp(1, 0.94, blendRatio);
      out.torsoPitch = 0.16 * reach;
      out.torsoRoll = entering ? -0.08 : 0.08;
      out.leftLegX = -0.68 * reach;
      out.rightLegX = 0.32 * reach;
      out.leftArmX = -0.65 * reach;
      out.rightArmX = -0.95 * reach;
      out.rightArmZ = -0.22;
      return out;
    }

    case 'idle': {
      const breath = Math.sin(t * 2.1);
      const sway = Math.sin(t * 0.95);
      out.torsoYOffset = breath * 0.012;
      out.torsoPitch = breath * 0.014;
      out.torsoRoll = sway * 0.015;
      out.headYaw = headLookYaw + sway * 0.06;
      out.headPitch = headLookPitch + breath * 0.02;
      out.leftLegX = 0.03;
      out.rightLegX = -0.03;
      out.leftArmX = -0.08 + breath * 0.025;
      out.rightArmX = -0.08 - breath * 0.025;
      out.leftArmZ = 0.055;
      out.rightArmZ = -0.055;
      return out;
    }

    case 'idle_look': {
      const scan = Math.sin(t * 1.35) * 0.42;
      const shift = Math.sin(t * 0.85);
      out.torsoYOffset = Math.sin(t * 2.2) * 0.012;
      out.torsoYaw = scan * 0.25;
      out.torsoRoll = shift * 0.025;
      out.headYaw = headLookYaw + scan;
      out.headPitch = headLookPitch + Math.sin(t * 1.9) * 0.05;
      out.leftLegX = 0.06;
      out.rightLegX = -0.06;
      out.leftLegZ = -0.04;
      out.rightLegZ = 0.04;
      out.leftArmX = -0.16 + shift * 0.05;
      out.leftArmZ = 0.09;
      out.rightArmX = -0.14 - shift * 0.05;
      out.rightArmZ = -0.09;
      return out;
    }

    case 'walk': {
      const swing = Math.sin(phase) * 0.52;
      const bounce = Math.abs(Math.sin(phase)) * 0.032;
      out.torsoYOffset = bounce - 0.014;
      out.torsoPitch = 0.045;
      out.torsoYaw = -Math.sin(phase) * 0.07;
      out.torsoRoll = Math.cos(phase) * 0.022;
      out.headYaw = headLookYaw + Math.sin(phase) * 0.04;
      out.leftLegX = swing;
      out.rightLegX = -swing;
      out.leftArmX = -swing * 0.78 - 0.05;
      out.rightArmX = swing * 0.78 - 0.05;
      out.leftArmZ = 0.06;
      out.rightArmZ = -0.06;
      return out;
    }

    case 'run': {
      const swing = Math.sin(phase) * 0.78;
      const bounce = Math.abs(Math.sin(phase)) * 0.055;
      out.torsoYOffset = bounce - 0.055;
      out.torsoPitch = 0.14;
      out.torsoYaw = -Math.sin(phase) * 0.12;
      out.torsoRoll = Math.cos(phase) * 0.04;
      out.headPitch = -0.08 + headLookPitch;
      out.headYaw = headLookYaw;
      out.leftLegX = swing;
      out.rightLegX = -swing;
      out.leftArmX = -swing * 1.02 - 0.28;
      out.rightArmX = swing * 1.02 - 0.28;
      out.leftArmZ = 0.1;
      out.rightArmZ = -0.1;
      return out;
    }

    case 'sprint': {
      const swing = Math.sin(phase) * 0.96;
      const bounce = Math.abs(Math.sin(phase)) * 0.075;
      out.torsoYOffset = bounce - 0.08;
      out.torsoPitch = 0.26;
      out.torsoYaw = -Math.sin(phase) * 0.16;
      out.torsoRoll = Math.cos(phase) * 0.055;
      out.headPitch = -0.16 + headLookPitch;
      out.headYaw = headLookYaw;
      out.leftLegX = swing;
      out.rightLegX = -swing;
      out.leftArmX = -swing * 1.15 - 0.42;
      out.rightArmX = swing * 1.15 - 0.42;
      out.leftArmZ = 0.14;
      out.rightArmZ = -0.14;
      return out;
    }

    case 'jump': {
      out.torsoYOffset = 0.05;
      out.torsoPitch = 0.18;
      out.leftLegX = -0.68;
      out.rightLegX = 0.52;
      out.leftArmX = -1.25;
      out.rightArmX = -1.15;
      out.leftArmZ = 0.24;
      out.rightArmZ = -0.24;
      return out;
    }

    case 'crouch_cover': {
      const breath = Math.sin(t * 2.8) * 0.015;
      out.torsoYOffset = -0.24 + breath;
      out.torsoPitch = 0.26;
      out.torsoYaw = -0.18;
      out.headPitch = -0.18 + headLookPitch;
      out.headYaw = headLookYaw + 0.18;
      out.leftLegX = -0.58;
      out.rightLegX = 0.44;
      out.leftLegZ = -0.12;
      out.rightLegZ = 0.12;
      out.leftArmX = -0.95;
      out.leftArmZ = -0.32;
      out.rightArmX = -1.02;
      out.rightArmZ = 0.18;
      return out;
    }

    case 'suppressed': {
      const swing = Math.sin(phase) * 0.44;
      const flinch = Math.sin(t * 8.0) * 0.04;
      out.torsoYOffset = -0.19;
      out.torsoPitch = 0.22 + flinch;
      out.headPitch = -0.1 + headLookPitch;
      out.headYaw = headLookYaw;
      out.leftLegX = swing;
      out.rightLegX = -swing;
      out.leftLegZ = -0.07;
      out.rightLegZ = 0.07;
      out.rightArmX = -Math.PI * 0.36;
      out.rightArmZ = 0.22;
      out.leftArmX = -Math.PI * 0.46;
      out.leftArmZ = -0.44;
      return out;
    }

    case 'reload': {
      const swing = Math.sin(phase) * 0.36;
      const magPull = Math.sin(t * 6.5) * 0.22;
      out.torsoYOffset = -0.04;
      out.torsoPitch = 0.08;
      out.torsoYaw = 0.14;
      out.headPitch = 0.16;
      out.headYaw = -0.1;
      out.leftLegX = swing;
      out.rightLegX = -swing;
      out.rightArmX = -0.56 + magPull * 0.35;
      out.rightArmZ = 0.26;
      out.leftArmX = -0.78 - magPull;
      out.leftArmZ = -0.4;
      return out;
    }

    case 'aim_pistol': {
      const swing = Math.sin(phase) * 0.48;
      out.torsoYOffset = Math.abs(Math.sin(phase)) * 0.025 - 0.02;
      out.torsoPitch = 0.04 - recoil * 0.16;
      out.headYaw = headLookYaw;
      out.headPitch = headLookPitch;
      out.leftLegX = swing;
      out.rightLegX = -swing;
      out.rightArmX = -Math.PI * 0.48 - recoil;
      out.rightArmZ = 0.22;
      out.leftArmX = -Math.PI * 0.45 - recoil * 0.65;
      out.leftArmZ = -0.46;
      return out;
    }

    case 'aim_rifle': {
      const swing = Math.sin(phase) * 0.44;
      out.torsoYOffset = Math.abs(Math.sin(phase)) * 0.02 - 0.03;
      out.torsoPitch = 0.07 - recoil * 0.14;
      out.torsoYaw = -0.14;
      out.headYaw = headLookYaw + 0.12;
      out.headPitch = headLookPitch;
      out.leftLegX = swing;
      out.rightLegX = -swing;
      out.rightArmX = -Math.PI * 0.47 - recoil;
      out.rightArmZ = 0.2;
      out.leftArmX = -Math.PI * 0.48 - recoil * 0.7;
      out.leftArmZ = -0.48;
      return out;
    }

    case 'talk_gesture': {
      const g1 = Math.sin(t * 4.2);
      const g2 = Math.cos(t * 2.9);
      out.torsoYOffset = Math.sin(t * 2.2) * 0.012;
      out.torsoYaw = g2 * 0.16;
      out.torsoRoll = g1 * 0.03;
      out.headPitch = Math.sin(t * 5.2) * 0.08 + headLookPitch;
      out.headYaw = g2 * 0.14 + headLookYaw;
      out.leftLegX = 0.05;
      out.rightLegX = -0.05;
      out.leftArmX = -0.58 + g1 * 0.32;
      out.leftArmZ = 0.18 + Math.abs(g2) * 0.16;
      out.rightArmX = -0.52 - g2 * 0.28;
      out.rightArmZ = -0.16 - Math.abs(g1) * 0.14;
      return out;
    }

    case 'wave': {
      const waveOsc = Math.sin(t * 7.8);
      out.torsoYOffset = Math.abs(waveOsc) * 0.018;
      out.torsoRoll = -0.06;
      out.headYaw = headLookYaw;
      out.headPitch = -0.06 + headLookPitch;
      out.leftArmX = -0.12;
      out.leftArmZ = 0.08;
      out.rightArmX = -2.42 + waveOsc * 0.18;
      out.rightArmZ = -0.35 + waveOsc * 0.28;
      return out;
    }

    case 'inspect_notepad': {
      const jot = Math.sin(t * 7.0) * 0.12;
      out.torsoPitch = 0.1;
      out.torsoYaw = 0.08;
      out.headPitch = 0.26;
      out.headYaw = -0.12 + Math.sin(t * 1.4) * 0.18;
      out.leftArmX = -0.92;
      out.leftArmZ = -0.24;
      out.rightArmX = -0.84 + jot;
      out.rightArmZ = 0.34 + Math.cos(t * 5.2) * 0.08;
      return out;
    }

    case 'examine_ground': {
      const reach = Math.sin(t * 2.4) * 0.14;
      out.torsoYOffset = -0.24;
      out.torsoPitch = 0.56;
      out.headPitch = 0.34;
      out.headYaw = Math.sin(t * 1.8) * 0.22;
      out.leftLegX = -0.54;
      out.rightLegX = 0.42;
      out.leftLegZ = -0.1;
      out.rightLegZ = 0.1;
      out.leftArmX = -0.85 + reach;
      out.leftArmZ = 0.08;
      out.rightArmX = -0.95 - reach;
      out.rightArmZ = -0.08;
      return out;
    }

    case 'radio_call': {
      const nod = Math.sin(t * 4.5) * 0.05;
      out.torsoYaw = -0.08;
      out.headPitch = 0.08 + nod;
      out.headYaw = -0.24 + headLookYaw * 0.5;
      out.leftArmX = -1.65;
      out.leftArmZ = -0.36;
      out.rightArmX = -0.14;
      out.rightArmZ = -0.08;
      return out;
    }

    case 'treat_injured': {
      const pulse = Math.sin(t * 4.4);
      out.torsoYOffset = -0.28 + pulse * 0.025;
      out.torsoPitch = 0.48 + pulse * 0.06;
      out.headPitch = 0.36;
      out.headYaw = Math.sin(t * 1.5) * 0.15;
      out.leftLegX = -0.62;
      out.rightLegX = 0.48;
      out.leftLegZ = -0.12;
      out.rightLegZ = 0.12;
      out.leftArmX = -1.12 + pulse * 0.14;
      out.leftArmZ = -0.16;
      out.rightArmX = -1.16 - pulse * 0.12;
      out.rightArmZ = 0.16;
      return out;
    }

    case 'panic_cower': {
      const shiver = Math.sin(t * 15.0) * 0.04;
      out.torsoYOffset = -0.28;
      out.torsoPitch = 0.42 + shiver;
      out.headPitch = 0.28;
      out.headYaw = shiver * 2.5;
      out.leftLegX = -0.58;
      out.rightLegX = -0.44;
      out.leftLegZ = -0.12;
      out.rightLegZ = 0.12;
      out.leftArmX = -2.05;
      out.leftArmZ = -0.34;
      out.rightArmX = -2.05;
      out.rightArmZ = 0.34;
      return out;
    }

    case 'ragdoll_recover': {
      const p = THREE.MathUtils.clamp(t / 0.65, 0, 1);
      const lift = Math.sin(p * Math.PI);
      out.torsoYOffset = -0.32 * (1 - p);
      out.torsoPitch = 0.52 * (1 - p);
      out.leftLegX = -0.6 * lift;
      out.rightLegX = 0.35 * lift;
      out.leftArmX = -1.05 * (1 - p * 0.8);
      out.rightArmX = -0.95 * (1 - p * 0.8);
      out.leftArmZ = 0.28 * (1 - p);
      out.rightArmZ = -0.28 * (1 - p);
      return out;
    }

    case 'arrest_cuff': {
      const cyc = Math.sin(t * 4.8);
      out.torsoYOffset = -0.06;
      out.torsoPitch = 0.36 + cyc * 0.04;
      out.torsoYaw = cyc * 0.12;
      out.headPitch = 0.28;
      out.headYaw = headLookYaw * 0.4;
      out.leftLegX = 0.15;
      out.rightLegX = -0.15;
      out.leftArmX = -1.05 + cyc * 0.14;
      out.leftArmZ = -0.28;
      out.rightArmX = -1.12 - cyc * 0.14;
      out.rightArmZ = 0.28;
      return out;
    }

    case 'cuffed_idle': {
      out.torsoPitch = 0.13;
      out.headPitch = 0.24;
      out.headYaw = Math.sin(t * 1.4) * 0.16 + headLookYaw * 0.4;
      out.leftArmX = 0.43;
      out.leftArmZ = -0.33;
      out.rightArmX = 0.43;
      out.rightArmZ = 0.33;
      return out;
    }

    case 'cuffed_walk': {
      const swing = Math.sin(phase) * 0.46;
      out.torsoYOffset = Math.abs(Math.sin(phase)) * 0.022;
      out.torsoPitch = 0.14;
      out.headPitch = 0.2;
      out.leftLegX = swing;
      out.rightLegX = -swing;
      out.leftArmX = 0.45;
      out.leftArmZ = -0.33;
      out.rightArmX = 0.45;
      out.rightArmZ = 0.33;
      return out;
    }

    case 'cuffed_seated': {
      const hipY = opts.hipY ?? Math.max(0.44, torsoBaseY - 0.34);
      const seatedPitch = opts.seatedPitch ?? -1.46;
      out.torsoYOffset = hipY - torsoBaseY;
      out.torsoScaleX = 0.92;
      out.torsoScaleY = opts.torsoScaleY ?? 0.84;
      out.torsoScaleZ = 0.92;
      out.torsoPitch = 0.16;
      out.headPitch = 0.2;
      out.headYaw = Math.sin(t * 1.5) * 0.1;
      out.leftLegX = seatedPitch;
      out.rightLegX = seatedPitch;
      out.leftArmX = 0.38;
      out.leftArmZ = -0.3;
      out.rightArmX = 0.38;
      out.rightArmZ = 0.3;
      return out;
    }

    case 'surrender_hands': {
      const sway = Math.sin(t * 2.2) * 0.05;
      out.torsoPitch = -0.04;
      out.headPitch = 0.16;
      out.headYaw = Math.sin(t * 1.8) * 0.18;
      out.leftArmX = -2.68 + sway;
      out.leftArmZ = 0.28;
      out.rightArmX = -2.68 - sway;
      out.rightArmZ = -0.28;
      return out;
    }

    case 'investigate_sweep': {
      const sweep = Math.sin(t * 2.6);
      out.torsoYOffset = -0.08;
      out.torsoPitch = 0.27;
      out.torsoYaw = sweep * 0.32;
      out.headPitch = 0.33;
      out.headYaw = sweep * 0.42;
      out.leftArmX = -0.65 - sweep * 0.12;
      out.leftArmZ = 0.15;
      out.rightArmX = -0.65 + sweep * 0.2;
      out.rightArmZ = -0.15;
      return out;
    }

    case 'search_scan': {
      const scan = Math.sin(t * 3.1);
      out.torsoPitch = 0.12;
      out.torsoYaw = scan * 0.28;
      out.headPitch = 0.05;
      out.headYaw = scan * 0.52 + headLookYaw * 0.4;
      out.leftArmX = -0.72;
      out.leftArmZ = -0.22;
      out.rightArmX = -0.92;
      out.rightArmZ = 0.22;
      return out;
    }

    case 'melee_strike': {
      const swing = Math.sin((t % 0.58) / 0.58 * Math.PI);
      out.torsoPitch = 0.08 + swing * 0.26;
      out.torsoYaw = 0.45 - swing * 0.95;
      out.leftArmX = -0.4;
      out.rightArmX = -2.15 + swing * 1.7;
      out.rightArmZ = -0.25 + swing * 0.6;
      return out;
    }
  }
}

function lerpJointPose(a: JointPose, b: JointPose, alpha: number): JointPose {
  const k = alpha * alpha * (3 - 2 * alpha);
  return {
    torsoYOffset: THREE.MathUtils.lerp(a.torsoYOffset, b.torsoYOffset, k),
    torsoScaleX: THREE.MathUtils.lerp(a.torsoScaleX, b.torsoScaleX, k),
    torsoScaleY: THREE.MathUtils.lerp(a.torsoScaleY, b.torsoScaleY, k),
    torsoScaleZ: THREE.MathUtils.lerp(a.torsoScaleZ, b.torsoScaleZ, k),
    torsoPitch: THREE.MathUtils.lerp(a.torsoPitch, b.torsoPitch, k),
    torsoYaw: THREE.MathUtils.lerp(a.torsoYaw, b.torsoYaw, k),
    torsoRoll: THREE.MathUtils.lerp(a.torsoRoll, b.torsoRoll, k),
    headPitch: THREE.MathUtils.lerp(a.headPitch, b.headPitch, k),
    headYaw: THREE.MathUtils.lerp(a.headYaw, b.headYaw, k),
    leftLegX: THREE.MathUtils.lerp(a.leftLegX, b.leftLegX, k),
    leftLegZ: THREE.MathUtils.lerp(a.leftLegZ, b.leftLegZ, k),
    rightLegX: THREE.MathUtils.lerp(a.rightLegX, b.rightLegX, k),
    rightLegZ: THREE.MathUtils.lerp(a.rightLegZ, b.rightLegZ, k),
    leftArmX: THREE.MathUtils.lerp(a.leftArmX, b.leftArmX, k),
    leftArmZ: THREE.MathUtils.lerp(a.leftArmZ, b.leftArmZ, k),
    rightArmX: THREE.MathUtils.lerp(a.rightArmX, b.rightArmX, k),
    rightArmZ: THREE.MathUtils.lerp(a.rightArmZ, b.rightArmZ, k),
    rootPitch: THREE.MathUtils.lerp(a.rootPitch, b.rootPitch, k),
  };
}

function overlayUpperBody(base: JointPose, upper: JointPose, w: number): JointPose {
  if (w <= 0.001) return base;
  return {
    ...base,
    torsoPitch: THREE.MathUtils.lerp(base.torsoPitch, upper.torsoPitch, w * 0.7),
    torsoYaw: THREE.MathUtils.lerp(base.torsoYaw, upper.torsoYaw, w * 0.75),
    headPitch: THREE.MathUtils.lerp(base.headPitch, upper.headPitch, w * 0.85),
    headYaw: THREE.MathUtils.lerp(base.headYaw, upper.headYaw, w * 0.85),
    leftArmX: THREE.MathUtils.lerp(base.leftArmX, upper.leftArmX, w),
    leftArmZ: THREE.MathUtils.lerp(base.leftArmZ, upper.leftArmZ, w),
    rightArmX: THREE.MathUtils.lerp(base.rightArmX, upper.rightArmX, w),
    rightArmZ: THREE.MathUtils.lerp(base.rightArmZ, upper.rightArmZ, w),
  };
}

export function beginRagdollRecoveryAnim(
  anim: HumanoidAnimState,
  fromPitch = Math.PI * 0.44,
): void {
  anim.prevClip = anim.baseClip;
  anim.baseClip = 'ragdoll_recover';
  anim.blendT = 0;
  anim.blendDuration = 0.25;
  anim.timeInState = 0;
  anim.recoverBlend = 1;
  anim.recoverStartPitch = fromPitch;
}

export function stepHumanoidAnim(
  rig: HumanoidRig,
  anim: HumanoidAnimState,
  mode: HumanoidAnimMode,
  opts: RigidPoseOptions = {},
): void {
  const dt = opts.dt ?? 0.016;
  const phase = opts.phase ?? anim.cyclePhase;
  const snap = Boolean(opts.snap);

  if (mode !== anim.baseClip) {
    if (snap) {
      anim.prevClip = mode;
      anim.baseClip = mode;
      anim.blendT = 1;
      anim.timeInState = 0;
    } else {
      anim.prevClip = anim.baseClip;
      anim.baseClip = mode;
      anim.blendT = 0;
      anim.blendDuration = opts.blendDuration ?? getDefaultBlendDuration(anim.prevClip, mode);
      anim.timeInState = 0;
    }
  }

  anim.timeInState += dt;
  anim.cyclePhase = phase;
  if (anim.blendT < 1) {
    anim.blendT = snap
      ? 1
      : Math.min(1, anim.blendT + dt / Math.max(0.04, anim.blendDuration));
  }

  if (anim.recoverBlend > 0) {
    anim.recoverBlend = snap ? 0 : Math.max(0, anim.recoverBlend - dt / 0.55);
  }

  let targetPose = evalClipPose(anim.baseClip, rig.torsoBaseY, phase, anim.timeInState, opts);
  if (anim.blendT < 1 && anim.prevClip !== anim.baseClip) {
    const prevPose = evalClipPose(anim.prevClip, rig.torsoBaseY, phase, anim.timeInState, opts);
    targetPose = lerpJointPose(prevPose, targetPose, anim.blendT);
  }

  const targetUpperMode = opts.upperMode ?? null;
  const desiredUpperW = targetUpperMode ? opts.upperWeight ?? 1.0 : 0;
  if (targetUpperMode) {
    anim.upperClip = targetUpperMode;
  }
  anim.upperWeight = snap
    ? desiredUpperW
    : THREE.MathUtils.damp(anim.upperWeight, desiredUpperW, 14, Math.max(0.001, dt));
  if (anim.upperWeight < 0.01 && !targetUpperMode) {
    anim.upperClip = null;
  }
  if (anim.upperClip && anim.upperWeight > 0.01) {
    const upperPose = evalClipPose(anim.upperClip, rig.torsoBaseY, phase, anim.timeInState, opts);
    targetPose = overlayUpperBody(targetPose, upperPose, anim.upperWeight);
  }

  if (anim.recoverBlend > 0) {
    const r = anim.recoverBlend * anim.recoverBlend;
    targetPose.rootPitch = anim.recoverStartPitch * r;
  }

  const jointDamp = snap || dt <= 0 ? 999 : 22;
  const dampVal = (cur: number, dst: number) =>
    jointDamp >= 999 ? dst : THREE.MathUtils.damp(cur, dst, jointDamp, dt);

  anim.cur.torsoYOffset = dampVal(anim.cur.torsoYOffset, targetPose.torsoYOffset);
  anim.cur.torsoScaleX = dampVal(anim.cur.torsoScaleX, targetPose.torsoScaleX);
  anim.cur.torsoScaleY = dampVal(anim.cur.torsoScaleY, targetPose.torsoScaleY);
  anim.cur.torsoScaleZ = dampVal(anim.cur.torsoScaleZ, targetPose.torsoScaleZ);
  anim.cur.torsoPitch = dampVal(anim.cur.torsoPitch, targetPose.torsoPitch);
  anim.cur.torsoYaw = dampVal(anim.cur.torsoYaw, targetPose.torsoYaw);
  anim.cur.torsoRoll = dampVal(anim.cur.torsoRoll, targetPose.torsoRoll);
  anim.cur.headPitch = dampVal(anim.cur.headPitch, targetPose.headPitch);
  anim.cur.headYaw = dampVal(anim.cur.headYaw, targetPose.headYaw);
  anim.cur.leftLegX = dampVal(anim.cur.leftLegX, targetPose.leftLegX);
  anim.cur.leftLegZ = dampVal(anim.cur.leftLegZ, targetPose.leftLegZ);
  anim.cur.rightLegX = dampVal(anim.cur.rightLegX, targetPose.rightLegX);
  anim.cur.rightLegZ = dampVal(anim.cur.rightLegZ, targetPose.rightLegZ);
  anim.cur.leftArmX = dampVal(anim.cur.leftArmX, targetPose.leftArmX);
  anim.cur.leftArmZ = dampVal(anim.cur.leftArmZ, targetPose.leftArmZ);
  anim.cur.rightArmX = dampVal(anim.cur.rightArmX, targetPose.rightArmX);
  anim.cur.rightArmZ = dampVal(anim.cur.rightArmZ, targetPose.rightArmZ);
  anim.cur.rootPitch = dampVal(anim.cur.rootPitch, targetPose.rootPitch);

  const c = anim.cur;
  const hipY = rig.torsoBaseY + c.torsoYOffset;

  const isSeatedPose = anim.baseClip === 'seated' || anim.baseClip === 'cuffed_seated';
  rig.torso.scale.set(c.torsoScaleX, c.torsoScaleY, c.torsoScaleZ);
  rig.torso.position.y = hipY;
  rig.leftLeg.position.y = isSeatedPose || c.torsoScaleY < 0.98 ? hipY : rig.torsoBaseY;
  rig.rightLeg.position.y = isSeatedPose || c.torsoScaleY < 0.98 ? hipY : rig.torsoBaseY;

  rig.torso.rotation.set(c.torsoPitch, c.torsoYaw, c.torsoRoll);
  rig.head.rotation.set(c.headPitch, c.headYaw, 0);
  rig.leftLeg.rotation.set(c.leftLegX, 0, c.leftLegZ);
  rig.rightLeg.rotation.set(c.rightLegX, 0, c.rightLegZ);
  rig.leftArm.rotation.set(c.leftArmX, 0, c.leftArmZ);
  rig.rightArm.rotation.set(c.rightArmX, 0, c.rightArmZ);

  if (isSeatedPose) {
    rig.root.rotation.set(0, 0, 0);
  } else if (anim.recoverBlend > 0) {
    rig.root.rotation.x = c.rootPitch;
    rig.root.rotation.z = 0;
  }

  if (anim.baseClip === 'dead_flat' || isSeatedPose) {
    if (rig.muzzleFlash) rig.muzzleFlash.visible = false;
  }
}

/**
 * Backward-compatible rigid humanoid pose & transition wrapper backed by the
 * persistent joint crossfade cache.
 */
export function applyRigidHumanoidPose(
  rig: HumanoidRig,
  mode: HumanoidAnimMode,
  opts: RigidPoseOptions = {},
): void {
  let state = _rigAnimFallbackCache.get(rig);
  if (!state) {
    state = createHumanoidAnimState();
    _rigAnimFallbackCache.set(rig, state);
  }
  stepHumanoidAnim(rig, state, mode, opts);
}
