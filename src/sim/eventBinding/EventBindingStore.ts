import type { EventBindingDef, SimEventId } from "@/src/assets/assetTypes.ts";
import { EventBinding } from "@/src/sim/eventBinding/EventBinding.ts";
import DEFAULT_EVENT_BINDINGS = EventBinding.DEFAULT_EVENT_BINDINGS;

export class EventBindingStore {
	private packDefaults: Partial<Record<SimEventId, EventBindingDef>> = {};
	private cache: Partial<Record<SimEventId, EventBindingDef>> = { ...DEFAULT_EVENT_BINDINGS };
	private listeners = new Set<() => void>();

	constructor() {
		this.rebuild();
	}

	public applyPackDefaults(bindings?: Partial<Record<SimEventId, EventBindingDef>>): void {
		this.packDefaults = bindings ? { ...bindings } : {};
		this.emit();
	}

	public getAll = (): Partial<Record<SimEventId, EventBindingDef>> => {
		return this.cache;
	};

	public subscribe = (fn: () => void): (() => void) => {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	};

	private rebuild(): void {
		const next: Partial<Record<SimEventId, EventBindingDef>> = { ...DEFAULT_EVENT_BINDINGS };
		for (const id of Object.keys(DEFAULT_EVENT_BINDINGS) as SimEventId[]) {
			const base = DEFAULT_EVENT_BINDINGS[id];
			const pack = this.packDefaults[id];
			next[id] = {
				audioId: pack?.audioId ?? base.audioId,
				gainScale: pack?.gainScale ?? base.gainScale ?? 1,
				enabled: pack?.enabled ?? base.enabled ?? true,
			};
		}
		this.cache = next;
	}

	private emit(): void {
		this.rebuild();
		for (const fn of this.listeners) fn();
	}
}
