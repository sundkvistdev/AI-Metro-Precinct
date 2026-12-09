import type { AudioVoiceQuality } from "@/src/assets/jsonAudioSynth.ts";
import type { BackupMode, DrivingMode, LightbarMode, SirenPattern, WeatherCondition } from "@/src/sim/types.ts";

export namespace SimEngineTypes {
	export interface PoliceSimInitialSettings {
		initialMapId?: string;
		audioEnabled?: boolean;
		audioVolume?: number;
		audioQuality?: AudioVoiceQuality;
		simSpeed?: 1 | 2;
		weather?: WeatherCondition;
		backupMode?: BackupMode;
		drivingMode?: DrivingMode;
		lightbarMode?: LightbarMode;
		activeLightbarId?: string;
		sirenPattern?: SirenPattern;
		trafficScale?: number;
		pedScale?: number;
		crimeProbability?: number;
		cowardiceLevel?: number;
		shadowsEnabled?: boolean;
		debrisObstacles?: boolean;
		renderScale?: 0.75 | 1 | 1.5;
		crashIntensity?: number;
		maxPhysicsParts?: number;
		experimentalComplexMeshes?: boolean;
	}
}
