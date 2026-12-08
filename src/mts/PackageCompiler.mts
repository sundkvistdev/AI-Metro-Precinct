import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
	AssetManifest,
	CustomMapAsset,
	EngineConfigAsset,
	HumanoidAnimationsAsset,
	LightbarAssetDef,
	ProceduralAudioAsset,
	ProceduralModelAsset,
	ProceduralTextureAsset,
	VehicleAssetDef,
} from "../assets/assetTypes.ts";
import AudioCompiler from "./AudioCompiler.mts";
import BinaryModelCodec from "./BinaryModelCodec.mts";
import SmpkCodec, { type SmpkInputFile } from "./SmpkCodec.mts";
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
	unpackedTotalBytes: number;
	smpkBytes: number;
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
		const outRoot = path.resolve(publicDir, "packages", packName);

		if (existsSync(outRoot)) {
			rmSync(outRoot, { recursive: true, force: true });
		}
		ensureDir(outRoot);
		ensureDir(path.join(outRoot, "config"));
		ensureDir(path.join(outRoot, "maps"));
		ensureDir(path.join(outRoot, "lightbars"));
		ensureDir(path.join(outRoot, "vehicles"));
		ensureDir(path.join(outRoot, "animations"));
		ensureDir(path.join(outRoot, "textures"));
		ensureDir(path.join(outRoot, "models"));
		ensureDir(path.join(outRoot, "audio"));
		ensureDir(path.join(outRoot, "media"));

		const encoder = new TextEncoder();
		const smpkFiles: SmpkInputFile[] = [];

		// 1. Config
		const configSrc = readJsonFile<EngineConfigAsset>(
			resolvePublicAssetPath(publicDir, sourceManifest.config),
		);
		const configRel = "config/engine_config.json";
		const configJsonText = JSON.stringify(configSrc, null, "\t") + "\n";
		writeFileSync(path.join(outRoot, configRel), configJsonText, "utf8");
		smpkFiles.push({
			path: configRel,
			kind: "json",
			bytes: encoder.encode(configJsonText),
		});

		// 2. Materials (optional)
		let materialsRelPath: string | undefined;
		if (sourceManifest.materials) {
			const matData = readFileSync(resolvePublicAssetPath(publicDir, sourceManifest.materials), "utf8");
			const rel = "config/materials.json";
			writeFileSync(path.join(outRoot, rel), matData, "utf8");
			materialsRelPath = rel;
			smpkFiles.push({
				path: rel,
				kind: "json",
				bytes: encoder.encode(matData),
			});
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
			const rel = `maps/${id}.json`;
			const jsonText = JSON.stringify(mapDef);
			writeFileSync(path.join(outRoot, rel), jsonText, "utf8");
			compiledMaps[id] = rel;
			smpkFiles.push({
				path: rel,
				kind: "json",
				bytes: encoder.encode(jsonText),
			});
		}
		const defaultMapId =
			sourceManifest.defaultMap && compiledMaps[sourceManifest.defaultMap]
				? sourceManifest.defaultMap
				: Object.keys(compiledMaps)[0];

		// 4. Lightbars
		const compiledLightbars: Record<string, string> = {};
		for (const [id, webPath] of Object.entries(sourceManifest.lightbars ?? {})) {
			const lb = readJsonFile<LightbarAssetDef>(resolvePublicAssetPath(publicDir, webPath));
			const rel = `lightbars/${id}.json`;
			const jsonText = JSON.stringify(lb);
			writeFileSync(path.join(outRoot, rel), jsonText, "utf8");
			compiledLightbars[id] = rel;
			smpkFiles.push({
				path: rel,
				kind: "json",
				bytes: encoder.encode(jsonText),
			});
		}

		// 5. Vehicles
		const compiledVehicles: Record<string, string> = {};
		for (const [id, webPath] of Object.entries(sourceManifest.vehicles ?? {})) {
			const veh = readJsonFile<VehicleAssetDef>(resolvePublicAssetPath(publicDir, webPath));
			const rel = `vehicles/${id}.json`;
			const jsonText = JSON.stringify(veh);
			writeFileSync(path.join(outRoot, rel), jsonText, "utf8");
			compiledVehicles[id] = rel;
			smpkFiles.push({
				path: rel,
				kind: "json",
				bytes: encoder.encode(jsonText),
			});
		}

		// 5b. Humanoid Animations
		const compiledAnimations: Record<string, string> = {};
		for (const [id, webPath] of Object.entries(sourceManifest.animations ?? {})) {
			const animAsset = readJsonFile<HumanoidAnimationsAsset>(
				resolvePublicAssetPath(publicDir, webPath),
			);
			const rel = `animations/${id}.json`;
			const jsonText = JSON.stringify(animAsset);
			writeFileSync(path.join(outRoot, rel), jsonText, "utf8");
			compiledAnimations[id] = rel;
			smpkFiles.push({
				path: rel,
				kind: "json",
				bytes: encoder.encode(jsonText),
			});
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
				const rel = `media/${outName}`;
				writeFileSync(path.join(outRoot, rel), bytes);
				compiledMedia[id] = {
					kind: entry.kind,
					path: rel,
					mimeType: entry.mimeType,
					filename: entry.filename ?? outName,
				};
				smpkFiles.push({
					path: rel,
					kind: "binary",
					bytes,
					mimeType: entry.mimeType,
				});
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
			const rel = `textures/${id}.${result.format}`;
			writeFileSync(path.join(outRoot, rel), result.bytes);
			textureBytes += result.bytes.length;

			compiledTexUrls[id] = rel;
			compiledTexMeta[id] = {
				url: rel,
				format: result.format,
				width: result.width,
				height: result.height,
				colorSpace: texDef.colorSpace,
				repeat: texDef.repeat,
				anisotropy: texDef.anisotropy,
				byteSize: result.bytes.length,
			};
			smpkFiles.push({
				path: rel,
				kind: "texture",
				bytes: result.bytes,
				rgba: result.rgba,
				width: result.width,
				height: result.height,
				mimeType: result.format === "webp" ? "image/webp" : "image/png",
			});
		}

		// 8. Compile Audio -> WAV / MP3
		const compiledAudioUrls: Record<string, string> = {};
		const compiledAudioMeta: NonNullable<AssetManifest["compiledAssets"]>["audio"] = {};
		let audioBytes = 0;
		const compiledWavCheck = new Map<string, Uint8Array>();

		for (const [id, webPath] of Object.entries(sourceManifest.audio ?? {})) {
			const audioDef = readJsonFile<ProceduralAudioAsset>(
				resolvePublicAssetPath(publicDir, webPath),
			);
			const mediaRaw =
				audioDef.kind === "audio_clip" && audioDef.clip?.mediaId
					? mediaBytesMap[audioDef.clip.mediaId]
					: undefined;
			const result = AudioCompiler.compile(audioDef, mediaRaw);
			const rel = `audio/${id}.${result.format}`;
			writeFileSync(path.join(outRoot, rel), result.bytes);
			audioBytes += result.bytes.length;

			compiledAudioUrls[id] = rel;
			compiledAudioMeta[id] = {
				url: rel,
				format: result.format,
				kind: audioDef.kind,
				gain: audioDef.gain,
				durationSec: result.durationSec,
				loop: result.loop,
				byteSize: result.bytes.length,
			};
			if (result.format === "wav") {
				compiledWavCheck.set(rel, result.bytes);
			}
			smpkFiles.push({
				path: rel,
				kind: result.format === "wav" ? "wav" : "binary",
				bytes: result.bytes,
				mimeType: result.format === "mp3" ? "audio/mpeg" : "audio/wav",
			});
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
			const decoded = BinaryModelCodec.decode(encoded.bytes);
			if (decoded.id !== modelDef.id) {
				throw new Error(`Model round-trip verification failed for ${id}`);
			}

			const rel = `models/${id}.bobj`;
			writeFileSync(path.join(outRoot, rel), encoded.bytes);

			modelRawBytes += encoded.rawBytes;
			modelCompressedBytes += encoded.compressedBytes;

			compiledModelUrls[id] = rel;
			compiledModelMeta[id] = {
				url: rel,
				format: "bobj",
				rawBytes: encoded.rawBytes,
				compressedBytes: encoded.compressedBytes,
				vertexCount: encoded.vertexCount,
				triangleCount: encoded.triangleCount,
			};
			smpkFiles.push({
				path: rel,
				kind: "bobj",
				bytes: encoded.bytes,
			});
		}

		// 10. Emit portable compiled pack manifest (all relative paths)
		const packManifest: AssetManifest = {
			formatVersion: sourceManifest.formatVersion,
			packName,
			formatType: "compiled-pack",
			config: configRel,
			map: compiledMaps[defaultMapId] ?? Object.values(compiledMaps)[0],
			defaultMap: defaultMapId,
			maps: compiledMaps,
			materials: materialsRelPath,
			lightbars: compiledLightbars,
			vehicles: compiledVehicles,
			animations: Object.keys(compiledAnimations).length > 0 ? compiledAnimations : undefined,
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

		const packJsonText = JSON.stringify(packManifest, null, "\t") + "\n";
		writeFileSync(path.join(outRoot, "pack.json"), packJsonText, "utf8");
		smpkFiles.push({
			path: "pack.json",
			kind: "json",
			bytes: encoder.encode(packJsonText),
		});

		// 11. Emit experimental compressed single-file binary package (pack.smpk)
		const smpkResult = SmpkCodec.pack(smpkFiles, {
			packName,
			formatVersion: sourceManifest.formatVersion,
		});
		const smpkPath = path.join(outRoot, "pack.smpk");
		writeFileSync(smpkPath, smpkResult.bytes);

		// Verify round-trip extraction integrity at compile time
		const unpacked = SmpkCodec.unpack(smpkResult.bytes);
		if (unpacked.entries.size !== smpkFiles.length) {
			throw new Error(`SMPK entry count mismatch: expected ${smpkFiles.length}, got ${unpacked.entries.size}`);
		}
		const restoredPackEntry = unpacked.entries.get("pack.json");
		if (!restoredPackEntry) {
			throw new Error("SMPK verification failed: missing pack.json");
		}
		for (const [wavPath, expectedWav] of compiledWavCheck.entries()) {
			const restored = unpacked.entries.get(wavPath);
			if (!restored || restored.bytes.length !== expectedWav.length) {
				throw new Error(`SMPK WAV round-trip mismatch on ${wavPath}`);
			}
			for (let i = 0; i < expectedWav.length; i++) {
				if (restored.bytes[i] !== expectedWav[i]) {
					throw new Error(`SMPK WAV byte mismatch on ${wavPath} at byte ${i}`);
				}
			}
		}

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
			unpackedTotalBytes: smpkResult.totalRawBytes,
			smpkBytes: smpkResult.compressedBytes,
		};
	}
}

export default PackageCompiler;
