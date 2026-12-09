import type { KeybindActionId } from "@/src/assets/assetTypes.ts";
import { KeybindUtils } from "@/src/sim/keybind/KeybindUtils.ts";
import { DEFAULT_KEYBINDS } from "@/src/sim/keybind/Keybind.ts";
import { STORAGE_KEY } from "@/src/sim/hudLayout/HudLayout.ts";
import loadStoredOverrides = KeybindUtils.loadStoredOverrides;

export class KeybindStore {
	private packDefaults: Partial<Record<KeybindActionId, string>> = {};
	private userOverrides: Partial<Record<KeybindActionId, string>> = loadStoredOverrides();
	private listeners = new Set<() => void>();
	private snapshotCache: Record<KeybindActionId, string> = { ...DEFAULT_KEYBINDS };

	constructor() {
		this.rebuildCache();
	}

	public applyPackDefaults(packKeybinds?: Partial<Record<KeybindActionId, string>>): void {
		this.packDefaults = packKeybinds ? { ...packKeybinds } : {};
		this.emit();
	}

	public getCode(actionId: KeybindActionId): string {
		return this.snapshotCache[actionId] ?? DEFAULT_KEYBINDS[actionId];
	}

	public getAll = (): Record<KeybindActionId, string> => {
		return this.snapshotCache;
	};

	public getUserOverrides(): Partial<Record<KeybindActionId, string>> {
		return { ...this.userOverrides };
	}

	public setUserOverride(actionId: KeybindActionId, code: string): void {
		this.userOverrides[actionId] = code;
		try {
			window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.userOverrides));
		} catch {
			// ignore storage errors
		}
		this.emit();
	}

	public clearUserOverride(actionId: KeybindActionId): void {
		delete this.userOverrides[actionId];
		try {
			window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.userOverrides));
		} catch {
			// ignore storage errors
		}
		this.emit();
	}

	public resetAllToDefaults(): void {
		this.userOverrides = {};
		try {
			window.localStorage.removeItem(STORAGE_KEY);
		} catch {
			// ignore storage errors
		}
		this.emit();
	}

	public matchesEvent(e: KeyboardEvent, actionId: KeybindActionId): boolean {
		const code = this.getCode(actionId);
		if (!code) return false;
		return e.code === code;
	}

	public isActionHeld(heldKeys: Set<string>, actionId: KeybindActionId): boolean {
		const code = this.getCode(actionId);
		if (code && heldKeys.has(code)) return true;
		// Allow arrow keys as ergonomic secondary fallback when movement uses default WASD
		if (actionId === "camForward" && code === "KeyW" && heldKeys.has("ArrowUp")) return true;
		if (actionId === "camBackward" && code === "KeyS" && heldKeys.has("ArrowDown")) return true;
		if (actionId === "camLeft" && code === "KeyA" && heldKeys.has("ArrowLeft")) return true;
		if (actionId === "camRight" && code === "KeyD" && heldKeys.has("ArrowRight")) return true;
		return false;
	}

	public subscribe = (fn: () => void): (() => void) => {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	};

	private rebuildCache(): void {
		this.snapshotCache = {
			...DEFAULT_KEYBINDS,
			...this.packDefaults,
			...this.userOverrides,
		};
	}

	private emit(): void {
		this.rebuildCache();
		for (const fn of this.listeners) fn();
	}
}
