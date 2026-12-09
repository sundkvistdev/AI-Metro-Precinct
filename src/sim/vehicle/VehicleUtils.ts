import * as THREE from "three";
import { VehicleTypes } from "@/src/sim/vehicle/VehicleTypes.ts";
import type { PoliceLiveryId, PoliceVehicleKind } from "@/src/sim/types.ts";
import type { TextureRegistry } from "@/src/assets/textureRegistry.ts";
import type { BuiltJsonModel, BuiltSeatRef } from "@/src/assets/jsonModelBuilder.ts";
import { buildJsonModel, buildMagentaCubeModel } from "@/src/assets/jsonModelBuilder.ts";
import type { AssetIssue, LoadedJsonAssets } from "@/src/assets/assetTypes.ts";

export namespace VehicleUtils {
	import HumanoidRig = VehicleTypes.HumanoidRig;
	import PoliceLiverySpec = VehicleTypes.PoliceLiverySpec;
	import VehiclesConfig = VehicleTypes.VehiclesConfig;
	import DetachablePartRef = VehicleTypes.DetachablePartRef;
	import PoliceCruiserRig = VehicleTypes.PoliceCruiserRig;
	import CivilianCarRig = VehicleTypes.CivilianCarRig;
	import VehicleDynState = VehicleTypes.VehicleDynState;
	import VehicleDriveCommand = VehicleTypes.VehicleDriveCommand;

	export function syncHumanoidArsenalVisuals(
		rig: HumanoidRig,
		arsenal: "unarmed" | "knife" | "bat" | "pistol" | "rifle" = "pistol",
		custodyState = "free",
	): void {
		const cuffedOrDone =
			custodyState === "cuffed" ||
			custodyState === "in_cruiser" ||
			custodyState === "booked";
		const showFirearm = !cuffedOrDone && (arsenal === "pistol" || arsenal === "rifle");
		for (const gm of rig.gunMeshes) {
			gm.visible = showFirearm;
			if (gm.name === "gun_barrel") {
				if (arsenal === "rifle") {
					gm.scale.set(1.15, 1.55, 1.45);
				} else {
					gm.scale.set(1, 1, 1);
				}
			}
		}
		if (!showFirearm && rig.muzzleFlash) {
			rig.muzzleFlash.visible = false;
		}
		if (rig.knifeMesh) {
			rig.knifeMesh.visible = !cuffedOrDone && arsenal === "knife";
		}
		if (rig.batMesh) {
			rig.batMesh.visible = !cuffedOrDone && arsenal === "bat";
		}
		if (rig.handcuffVisual) {
			rig.handcuffVisual.visible = custodyState === "cuffed" || custodyState === "in_cruiser";
		}
	}

	const liveryTexCache = new Map<string, THREE.CanvasTexture>();
	const sharedGeoCache = new Map<string, THREE.BufferGeometry>();
	const sharedMatCache = new Map<string, THREE.Material>();

	export function getCachedGeo(key: string, createFn: () => THREE.BufferGeometry): THREE.BufferGeometry {
		let g = sharedGeoCache.get(key);
		if (!g) {
			g = createFn();
			g.userData.sharedGeo = true;
			sharedGeoCache.set(key, g);
		}
		return g;
	}

	export function getCachedMat<T extends THREE.Material>(key: string, createFn: () => T): T {
		let m = sharedMatCache.get(key) as T | undefined;
		if (!m) {
			m = createFn();
			m.userData.sharedMat = true;
			sharedMatCache.set(key, m);
		}
		return m;
	}

	export function disposeLiveryTextureCache(): void {
		for (const tex of liveryTexCache.values()) {
			tex.dispose();
		}
		liveryTexCache.clear();
		for (const [k, m] of sharedMatCache.entries()) {
			if (k.startsWith("texmat:") || k.startsWith("shadowmat:")) {
				m.dispose();
				sharedMatCache.delete(k);
			}
		}
	}

	export function makeHaloSprite(
		texture: THREE.Texture,
		colorHex: number,
		scaleX: number,
		scaleY: number,
		opacity: number,
	): THREE.Sprite {
		const mat = new THREE.SpriteMaterial({
			map: texture,
			color: colorHex,
			transparent: true,
			opacity,
			blending: THREE.AdditiveBlending,
			depthWrite: false,
			depthTest: true,
		});
		const sprite = new THREE.Sprite(mat);
		sprite.scale.set(scaleX, scaleY, 1);
		sprite.renderOrder = 6;
		return sprite;
	}

	export function unitCallsignNum(livery: PoliceLiverySpec, unitNum: number): string {
		if (unitNum === 6) return "301";
		if (unitNum === 7) return "401";
		return livery.callsignNum;
	}

	export function getLiveryStripeTexture(
		livery: PoliceLiverySpec,
		unitNum: number,
	): THREE.CanvasTexture {
		const callsign = unitCallsignNum(livery, unitNum);
		const key = `stripe:${livery.id}:${callsign}`;
		const existing = liveryTexCache.get(key);
		if (existing) return existing;

		const canvas = document.createElement("canvas");
		canvas.width = 512;
		canvas.height = 96;
		const ctx = canvas.getContext("2d")!;

		ctx.clearRect(0, 0, 512, 96);
		ctx.fillStyle = livery.stripeHex;
		ctx.fillRect(0, 30, 512, 34);
		ctx.fillStyle = livery.accentHex;
		ctx.fillRect(0, 20, 512, 8);
		ctx.fillRect(0, 66, 512, 6);

		for (let i = 0; i < 3; i++) {
			ctx.beginPath();
			const x = 356 + i * 30;
			ctx.moveTo(x, 8);
			ctx.lineTo(x + 18, 8);
			ctx.lineTo(x + 4, 88);
			ctx.lineTo(x - 14, 88);
			ctx.closePath();
			ctx.fill();
		}

		ctx.strokeStyle = "rgba(9, 13, 20, 0.9)";
		ctx.lineWidth = 4;
		ctx.font = "bold 24px sans-serif";
		ctx.textBaseline = "middle";
		const label = `${livery.agencyLabel} · ${callsign}`;
		ctx.strokeText(label, 22, 48);
		ctx.fillStyle = "#ffffff";
		ctx.fillText(label, 22, 48);

		const tex = new THREE.CanvasTexture(canvas);
		tex.colorSpace = THREE.SRGBColorSpace;
		liveryTexCache.set(key, tex);
		return tex;
	}

	export function getRoofCallsignTexture(
		livery: PoliceLiverySpec,
		unitNum: number,
	): THREE.CanvasTexture {
		const callsign = unitCallsignNum(livery, unitNum);
		const key = `roof:${livery.id}:${callsign}`;
		const existing = liveryTexCache.get(key);
		if (existing) return existing;

		const canvas = document.createElement("canvas");
		canvas.width = 256;
		canvas.height = 256;
		const ctx = canvas.getContext("2d")!;

		const secHex = parseInt(livery.secondaryPaint.replace("#", ""), 16);
		const darkPlate = secHex === 0x1e293b;
		ctx.fillStyle = darkPlate ? "#0f172a" : "#f8fafc";
		ctx.fillRect(0, 0, 256, 256);

		ctx.strokeStyle = livery.stripeHex;
		ctx.lineWidth = 14;
		ctx.strokeRect(12, 12, 232, 232);

		ctx.fillStyle = darkPlate ? "#f8fafc" : "#0f172a";
		ctx.font = "900 104px monospace";
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.fillText(callsign, 128, 116);

		ctx.fillStyle = livery.stripeHex;
		ctx.font = "bold 24px sans-serif";
		ctx.fillText(livery.agencyLabel, 128, 198);

		const tex = new THREE.CanvasTexture(canvas);
		tex.colorSpace = THREE.SRGBColorSpace;
		liveryTexCache.set(key, tex);
		return tex;
	}

	export function getRearChevronTexture(livery: PoliceLiverySpec): THREE.CanvasTexture {
		const key = `chevron:${livery.id}`;
		const existing = liveryTexCache.get(key);
		if (existing) return existing;

		const canvas = document.createElement("canvas");
		canvas.width = 256;
		canvas.height = 64;
		const ctx = canvas.getContext("2d")!;

		ctx.fillStyle = livery.chevronSecondary;
		ctx.fillRect(0, 0, 256, 64);

		ctx.fillStyle = livery.chevronPrimary;
		for (let x = -40; x < 300; x += 34) {
			ctx.beginPath();
			ctx.moveTo(x, 64);
			ctx.lineTo(x + 17, 64);
			ctx.lineTo(x + 36, 0);
			ctx.lineTo(x + 19, 0);
			ctx.closePath();
			ctx.fill();
		}

		ctx.fillStyle = "#0f172a";
		ctx.fillRect(74, 16, 108, 32);
		ctx.fillStyle = "#f8fafc";
		ctx.font = "bold 20px sans-serif";
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.fillText("POLICE", 128, 33);

		const tex = new THREE.CanvasTexture(canvas);
		tex.colorSpace = THREE.SRGBColorSpace;
		liveryTexCache.set(key, tex);
		return tex;
	}

