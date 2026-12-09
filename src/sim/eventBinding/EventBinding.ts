import type { EventBindingDef, SimEventId } from "@/src/assets/assetTypes.ts";
import { EventBindingStore } from "@/src/sim/eventBinding/EventBindingStore.ts";
import { EventBindingTypes } from "@/src/sim/eventBinding/EventBindingTypes.ts";

export namespace EventBinding {
	import SimEventMeta = EventBindingTypes.SimEventMeta;

	export const SIM_EVENT_DEFINITIONS: SimEventMeta[] = [
		{ id: "weapon_fire_pistol", label: "Police Pistol Fire", category: "Combat", defaultAudioId: "gunshot_police" },
		{
			id: "weapon_fire_rifle",
			label: "SWAT / Officer Rifle Fire",
			category: "Combat",
			defaultAudioId: "gunshot_rifle",
		},
		{
			id: "weapon_fire_suspect",
			label: "Assailant Weapon Fire",
			category: "Combat",
			defaultAudioId: "gunshot_suspect",
		},
		{ id: "ped_impact", label: "Humanoid / Ragdoll Impact", category: "Collision", defaultAudioId: "ped_impact" },
		{ id: "vehicle_crash", label: "Vehicle Collision", category: "Collision", defaultAudioId: "vehicle_crash" },
		{ id: "dispatch_chirp", label: "Radio Dispatch Chirp", category: "Dispatch", defaultAudioId: "dispatch_chirp" },
		{ id: "siren_wail", label: "Siren: Wail", category: "Sirens", defaultAudioId: "siren_standard_wail" },
		{ id: "siren_yelp", label: "Siren: Yelp", category: "Sirens", defaultAudioId: "siren_aggressive_yelp" },
		{ id: "siren_phaser", label: "Siren: Phaser", category: "Sirens", defaultAudioId: "siren_phaser" },
		{ id: "siren_hilo", label: "Siren: Hi-Lo", category: "Sirens", defaultAudioId: "siren_hilo" },
	];

	export const DEFAULT_EVENT_BINDINGS: Record<SimEventId, EventBindingDef> =
		SIM_EVENT_DEFINITIONS.reduce((acc, item) => {
			acc[item.id] = { audioId: item.defaultAudioId, gainScale: 1, enabled: true };
			return acc;
		}, {} as Record<SimEventId, EventBindingDef>);

	export const eventBindingStore = new EventBindingStore();
}
