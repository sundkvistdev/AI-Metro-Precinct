import type * as THREE from "three";
import type { EngineConfigAsset, EventBindingDef, SimEventId } from "@/src/assets/assetTypes.ts";
import { EventBinding } from "@/src/sim/eventBinding/EventBinding.ts";
import type { JsonAudioSynth } from "@/src/assets/jsonAudioSynth.ts";
import { useSyncExternalStore } from "react";

export namespace EventBindingUtils {
	import DEFAULT_EVENT_BINDINGS = EventBinding.DEFAULT_EVENT_BINDINGS;
	import eventBindingStore = EventBinding.eventBindingStore;

	export function resolveEventAudio(
		eventId: SimEventId,
		config?: EngineConfigAsset | null,
	): EventBindingDef {
		const pack = config?.eventBindings?.[eventId];
		const def = DEFAULT_EVENT_BINDINGS[eventId];
		return {
			audioId: pack?.audioId ?? def.audioId,
			gainScale: pack?.gainScale ?? def.gainScale ?? 1,
			enabled: pack?.enabled ?? def.enabled ?? true,
		};
	}

	export function playBoundAudioEvent(
		audio: JsonAudioSynth | null | undefined,
		config: EngineConfigAsset | null | undefined,
		eventId: SimEventId,
		worldPos?: THREE.Vector3,
	): void {
		if (!audio) return;
		const binding = resolveEventAudio(eventId, config);
		if (binding.enabled === false || !binding.audioId) return;
		audio.playAssetAt(binding.audioId, worldPos, binding.gainScale);
	}

	export function useEventBindings(): Partial<Record<SimEventId, EventBindingDef>> {
		return useSyncExternalStore(
			eventBindingStore.subscribe,
			eventBindingStore.getAll,
			eventBindingStore.getAll,
		);
	}
}
