export namespace HudLayoutTypes {
	export type HudWidgetId = "topBar" | "sidebarDock" | "cameraBar" | "minimap";

	export interface HudWidgetLayout {
		visible: boolean;
		x: number;
		y: number;
		w: number;
		h: number;
	}

	export interface HudLayoutConfig {
		editMode: boolean;
		hudOpacity: number;
		compactMode: boolean;
		widgets: Record<HudWidgetId, HudWidgetLayout>;
	}
}
