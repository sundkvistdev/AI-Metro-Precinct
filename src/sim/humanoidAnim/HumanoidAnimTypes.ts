export namespace HumanoidAnimTypes {
	export type HumanoidAnimMode =
		| "idle"
		| "idle_look"
		| "walk"
		| "run"
		| "sprint"
		| "crouch_cover"
		| "seated"
		| "boarding"
		| "dismounting"
		| "aim_pistol"
		| "aim_rifle"
		| "reload"
		| "suppressed"
		| "jump"
		| "talk_gesture"
		| "wave"
		| "inspect_notepad"
		| "examine_ground"
		| "radio_call"
		| "treat_injured"
		| "panic_cower"
		| "ragdoll_recover"
		| "dead_flat"
		| "arrest_cuff"
		| "cuffed_idle"
		| "cuffed_walk"
		| "cuffed_seated"
		| "surrender_hands"
		| "investigate_sweep"
		| "search_scan"
		| "melee_strike";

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
}