	export function attachLiveryDecals(
		bodyGroup: THREE.Group,
		livery: PoliceLiverySpec,
		chassis: VehiclesConfig["chassis"][PoliceVehicleKind],
		unitNumber: number,
		textures: TextureRegistry,
	): void {
		const customStripeKey = `livery_${livery.id}_stripe`;
		const stripeTex =
			textures.byId[customStripeKey]
				? textures.byId[customStripeKey]
				: getLiveryStripeTexture(livery, unitNumber);
		const roofTex = getRoofCallsignTexture(livery, unitNumber);
		const chevronTex = getRearChevronTexture(livery);
		const callsign = unitCallsignNum(livery, unitNumber);

		const stripeMat = getCachedMat(`texmat:stripe:${livery.id}:${callsign}:${textures.byId[customStripeKey] ? "custom" : "gen"}`, () => new THREE.MeshStandardMaterial({
			map: stripeTex,
			transparent: true,
			alphaTest: 0.04,
			roughness: 0.34,
			metalness: 0.15,
			polygonOffset: true,
			polygonOffsetFactor: -1,
		}));

		const sideGeo = getCachedGeo(`plane:${chassis.stripeW}:${chassis.stripeH}`, () => new THREE.PlaneGeometry(chassis.stripeW, chassis.stripeH));
		const sideL = new THREE.Mesh(sideGeo, stripeMat);
		sideL.position.set(chassis.sideDecalX, chassis.sideDecalY, chassis.sideDecalZ);
		sideL.rotation.y = Math.PI / 2;

		const sideR = new THREE.Mesh(sideGeo, stripeMat);
		sideR.position.set(-chassis.sideDecalX, chassis.sideDecalY, chassis.sideDecalZ);
		sideR.rotation.y = -Math.PI / 2;

		const roofPlate = new THREE.Mesh(
			getCachedGeo("plane:1.18:0.95", () => new THREE.PlaneGeometry(1.18, 0.95)),
			getCachedMat(`texmat:roof:${livery.id}:${callsign}`, () => new THREE.MeshStandardMaterial({
				map: roofTex,
				roughness: 0.42,
				metalness: 0.08,
				polygonOffset: true,
				polygonOffsetFactor: -1,
			})),
		);
		roofPlate.rotation.x = -Math.PI / 2;
		roofPlate.position.set(0, chassis.roofPlateY, chassis.roofPlateZ);

		const rearPanel = new THREE.Mesh(
			getCachedGeo("plane:1.58:0.24", () => new THREE.PlaneGeometry(1.58, 0.24)),
			getCachedMat(`texmat:chevron:${livery.id}`, () => new THREE.MeshStandardMaterial({
				map: chevronTex,
				roughness: 0.36,
				metalness: 0.12,
				polygonOffset: true,
				polygonOffsetFactor: -1,
			})),
		);
		rearPanel.rotation.y = Math.PI;
		rearPanel.position.set(0, chassis.rearChevronY, chassis.rearChevronZ);

		bodyGroup.add(sideL, sideR, roofPlate, rearPanel);
	}

	export function collectCrashPartsFromBuilt(
		root: THREE.Group,
		built: BuiltJsonModel,
	): DetachablePartRef[] {
		const parts: DetachablePartRef[] = [];
		root.updateMatrixWorld(true);
		const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
		const wp = new THREE.Vector3();

		for (const cp of built.crashParts) {
			cp.object.getWorldPosition(wp).applyMatrix4(invRoot);
			parts.push({
				id: cp.id,
				object: cp.object,
				localOffset: wp.clone(),
				role: cp.spec.role,
				minStrikeSpeed: cp.spec.minStrikeSpeed,
				hp: cp.spec.health,
				maxHp: cp.spec.health,
				radius: cp.spec.radius ?? 0.45,
				detached: false,
				isWheel: cp.spec.isWheel ?? cp.spec.role === "wheel",
				isLightbar: cp.spec.isLightbar ?? cp.spec.role === "lightbar",
			});
		}
		return parts;
	}

	export function buildModelOrMagentaCube(
		modelKey: string,
		fallbackSize: [number, number, number],
		assets: LoadedJsonAssets,
		textures: TextureRegistry,
		colorOverrides?: Record<string, number>,
		textureOverrides?: Record<string, string>,
		onAssetIssue?: (issue: AssetIssue) => void,
	): BuiltJsonModel {
		const modelDef = assets.models[modelKey];
		if (!modelDef) {
			console.error(`[MISSING MODEL] "${modelKey}" not found; spawning magenta cube fallback.`);
			onAssetIssue?.({
				severity: "error",
				category: "model",
				id: modelKey,
				path: assets.manifest.models[modelKey] ?? modelKey,
				message: "Model missing from pack (magenta cube fallback rendered)",
			});
			return buildMagentaCubeModel(modelKey, fallbackSize);
		}

		return buildJsonModel(
			modelDef,
			textures.byId,
			colorOverrides,
			textureOverrides,
			textures.magentaFallback,
			(missingTexRef) => {
				console.error(
					`[MISSING MODEL TEXTURE] Model "${modelKey}" references missing texture "${missingTexRef}".`,
				);
				onAssetIssue?.({
					severity: "error",
					category: "texture",
					id: missingTexRef,
					path: `model:${modelKey}`,
					message: `Texture "${missingTexRef}" referenced by "${modelKey}" is missing (magenta texture fallback applied)`,
				});
			},
			assets.materials,
		);
	}

