import { HudLayoutTypes } from "@/src/sim/hudLayout/HudLayoutTypes.ts";
import { HudLayoutUtils } from "@/src/sim/hudLayout/HudLayoutUtils.ts";
import { STORAGE_KEY } from "@/src/sim/hudLayout/HudLayout.ts";
import HudLayoutConfig = HudLayoutTypes.HudLayoutConfig;
import loadInitialLayout = HudLayoutUtils.loadInitialLayout;
import HudWidgetId = HudLayoutTypes.HudWidgetId;
import HudWidgetLayout = HudLayoutTypes.HudWidgetLayout;
import getDefaultHudLayout = HudLayoutUtils.getDefaultHudLayout;

export class HudLayoutStore {
	private config: HudLayoutConfig = loadInitialLayout();
	private listeners = new Set<() => void>();

	public getConfig(): HudLayoutConfig {
		return this.config;
	}

	public updateWidget(id: HudWidgetId, patch: Partial<HudWidgetLayout>): void {
		const cur = this.config.widgets[id];
		const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
		const vh = typeof window !== "undefined" ? window.innerHeight : 720;
		const minW = id === "minimap" ? 140 : 180;
		const minH = id === "minimap" ? 140 : 30;
		const next: HudWidgetLayout = {
			...cur,
			...patch,
		};
		next.w = Math.max(minW, Math.min(vw - 8, next.w));
		next.h = Math.max(minH, Math.min(vh - 8, next.h));
		next.x = Math.max(0, Math.min(vw - 64, next.x));
		next.y = Math.max(0, Math.min(vh - 28, next.y));
		this.config = {
			...this.config,
			widgets: {
				...this.config.widgets,
				[id]: next,
			},
		};
		this.emit();
	}

	public setEditMode(editMode: boolean): void {
		this.config = { ...this.config, editMode };
		this.emit();
	}

	public setHudOpacity(opacity: number): void {
		this.config = {
			...this.config,
			hudOpacity: Math.max(0.45, Math.min(1, opacity)),
		};
		this.emit();
	}

	public setCompactMode(compactMode: boolean): void {
		this.config = { ...this.config, compactMode };
		this.emit();
	}

	public reset(): void {
		this.config = getDefaultHudLayout();
		this.emit();
	}

	public subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private persist(): void {
		if (typeof window === "undefined") return;
		try {
			window.localStorage.setItem(
				STORAGE_KEY,
				JSON.stringify({ ...this.config, editMode: false }),
			);
		} catch {
			// Ignore storage quota issues
		}
	}

	private emit(): void {
		this.persist();
		for (const fn of this.listeners) fn();
	}
}
