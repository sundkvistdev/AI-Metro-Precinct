export namespace KeybindUtils {
	export function loadStoredOverrides(): Partial<Record<KeybindActionId, string>> {
		try {
			const raw = window.localStorage.getItem(STORAGE_KEY);
			if (!raw) return {};
			const parsed = JSON.parse(raw) as unknown;
			if (!parsed || typeof parsed !== "object") return {};
			const clean: Partial<Record<KeybindActionId, string>> = {};
			for (const [k, v] of Object.entries(parsed)) {
				if (typeof v === "string" && v.trim() && k in DEFAULT_KEYBINDS) {
					clean[k as KeybindActionId] = v.trim();
				}
			}
			return clean;
		} catch {
			return {};
		}
	}

	export function formatKeyCode(code: string): string {
		if (!code) return "Unbound";
		if (code.startsWith("Key")) return code.slice(3).toUpperCase();
		if (code.startsWith("Digit")) return code.slice(5);
		if (code.startsWith("Numpad")) return `Num ${code.slice(6)}`;
		if (code === "Space") return "Space";
		if (code.startsWith("Arrow")) return code.slice(5);
		return code;
	}

	export function useKeybinds(): Record<KeybindActionId, string> {
		return useSyncExternalStore(keybindStore.subscribe, keybindStore.getAll, keybindStore.getAll);
	}
}