	export function createPoliceCruiser(
		unitNumber: number,
		vehicleKind: PoliceVehicleKind,
		liveryId: PoliceLiveryId,
		vehiclesConfig: VehiclesConfig,
		assets: LoadedJsonAssets,
		textures: TextureRegistry,
		isSoftwareGl: boolean,
		baseColorHex?: number,
		onAssetIssue?: (issue: AssetIssue) => void,
	): PoliceCruiserRig {
		const chassis = vehiclesConfig.chassis[vehicleKind] ?? vehiclesConfig.chassis["sedan"];
		const vehDef = Object.values(assets.vehicleDefs ?? {}).find(
			(v) => v.vehicleKind === vehicleKind || v.id === `police_${vehicleKind}`,
		);
		const livery =
			vehiclesConfig.liveries[liveryId] ?? Object.values(vehiclesConfig.liveries)[0];
		const initialBaseColor =
			baseColorHex ?? parseInt(livery.primaryPaint.replace("#", ""), 16);

		const built = buildModelOrMagentaCube(
			chassis.modelRef,
			[chassis.halfW * 2, chassis.obbHeight, chassis.halfL * 2],
			assets,
			textures,
			{
				black_paint: initialBaseColor,
				white_paint: initialBaseColor,
			},
			{
				door_decal: livery.doorTextureRef,
			},
			onAssetIssue,
		);
		const root = built.root;

		const doorDecalMat = built.materials["door_decal"] as THREE.MeshPhysicalMaterial | undefined;
		if (doorDecalMat) {
			doorDecalMat.transparent = true;
			doorDecalMat.alphaTest = 0.04;
			doorDecalMat.polygonOffset = true;
			doorDecalMat.polygonOffsetFactor = -2;
			doorDecalMat.needsUpdate = true;
		}

		const paintMatKeys = ["black_paint", "white_paint"];
		const setBaseColor = (colorHex: number): void => {
			for (const k of paintMatKeys) {
				const mat = built.materials[k] as THREE.MeshStandardMaterial | undefined;
				if (mat && mat.color) {
					mat.color.setHex(colorHex);
				}
			}
		};

		const bodyGroup = (built.tags["bodyGroup"]?.[0] as THREE.Group) ?? new THREE.Group();
		if (!built.isFallbackCube) {
			attachLiveryDecals(bodyGroup, livery, chassis, unitNumber, textures);
		}

		const cabinCrewGroup = (built.tags["cabinCrewGroup"]?.[0] as THREE.Group) ?? new THREE.Group();
		const frontWheels = (built.tags["frontWheel"] ?? []) as THREE.Group[];
		const rearWheels = (built.tags["rearWheel"] ?? []) as THREE.Group[];
		const wheels = [...frontWheels, ...rearWheels];
		for (const w of wheels) {
			w.rotation.order = "YXZ";
			w.userData.bentAmount = 0;
		}

		const headY =
			vehicleKind === "apc"
				? 1.06
				: vehicleKind === "suv" || vehicleKind === "van"
					? 0.9
					: 0.78;
		const headZ =
			vehicleKind === "apc"
				? 2.58
				: vehicleKind === "van"
					? 2.52
					: vehicleKind === "suv"
						? 2.41
						: 2.38;

		const headlightLeftMesh = root.getObjectByName("headlight_l") as THREE.Mesh | undefined;
		const headlightRightMesh = root.getObjectByName("headlight_r") as THREE.Mesh | undefined;
		const taillightLeftMesh = root.getObjectByName("taillight_l") as THREE.Mesh | undefined;
		const taillightRightMesh = root.getObjectByName("taillight_r") as THREE.Mesh | undefined;

		const headlightLeftMat = headlightLeftMesh
			? (headlightLeftMesh.material as THREE.MeshStandardMaterial).clone()
			: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xe2e8f0, emissiveIntensity: 1.5 });
		const headlightRightMat = headlightRightMesh
			? (headlightRightMesh.material as THREE.MeshStandardMaterial).clone()
			: headlightLeftMat.clone();
		const taillightLeftMat = taillightLeftMesh
			? (taillightLeftMesh.material as THREE.MeshStandardMaterial).clone()
			: new THREE.MeshStandardMaterial({ color: 0xb91c1c, emissive: 0xef4444, emissiveIntensity: 1.4 });
		const taillightRightMat = taillightRightMesh
			? (taillightRightMesh.material as THREE.MeshStandardMaterial).clone()
			: taillightLeftMat.clone();

		if (headlightLeftMesh) headlightLeftMesh.material = headlightLeftMat;
		if (headlightRightMesh) headlightRightMesh.material = headlightRightMat;
		if (taillightLeftMesh) taillightLeftMesh.material = taillightLeftMat;
		if (taillightRightMesh) taillightRightMesh.material = taillightRightMat;

		const haloHeadLeft = makeHaloSprite(textures.lightHalo, 0xfef3c7, 0.9, 0.75, 0.35);
		haloHeadLeft.position.set(0.68, headY - 0.12, headZ);
		const haloHeadRight = makeHaloSprite(textures.lightHalo, 0xfef3c7, 0.9, 0.75, 0.35);
		haloHeadRight.position.set(-0.68, headY - 0.12, headZ);
		bodyGroup.add(haloHeadLeft, haloHeadRight);

		const shadowGeo = getCachedGeo(`shadow:${chassis.shadowSize[0]}:${chassis.shadowSize[1]}`, () => {
			const g = new THREE.PlaneGeometry(chassis.shadowSize[0], chassis.shadowSize[1]);
			g.rotateX(-Math.PI / 2);
			return g;
		});
		const shadowPlane = new THREE.Mesh(
			shadowGeo,
			getCachedMat("shadowmat:vehicle_0.68", () => new THREE.MeshBasicMaterial({
				map: textures.contactShadow,
				transparent: true,
				depthWrite: false,
				opacity: 0.68,
			})),
		);
		shadowPlane.position.y = chassis.shadowY;
		root.add(shadowPlane);

		const trimMat = getCachedMat("lb:trim", () => new THREE.MeshStandardMaterial({
			color: 0x1e242d,
			roughness: 0.76,
			metalness: 0.25,
		}));
		const chromeMat = getCachedMat("lb:chrome", () => new THREE.MeshStandardMaterial({
			color: 0xd1d8e0,
			roughness: 0.22,
			metalness: 0.9,
		}));

		const [lbX, lbY, lbZ] = vehDef?.lightbarMount ?? chassis.lightbarPos;
		const lbGroup = new THREE.Group();
		lbGroup.name = "roof_lightbar";
		lbGroup.position.set(lbX, lbY, lbZ);
		bodyGroup.add(lbGroup);

		const standardShellGroup = new THREE.Group();
		standardShellGroup.name = "lightbar_standard_shell";
		lbGroup.add(standardShellGroup);

		const mountGeo = getCachedGeo("box:0.14:0.08:0.24", () => new THREE.BoxGeometry(0.14, 0.08, 0.24));
		const mountL = new THREE.Mesh(mountGeo, trimMat);
		mountL.position.set(0.54, -0.02, 0);
		const mountR = new THREE.Mesh(mountGeo, trimMat);
		mountR.position.set(-0.54, -0.02, 0);
		const basePlate = new THREE.Mesh(getCachedGeo("box:1.48:0.04:0.34", () => new THREE.BoxGeometry(1.48, 0.04, 0.34)), trimMat);
		basePlate.position.set(0, 0.03, 0);
		const centerHousing = new THREE.Mesh(getCachedGeo("box:0.28:0.13:0.34", () => new THREE.BoxGeometry(0.28, 0.13, 0.34)), trimMat);
		centerHousing.position.set(0, 0.1, 0);
		standardShellGroup.add(mountL, mountR, basePlate, centerHousing);

		const leftLensMat = new THREE.MeshPhysicalMaterial({
			color: 0xc8232c,
			emissive: 0x7f1d1d,
			emissiveIntensity: 0.18,
			roughness: 0.48,
			metalness: 0.04,
			transparent: true,
			opacity: 0.78,
			depthWrite: false,
			clearcoat: 0.55,
			clearcoatRoughness: 0.35,
		});
		const rightLensMat = new THREE.MeshPhysicalMaterial({
			color: 0x2558c9,
			emissive: 0x1e3a8a,
			emissiveIntensity: 0.18,
			roughness: 0.48,
			metalness: 0.04,
			transparent: true,
			opacity: 0.78,
			depthWrite: false,
			clearcoat: 0.55,
			clearcoatRoughness: 0.35,
		});
		const centerLensMat = getCachedMat("lb:centerLens", () => new THREE.MeshPhysicalMaterial({
			color: 0xdbe3ec,
			roughness: 0.46,
			metalness: 0.02,
			transparent: true,
			opacity: 0.68,
			depthWrite: false,
			clearcoat: 0.5,
			clearcoatRoughness: 0.35,
		}));

		const domeSideGeo = getCachedGeo("box:0.58:0.14:0.32", () => new THREE.BoxGeometry(0.58, 0.14, 0.32));
		const leftDome = new THREE.Mesh(domeSideGeo, leftLensMat);
		leftDome.position.set(0.45, 0.11, 0);
		leftDome.renderOrder = 3;
		const rightDome = new THREE.Mesh(domeSideGeo, rightLensMat);
		rightDome.position.set(-0.45, 0.11, 0);
		rightDome.renderOrder = 3;
		const centerDome = new THREE.Mesh(getCachedGeo("box:0.28:0.14:0.32", () => new THREE.BoxGeometry(0.28, 0.14, 0.32)), centerLensMat);
		centerDome.position.set(0, 0.11, 0);
		centerDome.renderOrder = 3;
		standardShellGroup.add(leftDome, rightDome, centerDome);

		const ledLeftPods: THREE.Mesh[] = [];
		const ledRightPods: THREE.Mesh[] = [];
		const ledCenterPods: THREE.Mesh[] = [];
		const ledPodGeo = getCachedGeo("box:0.14:0.065:0.24", () => new THREE.BoxGeometry(0.14, 0.065, 0.24));

		for (const offset of [0.28, 0.46, 0.64]) {
			const podL = new THREE.Mesh(
				ledPodGeo,
				new THREE.MeshStandardMaterial({
					color: 0xff2222,
					emissive: 0xff1a1a,
					emissiveIntensity: 0.2,
					roughness: 0.25,
				}),
			);
			podL.position.set(offset, 0.105, 0);
			standardShellGroup.add(podL);
			ledLeftPods.push(podL);

			const podR = new THREE.Mesh(
				ledPodGeo,
				new THREE.MeshStandardMaterial({
					color: 0x2266ff,
					emissive: 0x1d70ff,
					emissiveIntensity: 0.2,
					roughness: 0.25,
				}),
			);
			podR.position.set(-offset, 0.105, 0);
			standardShellGroup.add(podR);
			ledRightPods.push(podR);
		}

		const ledCenterPodGeo = getCachedGeo("box:0.1:0.06:0.24", () => new THREE.BoxGeometry(0.1, 0.06, 0.24));
		for (const offset of [-0.07, 0.07]) {
			const podC = new THREE.Mesh(
				ledCenterPodGeo,
				new THREE.MeshStandardMaterial({
					color: 0xf8fafc,
					emissive: 0xffffff,
					emissiveIntensity: 0.15,
					roughness: 0.25,
				}),
			);
			podC.position.set(offset, 0.105, 0);
			standardShellGroup.add(podC);
			ledCenterPods.push(podC);
		}

		const takedownGeo = getCachedGeo("box:0.11:0.052:0.045", () => new THREE.BoxGeometry(0.11, 0.052, 0.045));
		const takedownMeshes: THREE.Mesh[] = [];
		for (const offset of [0.14, -0.14]) {
			const td = new THREE.Mesh(
				takedownGeo,
				new THREE.MeshStandardMaterial({
					color: 0xf8fafc,
					emissive: 0xffffff,
					emissiveIntensity: 0.1,
					roughness: 0.2,
				}),
			);
			td.position.set(offset, 0.105, 0.165);
			lbGroup.add(td);
			takedownMeshes.push(td);
		}

		const alleyGeo = getCachedGeo("box:0.045:0.055:0.14", () => new THREE.BoxGeometry(0.045, 0.055, 0.14));
		const alleyMeshes: THREE.Mesh[] = [];
		for (const offset of [0.745, -0.745]) {
			const al = new THREE.Mesh(
				alleyGeo,
				new THREE.MeshStandardMaterial({
					color: 0xfef3c7,
					emissive: 0xffffff,
					emissiveIntensity: 0.08,
					roughness: 0.2,
				}),
			);
			al.position.set(offset, 0.105, 0);
			lbGroup.add(al);
			alleyMeshes.push(al);
		}

		const halogenGeo = getCachedGeo("sph:0.058:12:10", () => new THREE.SphereGeometry(0.058, 12, 10));
		const halogenLeftBulb = new THREE.Mesh(
			halogenGeo,
			new THREE.MeshStandardMaterial({ color: 0xff6b4a, emissive: 0xff2b1a, emissiveIntensity: 0.1 }),
		);
		halogenLeftBulb.position.set(0.45, 0.105, 0);

		const halogenRightBulb = new THREE.Mesh(
			halogenGeo,
			new THREE.MeshStandardMaterial({ color: 0x60a5fa, emissive: 0x2563eb, emissiveIntensity: 0.1 }),
		);
		halogenRightBulb.position.set(-0.45, 0.105, 0);

		const halogenCenterBulb = new THREE.Mesh(
			halogenGeo,
			new THREE.MeshStandardMaterial({ color: 0xfef3c7, emissive: 0xfbbf24, emissiveIntensity: 0.1 }),
		);
		halogenCenterBulb.position.set(0, 0.105, 0);
		standardShellGroup.add(halogenLeftBulb, halogenRightBulb, halogenCenterBulb);

		const rotatorDishGeo = getCachedGeo("rot_dish", () => new THREE.CylinderGeometry(0.058, 0.062, 0.092, 12, 1, true, 0, Math.PI));
		const rotatorBulbGeo = getCachedGeo("sph:0.026:8:8", () => new THREE.SphereGeometry(0.026, 8, 8));
		const rotatorBulbMat = getCachedMat("lb:rotatorBulb", () => new THREE.MeshBasicMaterial({ color: 0xfff7ed }));

		const buildRotator = (parent: THREE.Group, xPos: number, yPos = 0.105, zPos = 0): THREE.Group => {
			const rot = new THREE.Group();
			rot.position.set(xPos, yPos, zPos);

			const dish = new THREE.Mesh(rotatorDishGeo, chromeMat);
			dish.rotation.z = Math.PI / 2;
			dish.rotation.y = Math.PI / 2;
			rot.add(dish);

			const bulb = new THREE.Mesh(rotatorBulbGeo, rotatorBulbMat);
			bulb.position.z = 0.022;
			rot.add(bulb);

			parent.add(rot);
			return rot;
		};

		const rotatorLeft = buildRotator(standardShellGroup, 0.45);
		const rotatorRight = buildRotator(standardShellGroup, -0.45);
		const rotatorCenter = buildRotator(standardShellGroup, 0);

		// 4) Vector V-Pods + shared rear amber traffic advisor bar
		const vectorPodsGroup = new THREE.Group();
		vectorPodsGroup.name = "lightbar_vector_pods";
		vectorPodsGroup.visible = false;
		lbGroup.add(vectorPodsGroup);

		const vFrameGeo = getCachedGeo("box:0.76:0.04:0.12", () => new THREE.BoxGeometry(0.76, 0.04, 0.12));
		const vFrameL = new THREE.Mesh(vFrameGeo, trimMat);
		vFrameL.position.set(0.35, 0.03, 0.04);
		vFrameL.rotation.y = -0.34;
		const vFrameR = new THREE.Mesh(vFrameGeo, trimMat);
		vFrameR.position.set(-0.35, 0.03, 0.04);
		vFrameR.rotation.y = 0.34;
		vectorPodsGroup.add(vFrameL, vFrameR);

		const vectorPodConfigs: Array<{ x: number; z: number; color: number; emissive: number }> = [
			{ x: 0.66, z: -0.06, color: 0xc8232c, emissive: 0xff2020 },
			{ x: 0.34, z: 0.06, color: 0xc8232c, emissive: 0xff2828 },
			{ x: 0.0, z: 0.18, color: 0xf8fafc, emissive: 0xffffff },
			{ x: -0.34, z: 0.06, color: 0x2558c9, emissive: 0x2070ff },
			{ x: -0.66, z: -0.06, color: 0x2558c9, emissive: 0x2070ff },
		];
		const vectorPodHousingGeo = getCachedGeo("cyl:0.11:0.12:0.04:10", () => new THREE.CylinderGeometry(0.11, 0.12, 0.04, 10));
		const vectorDomeGeo = getCachedGeo("cyl:0.095:0.105:0.12:10", () => new THREE.CylinderGeometry(0.095, 0.105, 0.12, 10));
		const vectorBulbGeo = getCachedGeo("sph:0.06:10:8", () => new THREE.SphereGeometry(0.06, 10, 8));
		const vectorPodBulbs: THREE.Mesh[] = [];
		for (const cfg of vectorPodConfigs) {
			const podHousing = new THREE.Mesh(vectorPodHousingGeo, trimMat);
			podHousing.position.set(cfg.x, 0.06, cfg.z);
			const dome = new THREE.Mesh(
				vectorDomeGeo,
				getCachedMat(`lb:vecDome:${cfg.color}`, () => new THREE.MeshPhysicalMaterial({
					color: cfg.color,
					transparent: true,
					opacity: 0.72,
					depthWrite: false,
					clearcoat: 0.65,
				})),
			);
			dome.position.set(cfg.x, 0.13, cfg.z);
			dome.renderOrder = 3;
			const bulb = new THREE.Mesh(
				vectorBulbGeo,
				new THREE.MeshStandardMaterial({
					color: cfg.color,
					emissive: cfg.emissive,
					emissiveIntensity: 0.15,
				}),
			);
			bulb.position.set(cfg.x, 0.13, cfg.z);
			vectorPodsGroup.add(podHousing, dome, bulb);
			vectorPodBulbs.push(bulb);
		}

		const advisorBarGroup = new THREE.Group();
		advisorBarGroup.name = "lightbar_rear_advisor";
		lbGroup.add(advisorBarGroup);
		const advisorHousing = new THREE.Mesh(getCachedGeo("box:1.36:0.06:0.08", () => new THREE.BoxGeometry(1.36, 0.06, 0.08)), trimMat);
		advisorHousing.position.set(0, 0.055, -0.175);
		advisorBarGroup.add(advisorHousing);

		const trafficAdvisorGeo = getCachedGeo("box:0.13:0.045:0.03", () => new THREE.BoxGeometry(0.13, 0.045, 0.03));
		const trafficAdvisorBulbs: THREE.Mesh[] = [];
		for (let i = 0; i < 7; i++) {
			const ax = (i - 3) * 0.18;
			const isEnd = i === 0 || i === 6;
			const bulb = new THREE.Mesh(
				trafficAdvisorGeo,
				new THREE.MeshStandardMaterial({
					color: isEnd ? (i === 0 ? 0xef4444 : 0x3b82f6) : 0xf59e0b,
					emissive: isEnd ? (i === 0 ? 0xff2020 : 0x2070ff) : 0xf59e0b,
					emissiveIntensity: 0.08,
				}),
			);
			bulb.position.set(ax, 0.055, -0.22);
			advisorBarGroup.add(bulb);
			trafficAdvisorBulbs.push(bulb);
		}

		// 5) Mini Dual Beacon
		const miniBeaconGroup = new THREE.Group();
		miniBeaconGroup.name = "lightbar_mini_beacon";
		miniBeaconGroup.visible = false;
		lbGroup.add(miniBeaconGroup);

		const customEmittersGroup = new THREE.Group();
		customEmittersGroup.name = "lightbar_custom_emitters";
		customEmittersGroup.visible = false;
		lbGroup.add(customEmittersGroup);

		const miniBase = new THREE.Mesh(getCachedGeo("box:0.56:0.04:0.28", () => new THREE.BoxGeometry(0.56, 0.04, 0.28)), trimMat);
		miniBase.position.set(0, 0.03, 0);
		const miniCenterCap = new THREE.Mesh(getCachedGeo("box:0.12:0.11:0.24", () => new THREE.BoxGeometry(0.12, 0.11, 0.24)), chromeMat);
		miniCenterCap.position.set(0, 0.095, 0);
		miniBeaconGroup.add(miniBase, miniCenterCap);

		const miniBeaconLeftMat = leftLensMat.clone();
		const miniBeaconRightMat = rightLensMat.clone();
		const miniDomeGeo = getCachedGeo("cyl:0.095:0.105:0.14:12", () => new THREE.CylinderGeometry(0.095, 0.105, 0.14, 12));
		const miniDomeL = new THREE.Mesh(miniDomeGeo, miniBeaconLeftMat);
		miniDomeL.position.set(0.16, 0.11, 0);
		miniDomeL.renderOrder = 3;
		const miniDomeR = new THREE.Mesh(miniDomeGeo, miniBeaconRightMat);
		miniDomeR.position.set(-0.16, 0.11, 0);
		miniDomeR.renderOrder = 3;
		miniBeaconGroup.add(miniDomeL, miniDomeR);
		const miniRotatorLeft = buildRotator(miniBeaconGroup, 0.16, 0.105, 0);
		const miniRotatorRight = buildRotator(miniBeaconGroup, -0.16, 0.105, 0);

		// 6) Interior Visor Stealth Pods + Front Grille Strobes (mounted on bodyGroup)
		const visorPos =
			vehicleKind === "apc"
				? [0, 2.02, 1.04]
				: vehicleKind === "van"
					? [0, 1.98, 1.24]
					: vehicleKind === "suv"
						? [0, 1.72, 0.56]
						: [0, 1.37, 0.42];
		const visorStrobeGroup = new THREE.Group();
		visorStrobeGroup.name = "lightbar_visor_stealth";
		visorStrobeGroup.position.set(visorPos[0], visorPos[1], visorPos[2]);
		visorStrobeGroup.visible = false;
		bodyGroup.add(visorStrobeGroup);

		const visorBackGeo = getCachedGeo("box:0.42:0.065:0.08", () => new THREE.BoxGeometry(0.42, 0.065, 0.08));
		const visorBackL = new THREE.Mesh(visorBackGeo, trimMat);
		visorBackL.position.set(0.28, 0, -0.02);
		const visorBackR = new THREE.Mesh(visorBackGeo, trimMat);
		visorBackR.position.set(-0.28, 0, -0.02);
		visorStrobeGroup.add(visorBackL, visorBackR);

		const visorPodGeo = getCachedGeo("box:0.14:0.05:0.04", () => new THREE.BoxGeometry(0.14, 0.05, 0.04));
		const visorLeftPods: THREE.Mesh[] = [];
		const visorRightPods: THREE.Mesh[] = [];
		for (const offset of [0.18, 0.36]) {
			const vpL = new THREE.Mesh(
				visorPodGeo,
				new THREE.MeshStandardMaterial({ color: 0xff2222, emissive: 0xff1a1a, emissiveIntensity: 0.1 }),
			);
			vpL.position.set(offset, 0, 0.03);
			visorStrobeGroup.add(vpL);
			visorLeftPods.push(vpL);

			const vpR = new THREE.Mesh(
				visorPodGeo,
				new THREE.MeshStandardMaterial({ color: 0x2266ff, emissive: 0x1d70ff, emissiveIntensity: 0.1 }),
			);
			vpR.position.set(-offset, 0, 0.03);
			visorStrobeGroup.add(vpR);
			visorRightPods.push(vpR);
		}

		const grillePos =
			vehicleKind === "apc"
				? [0, 0.92, 2.61]
				: vehicleKind === "van"
					? [0, 0.78, 2.55]
					: vehicleKind === "suv"
						? [0, 0.78, 2.45]
						: [0, 0.65, 2.43];
		const grilleStrobeGroup = new THREE.Group();
		grilleStrobeGroup.name = "lightbar_grille_strobes";
		grilleStrobeGroup.position.set(grillePos[0], grillePos[1], grillePos[2]);
		grilleStrobeGroup.visible = false;
		bodyGroup.add(grilleStrobeGroup);

		const grilleGeo = getCachedGeo("box:0.16:0.055:0.04", () => new THREE.BoxGeometry(0.16, 0.055, 0.04));
		const grilleStrobeLeft = new THREE.Mesh(
			grilleGeo,
			new THREE.MeshStandardMaterial({ color: 0xff2222, emissive: 0xff2020, emissiveIntensity: 0.1 }),
		);
		grilleStrobeLeft.position.set(0.24, 0, 0);
		const grilleStrobeRight = new THREE.Mesh(
			grilleGeo,
			new THREE.MeshStandardMaterial({ color: 0x2266ff, emissive: 0x2070ff, emissiveIntensity: 0.1 }),
		);
		grilleStrobeRight.position.set(-0.24, 0, 0);
		grilleStrobeGroup.add(grilleStrobeLeft, grilleStrobeRight);

		const cookieGeo = getCachedGeo("cookie:13.5", () => new THREE.PlaneGeometry(13.5, 13.5).rotateX(-Math.PI / 2));
		const cookieLeft = new THREE.Mesh(
			cookieGeo,
			new THREE.MeshBasicMaterial({
				map: textures.lightCookieRotator,
				color: 0xff2828,
				transparent: true,
				opacity: 0.34,
				blending: THREE.AdditiveBlending,
				depthWrite: false,
			}),
		);
		cookieLeft.position.set(0.45, 0.055, lbZ);
		cookieLeft.visible = false;
		cookieLeft.renderOrder = 2;

		const cookieRight = new THREE.Mesh(
			cookieGeo,
			new THREE.MeshBasicMaterial({
				map: textures.lightCookieRotator,
				color: 0x2674ff,
				transparent: true,
				opacity: 0.34,
				blending: THREE.AdditiveBlending,
				depthWrite: false,
			}),
		);
		cookieRight.position.set(-0.45, 0.055, lbZ);
		cookieRight.visible = false;
		cookieRight.renderOrder = 2;
		root.add(cookieLeft, cookieRight);

		const rearDeckY =
			vehicleKind === "apc"
				? 2.15
				: vehicleKind === "van"
					? 2.02
					: vehicleKind === "suv"
						? 1.66
						: 1.18;
		const rearDeckZ =
			vehicleKind === "apc"
				? -2.51
				: vehicleKind === "van"
					? -2.42
					: vehicleKind === "suv"
						? -2.24
						: -1.16;
		const rearDeckGeo = getCachedGeo("box:0.24:0.055:0.06", () => new THREE.BoxGeometry(0.24, 0.055, 0.06));
		const rearDeckRed = new THREE.Mesh(
			rearDeckGeo,
			new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xff1111, emissiveIntensity: 0 }),
		);
		rearDeckRed.position.set(0.32, rearDeckY, rearDeckZ);
		const rearDeckBlue = new THREE.Mesh(
			rearDeckGeo,
			new THREE.MeshStandardMaterial({ color: 0x3b82f6, emissive: 0x1d6eff, emissiveIntensity: 0 }),
		);
		rearDeckBlue.position.set(-0.32, rearDeckY, rearDeckZ);
		bodyGroup.add(rearDeckRed, rearDeckBlue);

		const haloLeft = makeHaloSprite(textures.lightHalo, 0xff2b2b, 1.4, 1.0, 0);
		haloLeft.position.set(0.46, 0.14, 0);
		const haloRight = makeHaloSprite(textures.lightHalo, 0x2b7fff, 1.4, 1.0, 0);
		haloRight.position.set(-0.46, 0.14, 0);
		const haloCenter = makeHaloSprite(textures.lightHalo, 0xfef3c7, 0.95, 0.75, 0);
		haloCenter.position.set(0, 0.14, 0);
		lbGroup.add(haloLeft, haloRight, haloCenter);

		const haloVisorLeft = makeHaloSprite(textures.lightHalo, 0xff2b2b, 0.9, 0.65, 0);
		haloVisorLeft.position.set(0.28, 0, 0.1);
		const haloVisorRight = makeHaloSprite(textures.lightHalo, 0x2b7fff, 0.9, 0.65, 0);
		haloVisorRight.position.set(-0.28, 0, 0.1);
		visorStrobeGroup.add(haloVisorLeft, haloVisorRight);

		const haloRearLeft = makeHaloSprite(textures.lightHalo, 0xff2b2b, 0.7, 0.55, 0);
		haloRearLeft.position.set(0.32, rearDeckY, rearDeckZ - 0.08);
		const haloRearRight = makeHaloSprite(textures.lightHalo, 0x2b7fff, 0.7, 0.55, 0);
		haloRearRight.position.set(-0.32, rearDeckY, rearDeckZ - 0.08);
		bodyGroup.add(haloRearLeft, haloRearRight);

		const lightRange = isSoftwareGl ? 15 : 22;
		const pointLightState = {
			leftColor: 0xff2020,
			rightColor: 0x2070ff,
			range: lightRange,
			leftIntensity: 0,
			rightIntensity: 0,
			leftOffset: new THREE.Vector3(0.55, 0.42, 0),
			rightOffset: new THREE.Vector3(-0.55, 0.42, 0),
		};

		const clickableMesh = new THREE.Mesh(
			getCachedGeo(`hitbox:${chassis.hitboxSize[0]}:${chassis.hitboxSize[1]}:${chassis.hitboxSize[2]}`, () =>
				new THREE.BoxGeometry(
					chassis.hitboxSize[0],
					chassis.hitboxSize[1],
					chassis.hitboxSize[2],
				),
			),
			getCachedMat("lb:invisible", () => new THREE.MeshBasicMaterial({ visible: false })),
		);
		clickableMesh.position.y = chassis.hitboxY;
		clickableMesh.userData.unitId = vehiclesConfig.stationBays[unitNumber - 1]?.id ?? `unit-${unitNumber}`;
		root.add(clickableMesh);

		const detachableParts = collectCrashPartsFromBuilt(root, built);
		detachableParts.push({
			id: "roof_lightbar",
			object: lbGroup,
			localOffset: new THREE.Vector3(lbX, lbY, lbZ),
			role: "lightbar",
			minStrikeSpeed: 15.2,
			hp: 42,
			maxHp: 42,
			radius: 0.65,
			detached: false,
			isLightbar: true,
		});

		const mergedSeats: BuiltSeatRef[] = [...built.seats];
		if (vehDef?.seats && vehDef.seats.length > 0) {
			for (const sDef of vehDef.seats) {
				const existingIdx = mergedSeats.findIndex(
					(b) => b.spec.slotIndex === sDef.slotIndex || (b.spec.role === sDef.role && sDef.slotIndex < 2),
				);
				const offsetVec = new THREE.Vector3(...(sDef.localOffset ?? [0, 0.62, 0]));
				if (existingIdx >= 0) {
					const prev = mergedSeats[existingIdx];
					mergedSeats[existingIdx] = {
						...prev,
						localOffset: sDef.localOffset ? offsetVec : prev.localOffset,
						spec: {
							...prev.spec,
							...sDef,
							capabilities: sDef.capabilities ?? prev.spec.capabilities,
						},
					};
				} else {
					const anchor = new THREE.Object3D();
					anchor.name = `veh_seat_${sDef.slotIndex}_${sDef.role}`;
					anchor.position.copy(offsetVec);
					bodyGroup.add(anchor);
					mergedSeats.push({
						id: anchor.name,
						object: anchor,
						localOffset: offsetVec,
						spec: {
							...sDef,
							slotIndex: sDef.slotIndex,
							role: sDef.role,
							hingePartId: sDef.hingePartId,
							enterOffset: sDef.enterOffset ?? [sDef.slotIndex % 2 === 0 ? 1.5 : -1.5, 0, offsetVec.z],
							exitOffset: sDef.exitOffset ?? [sDef.slotIndex % 2 === 0 ? 1.45 : -1.45, 0, offsetVec.z],
							mountPoint: sDef.mountPoint ?? sDef.enterOffset,
							seatedPitch: sDef.seatedPitch ?? -1.48,
							capabilities: sDef.capabilities,
						},
					});
				}
			}
			mergedSeats.sort((a, b) => a.spec.slotIndex - b.spec.slotIndex);
		}

		return {
			root,
			bodyGroup,
			wheels,
			frontWheels,
			cabinCrewGroup,
			clickableMesh,
			detachableParts,
			hinges: built.hinges,
			seats: mergedSeats,
			setBaseColor,
			lightbar: {
				group: lbGroup,
				standardShellGroup,
				vectorPodsGroup,
				miniBeaconGroup,
				visorStrobeGroup,
				grilleStrobeGroup,
				advisorBarGroup,
				customEmittersGroup,
				customSignature: "",
				customEmitterMeshes: [],
				visorStealthActive: false,
				detached: false,
				headlightLeftDetached: false,
				headlightRightDetached: false,
				taillightLeftDetached: false,
				taillightRightDetached: false,
				pointLightState,
				cookieLeft,
				cookieRight,
				ledLeftPods,
				ledRightPods,
				ledCenterPods,
				takedownMeshes,
				alleyMeshes,
				halogenLeftBulb,
				halogenRightBulb,
				halogenCenterBulb,
				rotatorLeft,
				rotatorRight,
				rotatorCenter,
				vectorPodBulbs,
				trafficAdvisorBulbs,
				miniRotatorLeft,
				miniRotatorRight,
				miniBeaconLeftMat,
				miniBeaconRightMat,
				visorLeftPods,
				visorRightPods,
				grilleStrobeLeft,
				grilleStrobeRight,
				rearDeckRed,
				rearDeckBlue,
				leftLensMat,
				rightLensMat,
				headlightLeftMat,
				headlightRightMat,
				taillightLeftMat,
				taillightRightMat,
				haloLeft,
				haloRight,
				haloCenter,
				haloRearLeft,
				haloRearRight,
				haloHeadLeft,
				haloHeadRight,
				haloVisorLeft,
				haloVisorRight,
			},
		};
	}

	export function createCivilianCar(
		variant: string,
		colorHex: number,
		assets: LoadedJsonAssets,
		textures: TextureRegistry,
		onAssetIssue?: (issue: AssetIssue) => void,
	): CivilianCarRig {
		const shorthandMap: Record<string, string> = {
			sedan: "civilian_sedan",
			hatch: "civilian_hatch",
			taxi: "civilian_taxi",
			van: "civilian_van",
		};
		const modelKey = shorthandMap[variant] ?? variant;

		const overrides =
			variant === "taxi"
				? undefined
				: { paint: colorHex, black_paint: colorHex, white_paint: colorHex };
		const built = buildModelOrMagentaCube(
			modelKey,
			[1.85, 1.45, 4.4],
			assets,
			textures,
			overrides,
			undefined,
			onAssetIssue,
		);
		const root = built.root;

		const box = new THREE.Box3().setFromObject(root);
		const size = new THREE.Vector3();
		box.getSize(size);
		const shadowW = THREE.MathUtils.clamp((size.x || 1.9) * 1.18, 1.8, 4.2);
		const shadowL = THREE.MathUtils.clamp((size.z || 4.3) * 1.05, 3.2, 8.0);

		const shadowGeo = getCachedGeo(`shadow:civ:${shadowW.toFixed(2)}:${shadowL.toFixed(2)}`, () => {
			const g = new THREE.PlaneGeometry(shadowW, shadowL);
			g.rotateX(-Math.PI / 2);
			return g;
		});
		const shadowPlane = new THREE.Mesh(
			shadowGeo,
			getCachedMat("shadowmat:civ_0.55", () => new THREE.MeshBasicMaterial({
				map: textures.contactShadow,
				transparent: true,
				depthWrite: false,
				opacity: 0.55,
			})),
		);
		shadowPlane.position.y = 0.025;
		root.add(shadowPlane);

		const bodyGroup = (built.tags["bodyGroup"]?.[0] as THREE.Group) ?? new THREE.Group();
		const taggedWheels = built.tags["wheel"] ?? [];
		const taggedFront = built.tags["frontWheel"] ?? [];
		const frontRear = [
			...taggedFront,
			...(built.tags["rearWheel"] ?? []),
		];
		const wheels = (taggedWheels.length > 0 ? taggedWheels : frontRear) as THREE.Group[];
		for (const w of wheels) {
			w.rotation.order = "YXZ";
			w.userData.bentAmount = 0;
		}
		const frontWheels = (
			taggedFront.length > 0 ? taggedFront : wheels.filter((w) => w.position.z > 0.3)
		) as THREE.Group[];
		const detachableParts = collectCrashPartsFromBuilt(root, built);

		return {
			root,
			bodyGroup,
			wheels,
			frontWheels,
			detachableParts,
			hinges: built.hinges,
			seats: built.seats,
		};
	}

	export function createHumanoid(
		role: "officer" | "heavy_officer" | "suspect" | "pedestrian",
		assets: LoadedJsonAssets,
		textures: TextureRegistry,
		shirtHex?: number,
		onAssetIssue?: (issue: AssetIssue) => void,
		modelKeyOverride?: string,
	): HumanoidRig {
		const modelKey =
			modelKeyOverride ??
			(role === "heavy_officer"
				? "heavy_officer_humanoid"
				: role === "officer"
					? "officer_humanoid"
					: role === "suspect"
						? "suspect_humanoid"
						: "pedestrian_humanoid");

		const overrides =
			role === "pedestrian" && shirtHex !== undefined ? { shirt: shirtHex } : undefined;
		const built = buildModelOrMagentaCube(
			modelKey,
			[0.65, 1.75, 0.45],
			assets,
			textures,
			overrides,
			undefined,
			onAssetIssue,
		);
		const root = built.root;

		const shadowPlane = new THREE.Mesh(
			getCachedGeo("shadow:ped:0.95", () => new THREE.PlaneGeometry(0.95, 0.95).rotateX(-Math.PI / 2)),
			getCachedMat("shadowmat:ped_0.5", () => new THREE.MeshBasicMaterial({
				map: textures.contactShadow,
				transparent: true,
				depthWrite: false,
				opacity: 0.5,
			})),
		);
		shadowPlane.position.y = 0.03;
		root.add(shadowPlane);

		let threatRing: THREE.Mesh | null = null;
		if (role === "suspect") {
			threatRing = new THREE.Mesh(
				getCachedGeo("ring:threat:0.9:1.25", () => new THREE.RingGeometry(0.9, 1.25, 28).rotateX(-Math.PI / 2)),
				getCachedMat("mat:threatRing", () => new THREE.MeshBasicMaterial({
					color: 0xef4444,
					transparent: true,
					opacity: 0.85,
					side: THREE.DoubleSide,
				})),
			);
			threatRing.position.y = 0.06;
			root.add(threatRing);
		}

		const torso = (built.tags["torso"]?.[0] as THREE.Group) ?? new THREE.Group();
		const leftLeg = (built.tags["leftLeg"]?.[0] as THREE.Group) ?? new THREE.Group();
		const rightLeg = (built.tags["rightLeg"]?.[0] as THREE.Group) ?? new THREE.Group();
		const leftArm = (built.tags["leftArm"]?.[0] as THREE.Group) ?? new THREE.Group();
		const rightArm = (built.tags["rightArm"]?.[0] as THREE.Group) ?? new THREE.Group();
		const head = (built.tags["head"]?.[0] as THREE.Group) ?? new THREE.Group();

		const gunMeshes: THREE.Object3D[] = [];
		root.traverse((obj) => {
			if (obj.name === "gun_barrel" || obj.name === "gun_grip") {
				gunMeshes.push(obj);
			}
		});

		let knifeMesh: THREE.Mesh | null = null;
		let batMesh: THREE.Mesh | null = null;
		let handcuffVisual: THREE.Group | null = null;

		if (role === "suspect" || role === "pedestrian") {
			knifeMesh = new THREE.Mesh(
				getCachedGeo("melee:knife", () => new THREE.BoxGeometry(0.025, 0.24, 0.045)),
				getCachedMat("mat:knife_steel", () => new THREE.MeshStandardMaterial({
					color: 0xd1d5db,
					metalness: 0.85,
					roughness: 0.24,
				})),
			);
			knifeMesh.position.set(0, -0.58, 0.08);
			knifeMesh.rotation.x = Math.PI * 0.28;
			knifeMesh.visible = false;
			rightArm.add(knifeMesh);

			batMesh = new THREE.Mesh(
				getCachedGeo("melee:bat", () => new THREE.CylinderGeometry(0.032, 0.018, 0.62, 8)),
				getCachedMat("mat:bat_wood", () => new THREE.MeshStandardMaterial({
					color: 0x92400e,
					roughness: 0.68,
					metalness: 0.05,
				})),
			);
			batMesh.position.set(0, -0.68, 0.14);
			batMesh.rotation.x = Math.PI * 0.34;
			batMesh.visible = false;
			rightArm.add(batMesh);

			handcuffVisual = new THREE.Group();
			const cuffGeo = getCachedGeo("cuff:ring", () => new THREE.TorusGeometry(0.055, 0.014, 6, 12));
			const cuffMat = getCachedMat("mat:cuffs", () => new THREE.MeshStandardMaterial({
				color: 0xcbd5e1,
				metalness: 0.9,
				roughness: 0.22,
			}));
			const cuffL = new THREE.Mesh(cuffGeo, cuffMat);
			cuffL.position.set(0.075, 0.04, -0.19);
			cuffL.rotation.x = Math.PI / 2;
			const cuffR = new THREE.Mesh(cuffGeo, cuffMat);
			cuffR.position.set(-0.075, 0.04, -0.19);
			cuffR.rotation.x = Math.PI / 2;
			const chain = new THREE.Mesh(getCachedGeo("cuff:chain", () => new THREE.BoxGeometry(0.14, 0.018, 0.018)), cuffMat);
			chain.position.set(0, 0.04, -0.19);
			handcuffVisual.add(cuffL, cuffR, chain);
			handcuffVisual.visible = false;
			torso.add(handcuffVisual);
		}

		return {
			root,
			torso,
			torsoBaseY: torso.position.y,
			leftLeg,
			rightLeg,
			leftArm,
			rightArm,
			head,
			muzzleFlash: (built.tags["muzzleFlash"]?.[0] as THREE.Mesh) ?? null,
			threatRing,
			gunMeshes,
			knifeMesh,
			batMesh,
			handcuffVisual,
		};
	}

	export function normalizeAngle(a: number): number {
		let r = a;
		while (r > Math.PI) r -= Math.PI * 2;
		while (r < -Math.PI) r += Math.PI * 2;
		return r;
	}

	export function applyVehicleWheelVisuals(
		wheels: THREE.Group[],
		frontWheels: THREE.Group[] | undefined,
		speed: number,
		steerAngle: number,
		radius: number,
		dt: number,
	): void {
		const baseSpin = (speed * dt) / radius;
		for (const w of wheels) {
			const bent = (w.userData.bentAmount as number) || 0;
			w.rotation.z = bent;
			const spinScale = bent !== 0 ? Math.max(0.35, 1 - Math.abs(bent) * 2.2) : 1;
			w.rotation.x += baseSpin * spinScale;
		}
		if (frontWheels) {
			for (const fw of frontWheels) {
				fw.rotation.y = steerAngle;
			}
		}
	}

	export function createVehicleDynState(): VehicleDynState {
		return {
			vx: 0,
			vz: 0,
			omega: 0,
			bodyPitch: 0,
			bodyRoll: 0,
			bodyHeave: 0,
			pitchVel: 0,
			rollVel: 0,
			heaveVel: 0,
			steerAngle: 0,
			filteredDesiredYaw: null,
		};
	}

	export function stepVehicleDynamics(
		pos: THREE.Vector3,
		yawRef: { yaw: number; speed: number },
		dyn: VehicleDynState,
		bodyGroup: THREE.Group,
		cmd: VehicleDriveCommand,
		dt: number,
	): number {
		const safeDt = Math.max(0.0001, Math.min(0.05, dt));
		const wheelbase = cmd.wheelbase ?? 2.86;
		const rearAxleDist = cmd.rearAxleDist ?? wheelbase * 0.48;
		const mass = Math.max(0.75, cmd.mass || 1.25);
		const massScale = THREE.MathUtils.clamp(mass / 1.35, 0.72, 2.25);
		const safeTargetSpeed = Number.isFinite(cmd.targetSpeed) ? cmd.targetSpeed : 0;
		const safeDesiredYaw = Number.isFinite(cmd.desiredYaw) ? cmd.desiredYaw : yawRef.yaw;

		const fx = Math.sin(yawRef.yaw);
		const fz = Math.cos(yawRef.yaw);
		const rx = Math.cos(yawRef.yaw);
		const rz = -Math.sin(yawRef.yaw);

		let vForward = dyn.vx * fx + dyn.vz * fz;
		const vCenterLatPre = dyn.vx * rx + dyn.vz * rz;
		// Convert center lateral velocity into rear-axle lateral slip velocity so turning pivots from front steer around rear axle
		let vRearLat = vCenterLatPre - rearAxleDist * dyn.omega;

		const isReverseCmd = safeTargetSpeed < -0.05;
		const speedErr = safeTargetSpeed - vForward;
		const effMaxAccel = cmd.maxAccel / Math.pow(massScale, 0.34);
		const effMaxBrake = cmd.maxBrake / Math.pow(massScale, 0.22);

		let longAccel = 0;
		if (isReverseCmd) {
			if (speedErr < -0.1) {
				longAccel = Math.max(-Math.max(4.4, effMaxAccel * 0.68), speedErr * 2.2);
			} else if (speedErr > 0.1) {
				longAccel = Math.min(effMaxBrake, speedErr * 2.4);
			}
		} else {
			if (speedErr > 0.12) {
				longAccel = Math.min(effMaxAccel, speedErr * (2.15 / Math.pow(massScale, 0.15)));
			} else if (speedErr < -0.12) {
				longAccel = Math.max(-effMaxBrake, speedErr * 2.85);
			}
		}

		const aeroRollDrag = vForward * (0.16 + 0.035 * massScale);
		vForward += (longAccel - aeroRollDrag) * safeDt;
		if (Math.abs(safeTargetSpeed) <= 0.05 && Math.abs(vForward) < 0.22) {
			vForward = 0;
		}

		// Lightly filter sub-frame heading jitter without introducing multi-stage phase lag into corners
		if (dyn.filteredDesiredYaw === null || Math.abs(vForward) < 0.25) {
			dyn.filteredDesiredYaw = safeDesiredYaw;
		} else {
			const yawStepErr = normalizeAngle(safeDesiredYaw - dyn.filteredDesiredYaw);
			const yawFilterRate = 24.0 / Math.pow(massScale, 0.22);
			const alpha = 1 - Math.exp(-yawFilterRate * safeDt);
			dyn.filteredDesiredYaw = normalizeAngle(dyn.filteredDesiredYaw + yawStepErr * alpha);
		}

		const yawDiff = normalizeAngle(dyn.filteredDesiredYaw - yawRef.yaw);
		const absSpeed = Math.abs(vForward);
		const speedRatio = THREE.MathUtils.clamp(absSpeed / 24, 0, 1);

		let targetSteerAngle = 0;
		let targetOmega = 0;

		if (isReverseCmd || vForward < -0.25) {
			const turnDir =
				cmd.reverseTurnDir === -1 || cmd.reverseTurnDir === 1
					? cmd.reverseTurnDir
					: yawDiff >= 0
						? 1
						: -1;
			// In reverse (v < 0), positive yaw change (+omega) requires negative front steer angle
			targetSteerAngle = -turnDir * 0.48;
			const steerRackRate = 10.5 / Math.sqrt(massScale);
			dyn.steerAngle = THREE.MathUtils.damp(dyn.steerAngle, targetSteerAngle, steerRackRate, safeDt);
			const revSpeedEff =
				vForward < -0.18
					? Math.min(-Math.max(1.2, Math.abs(vForward)), -absSpeed)
					: isReverseCmd
						? -1.2
						: vForward;
			const revMaxRate = Math.min(1.65, cmd.maxSteerRate * 0.72);
			targetOmega = THREE.MathUtils.clamp(
				(revSpeedEff * Math.tan(dyn.steerAngle)) / wheelbase,
				-revMaxRate,
				revMaxRate,
			);
		} else {
			const maxLatAccel =
				THREE.MathUtils.lerp(7.4, 13.0, THREE.MathUtils.clamp(cmd.lateralGrip / 6.5, 0, 1)) /
				Math.pow(massScale, 0.18);
			// Max physically stable Ackermann steer angle at current speed
			const maxAckermannRatio = THREE.MathUtils.clamp(
				(maxLatAccel * wheelbase) / Math.max(4.0, absSpeed * absSpeed),
				0.19,
				0.64,
			);
			const maxSteerAtSpeed = Math.min(
				THREE.MathUtils.lerp(0.58, 0.25, speedRatio),
				Math.atan(maxAckermannRatio),
			);
			const steerGain = THREE.MathUtils.lerp(1.18, 0.78, speedRatio);
			targetSteerAngle = THREE.MathUtils.clamp(
				yawDiff * steerGain,
				-maxSteerAtSpeed,
				maxSteerAtSpeed,
			);

			const steerRackRate = 9.4 / Math.sqrt(massScale);
			dyn.steerAngle = THREE.MathUtils.damp(dyn.steerAngle, targetSteerAngle, steerRackRate, safeDt);

			if (absSpeed > 0.14 || Math.abs(safeTargetSpeed) > 0.25) {
				const steerSpeed = Math.max(
					absSpeed,
					Math.abs(safeTargetSpeed) > 0.25 ? Math.min(1.85, absSpeed * 1.45 + 0.45) : 0,
				);
				const rawOmega = (steerSpeed * Math.tan(dyn.steerAngle)) / wheelbase;
				const physicsYawCap = maxLatAccel / Math.max(3.6, absSpeed);
				const effSteerCap = Math.min(cmd.maxSteerRate, physicsYawCap);
				targetOmega = THREE.MathUtils.clamp(rawOmega, -effSteerCap, effSteerCap);
			}
		}

		const yawInertiaRate = 13.5 / Math.pow(massScale, 0.35);
		dyn.omega = THREE.MathUtils.damp(dyn.omega, targetOmega, yawInertiaRate, safeDt);
		yawRef.yaw = normalizeAngle(yawRef.yaw + dyn.omega * safeDt);

		const rearGrip = (cmd.lateralGrip + 1.5) / Math.pow(massScale, 0.16);
		vRearLat *= Math.exp(-rearGrip * safeDt);

		// If virtually stationary with no drive demand, settle angular drift to rest
		if (absSpeed < 0.06 && Math.abs(safeTargetSpeed) < 0.08 && Math.abs(vRearLat) < 0.06) {
			dyn.omega = 0;
			vRearLat = 0;
		}

		// Reconstruct center lateral velocity from rear axle + front-steered lever arm
		const vCenterLat = vRearLat + rearAxleDist * dyn.omega;

		const nfx = Math.sin(yawRef.yaw);
		const nfz = Math.cos(yawRef.yaw);
		const nrx = Math.cos(yawRef.yaw);
		const nrz = -Math.sin(yawRef.yaw);

		dyn.vx = nfx * vForward + nrx * vCenterLat;
		dyn.vz = nfz * vForward + nrz * vCenterLat;
		yawRef.speed = Math.hypot(dyn.vx, dyn.vz);

		pos.x += dyn.vx * safeDt;
		pos.z += dyn.vz * safeDt;

		// Weighty suspension dive, squat, outward body roll, and vertical heave compression
		const pitchGain = 0.0078 * Math.pow(massScale, 0.35);
		const targetPitch = THREE.MathUtils.clamp(-longAccel * pitchGain, -0.072, 0.082);
		const centripetal = vForward * dyn.omega;
		const rollGain = 0.0068 * Math.pow(massScale, 0.45);
		// +centripetal (> 0 on left turn) tilts +rotation.z so body leans outward to the right
		const targetRoll = THREE.MathUtils.clamp(centripetal * rollGain, -0.095, 0.095);
		const targetHeave = THREE.MathUtils.clamp(
			-Math.abs(longAccel) * 0.0014 - Math.abs(centripetal) * 0.0011,
			-0.026,
			0.024,
		);

		const pitchSpring = 42 / Math.pow(massScale, 0.25);
		const rollSpring = 36 / Math.pow(massScale, 0.28);
		const heaveSpring = 56 / Math.pow(massScale, 0.25);

		dyn.pitchVel += ((targetPitch - dyn.bodyPitch) * pitchSpring - dyn.pitchVel * 6.8) * safeDt;
		dyn.bodyPitch += dyn.pitchVel * safeDt;

		dyn.rollVel += ((targetRoll - dyn.bodyRoll) * rollSpring - dyn.rollVel * 6.2) * safeDt;
		dyn.bodyRoll += dyn.rollVel * safeDt;

		dyn.heaveVel += ((targetHeave - dyn.bodyHeave) * heaveSpring - dyn.heaveVel * 8.2) * safeDt;
		dyn.bodyHeave = THREE.MathUtils.clamp(dyn.bodyHeave + dyn.heaveVel * safeDt, -0.048, 0.048);

		if (bodyGroup.userData.baseBodyY === undefined) {
			bodyGroup.userData.baseBodyY = bodyGroup.position.y;
		}
		bodyGroup.position.y = (bodyGroup.userData.baseBodyY as number) + dyn.bodyHeave;
		bodyGroup.rotation.x = dyn.bodyPitch;
		bodyGroup.rotation.z = dyn.bodyRoll;

		return vForward;
	}
}
