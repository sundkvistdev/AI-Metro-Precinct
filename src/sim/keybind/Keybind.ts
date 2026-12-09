import { KeybindTypes } from "@/src/sim/keybind/KeybindTypes.ts";
import type { KeybindActionId } from "@/src/assets/assetTypes.ts";
import { KeybindStore } from "@/src/sim/keybind/KeybindStore.ts";
import KeybindMeta = KeybindTypes.KeybindMeta;

export const KEYBIND_ACTIONS: KeybindMeta[] = [
	{ id: "toggleHud", label: "Toggle Sidebar / HUD", category: "Simulation", defaultCode: "KeyH" },
	{ id: "spawnCrime", label: "Trigger Foot Crime", category: "Simulation", defaultCode: "Space" },
	{ id: "spawnPursuit", label: "Trigger Vehicle Pursuit", category: "Simulation", defaultCode: "KeyP" },

	{ id: "cameraReset", label: "Reset Overview Camera", category: "Camera Mode", defaultCode: "Digit0" },
	{ id: "cameraOverview", label: "Overview Camera", category: "Camera Mode", defaultCode: "Digit1" },
	{ id: "cameraFreeFly", label: "Free Fly Camera", category: "Camera Mode", defaultCode: "Digit2" },
	{ id: "cameraFollow", label: "Follow Unit Camera", category: "Camera Mode", defaultCode: "Digit3" },
	{ id: "cameraLightbar", label: "Lightbar View Camera", category: "Camera Mode", defaultCode: "Digit4" },

	{ id: "camForward", label: "Pan / Move Forward", category: "Camera Movement", defaultCode: "KeyW" },
	{ id: "camBackward", label: "Pan / Move Backward", category: "Camera Movement", defaultCode: "KeyS" },
	{ id: "camLeft", label: "Pan / Strafe Left", category: "Camera Movement", defaultCode: "KeyA" },
	{ id: "camRight", label: "Pan / Strafe Right", category: "Camera Movement", defaultCode: "KeyD" },
	{ id: "camOrbitLeft", label: "Orbit / Yaw Left", category: "Camera Movement", defaultCode: "KeyQ" },
	{ id: "camOrbitRight", label: "Orbit / Yaw Right", category: "Camera Movement", defaultCode: "KeyE" },
	{ id: "camUp", label: "Move Altitude Up", category: "Camera Movement", defaultCode: "KeyR" },
	{ id: "camDown", label: "Move Altitude Down", category: "Camera Movement", defaultCode: "KeyF" },
	{ id: "camZoomIn", label: "Zoom In", category: "Camera Movement", defaultCode: "KeyZ" },
	{ id: "camZoomOut", label: "Zoom Out", category: "Camera Movement", defaultCode: "KeyX" },
];

export const DEFAULT_KEYBINDS: Record<KeybindActionId, string> = KEYBIND_ACTIONS.reduce(
	(acc, item) => {
		acc[item.id] = item.defaultCode;
		return acc;
	},
	{} as Record<KeybindActionId, string>,
);

const STORAGE_KEY = "metro_precinct_user_keybinds_v1";

export const keybindStore = new KeybindStore();
