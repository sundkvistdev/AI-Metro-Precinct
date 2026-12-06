import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
	AssetManifest,
	CustomMapAsset,
	EngineConfigAsset,
	LightbarAssetDef,
	ProceduralAudioAsset,
	ProceduralModelAsset,
	ProceduralTextureAsset,
	VehicleAssetDef,
} from "../assets/assetTypes.ts";
import AudioCompiler from "./AudioCompiler.mts";
import BinaryModelCodec from "./BinaryModelCodec.mts";
import TextureCompiler from "./TextureCompiler.mts";

function resolvePublicAssetPath(publicDir: string, webPath: string): string {
	const cleaned = webPath.startsWith("/") ? webPath.slice(1) : webPath;
	return path.resolve(publicDir, cleaned);
}

function readJsonFile<T>(filePath: string): T {
	return JSON.parse(readFileSync(filePath, "utf8")) as T;
}

function ensureDir(dir: string): void {
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true });
	}
}

export interface CompileStats {
	packName: string;
	texturesCompiled: number;
	audioCompiled: number;
	modelsCompiled: number;
	mapsCopied: number;
	modelRawBytes: number;
	modelCompressedBytes: number;
	textureBytes: number;
	audioBytes: number;
}

export class PackageCompiler {
	public static compilePack(
		projectRoot: string,
		sourceManifestWebPath = "/jdataassets/manifest.json",
	): CompileStats {
		const publicDir = path.resolve(projectRoot, "public");
		const manifestPath = resolvePublicAssetPath(publicDir, sourceManifestWebPath);
		const sourceManifest = readJsonFile<AssetManifest>(manifestPath);

		const packName = sourceManifest.packName || "metro_precinct_core";
		const packWebRoot = `/packages/${packName}`;
		const outRoot = path.resolve(publicDir, "packages", packName);

		if (existsSync(outRoot)) {
			rmSync(outRoot, { recursive: true, force: true });
		}
		ensureDir(outRoot);
		ensureDir(path.join(outRoot, "config"));
		ensureDir(path.join(outRoot, "maps"));
		ensureDir(path.join(outRoot, "lightbars"));
		ensureDir(path.join(outRoot, "vehicles"));
		ensureDir(path.join(outRoot, "textures"));
		ensureDir(path.join(outRoot, "models"));
		ensureDir(path.join(outRoot, "audio"));
		ensureDir(path.join(outRoot, "media"));

		// 1. Config
		const configSrc = readJsonFile<EngineConfigAsset>(
			resolvePublicAssetPath(publicDir, sourceManifest.config),
		);
		const configRel = "config/engine_config.json";
		writeFileSync(path.join(outRoot, configRel), JSON.stringify(configSrc, null, "\t") + "\n", "utf8");

		// 2. Materials (optional)
		let materialsWebPath: string | undefined;
		if (sourceManifest.materials) {
			const matData = readFileSync(resolvePublicAssetPath(publicDir, sourceManifest.materials), "utf8");
			writeFileSync(path.join(outRoot, "config", "materials.json"), matData, "utf8");
			materialsWebPath = `${packWebRoot}/config/materials.json`;
		}

		// 3. Maps
		const compiledMaps: Record<string, string> = {};
		const mapEntries: Array<[string, string]> = Object.entries(
			sourceManifest.maps && Object.keys(sourceManifest.maps).length > 0
				? sourceManifest.maps
				: { [sourceManifest.defaultMap ?? "default"]: sourceManifest.map },
		);
		for (const [id, webPath] of mapEntries) {
			const mapDef = readJsonFile<CustomMapAsset>(resolvePublicAssetPath(publicDir, webPath));
			const fileName = `${id}.json`;
			writeFileSync(
				path.join(outRoot, "maps", fileName),
				JSON.stringify(mapDef),
				"utf8",
			);
			compiledMaps[id] = `${packWebRoot}/maps/${fileName}`;
		}
		const defaultMapId =
			sourceManifest.defaultMap && compiledMaps[sourceManifest.defaultMap]
				? sourceManifest.defaultMap
				: Object.keys(compiledMaps)[0];

		// 4. Lightbars
		const compiledLightbars: Record<string, string> = {};
		for (const [id, webPath] of Object.entries(sourceManifest.lightbars ?? {})) {
			const lb = readJsonFile<LightbarAssetDef>(resolvePublicAssetPath(publicDir, webPath));
			const fileName = `${id}.json`;
			writeFileSync(path.join(outRoot, "lightbars", fileName), JSON.stringify(lb), "utf8");
			compiledLightbars[id] = `${packWebRoot}/lightbars/${fileName}`;
		}

		// 5. Vehicles
		const compiledVehicles: Record<string, string> = {};
		for (const [id, webPath] of Object.entries(sourceManifest.vehicles ?? {})) {
			const veh = readJsonFile<VehicleAssetDef>(resolvePublicAssetPath(publicDir, webPath));
			const fileName = `${id}.json`;
			writeFileSync(path.join(outRoot, "vehicles", fileName), JSON.stringify(veh), "utf8");
			compiledVehicles[id] = `${packWebRoot}/vehicles/${fileName}`;
		}

		// 6. Media (pass-through binary assets if any)
		const mediaBytesMap: Record<string, Uint8Array> = {};
		const compiledMedia: AssetManifest["media"] = {};
		for (const [id, entry] of Object.entries(sourceManifest.media ?? {})) {
			const srcPath = resolvePublicAssetPath(publicDir, entry.path);
			if (existsSync(srcPath)) {
				const bytes = new Uint8Array(readFileSync(srcPath));
				mediaBytesMap[id] = bytes;
				const ext = path.extname(srcPath) || ".bin";
				const outName = `${id}${ext}`;
				writeFileSync(path.join(outRoot, "media", outName), bytes);
				compiledMedia[id] = {
					kind: entry.kind,
					path: `${packWebRoot}/media/${outName}`,
					mimeType: entry.mimeType,
					filename: entry.filename ?? outName,
				};
			}
		}

		// 7. Compile Textures -> PNG / WebP
		const compiledTexUrls: Record<string, string> = {};
		const compiledTexMeta: NonNullable<AssetManifest["compiledAssets"]>["textures"] = {};
		let textureBytes = 0;

		for (const [id, webPath] of Object.entries(sourceManifest.textures ?? {})) {
			const texDef = readJsonFile<ProceduralTextureAsset>(
				resolvePublicAssetPath(publicDir, webPath),
			);
			const result = TextureCompiler.compile(texDef);
			const fileName = `${id}.${result.format}`;
			const outPath = path.join(outRoot, "textures", fileName);
			writeFileSync(outPath, result.bytes);
			textureBytes += result.bytes.length;

			const url = `${packWebRoot}/textures/${fileName}`;
			compiledTexUrls[id] = url;
			compiledTexMeta[id] = {
				url,
				format: result.format,
				width: result.width,
				height: result.height,
				colorSpace: texDef.colorSpace,
				repeat: texDef.repeat,
				anisotropy: texDef.anisotropy,
				byteSize: result.bytes.length,
			};
		}

		// 8. Compile Audio -> WAV / MP3
		const compiledAudioUrls: Record<string, string> = {};
		const compiledAudioMeta: NonNullable<AssetManifest["compiledAssets"]>["audio"] = {};
		let audioBytes = 0;

		for (const [id, webPath] of Object.entries(sourceManifest.audio ?? {})) {
			const audioDef = readJsonFile<ProceduralAudioAsset>(
				resolvePublicAssetPath(publicDir, webPath),
			);
			const mediaRaw =
				audioDef.kind === "audio_clip" && audioDef.clip?.mediaId
					? mediaBytesMap[audioDef.clip.mediaId]
					: undefined;
			const result = AudioCompiler.compile(audioDef, mediaRaw);
			const fileName = `${id}.${result.format}`;
			const outPath = path.join(outRoot, "audio", fileName);
			writeFileSync(outPath, result.bytes);
			audioBytes += result.bytes.length;

			const url = `${packWebRoot}/audio/${fileName}`;
			compiledAudioUrls[id] = url;
			compiledAudioMeta[id] = {
				url,
				format: result.format,
				kind: audioDef.kind,
				gain: audioDef.gain,
				durationSec: result.durationSec,
				loop: result.loop,
				byteSize: result.bytes.length,
			};
		}

		// 9. Compile Models -> Huffman-coded Binary OBJ (.bobj)
		const compiledModelUrls: Record<string, string> = {};
		const compiledModelMeta: NonNullable<AssetManifest["compiledAssets"]>["models"] = {};
		let modelRawBytes = 0;
		let modelCompressedBytes = 0;

		for (const [id, webPath] of Object.entries(sourceManifest.models ?? {})) {
			const modelDef = readJsonFile<ProceduralModelAsset>(
				resolvePublicAssetPath(publicDir, webPath),
			);
			const encoded = BinaryModelCodec.encodeAsset(modelDef);
			// Verify round-trip integrity at compile time
			const decoded = BinaryModelCodec.decode(encoded.bytes);
			if (decoded.id !== modelDef.id) {
				throw new Error(`Model round-trip verification failed for ${id}`);
			}

			const fileName = `${id}.bobj`;
			const outPath = path.join(outRoot, "models", fileName);
			writeFileSync(outPath, encoded.bytes);

			modelRawBytes += encoded.rawBytes;
			modelCompressedBytes += encoded.compressedBytes;

			const url = `${packWebRoot}/models/${fileName}`;
			compiledModelUrls[id] = url;
			compiledModelMeta[id] = {
				url,
				format: "bobj",
				rawBytes: encoded.rawBytes,
				compressedBytes: encoded.compressedBytes,
				vertexCount: encoded.vertexCount,
				triangleCount: encoded.triangleCount,
			};
		}

		// 10. Emit compiled pack manifest
		const packManifest: AssetManifest = {
			formatVersion: sourceManifest.formatVersion,
			packName,
			formatType: "compiled-pack",
			config: `${packWebRoot}/${configRel}`,
			map: compiledMaps[defaultMapId] ?? Object.values(compiledMaps)[0],
			defaultMap: defaultMapId,
			maps: compiledMaps,
			materials: materialsWebPath,
			lightbars: compiledLightbars,
			vehicles: compiledVehicles,
			textures: compiledTexUrls,
			models: compiledModelUrls,
			audio: compiledAudioUrls,
			compiledAssets: {
				textures: compiledTexMeta,
				audio: compiledAudioMeta,
				models: compiledModelMeta,
			},
			media: Object.keys(compiledMedia).length > 0 ? compiledMedia : undefined,
		};

		writeFileSync(
			path.join(outRoot, "pack.json"),
			JSON.stringify(packManifest, null, "\t") + "\n",
			"utf8",
		);

		return {
			packName,
			texturesCompiled: Object.keys(compiledTexUrls).length,
			audioCompiled: Object.keys(compiledAudioUrls).length,
			modelsCompiled: Object.keys(compiledModelUrls).length,
			mapsCopied: Object.keys(compiledMaps).length,
			modelRawBytes,
			modelCompressedBytes,
			textureBytes,
			audioBytes,
		};
	}
}

export default PackageCompiler;
