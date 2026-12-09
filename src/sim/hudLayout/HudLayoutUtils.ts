import { useEffect, useState } from "react";
import { HudLayoutTypes } from "@/src/sim/hudLayout/HudLayoutTypes.ts";
import { hudLayoutStore, STORAGE_KEY } from "@/src/sim/hudLayout/HudLayout.ts";

export namespace HudLayoutUtils {
	import HudLayoutConfig = HudLayoutTypes.HudLayoutConfig;
	import HudWidgetId = HudLayoutTypes.HudWidgetId;
	import HudWidgetLayout = HudLayoutTypes.HudWidgetLayout;

	export function getDefaultHudLayout(): HudLayoutConfig {
		const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
		const vh = typeof window !== "undefined" ? window.innerHeight : 720;
		const miniSize = Math.min(220, Math.max(168, Math.round(Math.min(vw, vh) * 0.25)));
		return {
			editMode: false,
			hudOpacity: 0.94,
			compactMode: false,
			widgets: {
				topBar: {
					visible: true,
					x: 6,
					y: 6,
					w: Math.max(480, vw - 12),
					h: 36,
				},
				sidebarDock: {
					visible: true,
					x: 6,
					y: 48,
					w: 356,
					h: Math.max(360, vh - 110),
				},
				cameraBar: {
					visible: true,
					x: Math.max(8, Math.round((vw - 640) / 2)),
					y: Math.max(8, vh - 46),
					w: Math.min(640, vw - 16),
					h: 38,
				},
				minimap: {
					visible: true,
					x: Math.max(8, vw - miniSize - 10),
					y: Math.max(50, vh - miniSize - 10),
					w: miniSize,
					h: miniSize,
				},
			},
		};
	}

	export function loadInitialLayout(): HudLayoutConfig {
		const def = getDefaultHudLayout();
		if (typeof window === "undefined") return def;
		try {
			const raw = window.localStorage.getItem(STORAGE_KEY);
			if (!raw) return def;
			const parsed = JSON.parse(raw) as Partial<HudLayoutConfig>;
			const vw = window.innerWidth;
			const vh = window.innerHeight;
			const mergeWidget = (id: HudWidgetId): HudWidgetLayout => {
				const base = def.widgets[id];
				const item = parsed.widgets?.[id];
				if (!item) return base;
				const minW = id === "minimap" ? 140 : 180;
				const minH = id === "minimap" ? 140 : 30;
				const w = Math.max(minW, Math.min(vw - 8, Number(item.w) || base.w));
				const h = Math.max(minH, Math.min(vh - 8, Number(item.h) || base.h));
				const x = Math.max(0, Math.min(vw - 80, Number(item.x) ?? base.x));
				const y = Math.max(0, Math.min(vh - 30, Number(item.y) ?? base.y));
				return {
					visible: item.visible ?? base.visible,
					x,
					y,
					w,
					h,
				};
			};
			return {
				editMode: false,
				hudOpacity:
					typeof parsed.hudOpacity === "number"
						? Math.max(0.45, Math.min(1, parsed.hudOpacity))
						: def.hudOpacity,
				compactMode: Boolean(parsed.compactMode),
				widgets: {
					topBar: mergeWidget("topBar"),
					sidebarDock: mergeWidget("sidebarDock"),
					cameraBar: mergeWidget("cameraBar"),
					minimap: mergeWidget("minimap"),
				},
			};
		} catch {
			return def;
		}
	}

	export function useHudLayout(): HudLayoutConfig {
		const [state, setState] = useState<HudLayoutConfig>(() =>
			hudLayoutStore.getConfig(),
		);
		useEffect(() => hudLayoutStore.subscribe(() => setState(hudLayoutStore.getConfig())), []);
		return state;
	}
}
