import path from "node:path";
import { PackageCompiler } from "./PackageCompiler.mts";

async function main(args: string[]): Promise<void> {
	const projectRoot = process.cwd();
	const sourceManifest = args[0] ?? "/jdataassets/manifest.json";
	const t0 = performance.now();
	const stats = PackageCompiler.compilePack(projectRoot, sourceManifest);
	const elapsedMs = Math.round(performance.now() - t0);
	const ratio =
		stats.modelRawBytes > 0
			? ((1 - stats.modelCompressedBytes / stats.modelRawBytes) * 100).toFixed(1)
			: "0.0";

	const smpkRatio =
		stats.unpackedTotalBytes > 0
			? ((1 - stats.smpkBytes / stats.unpackedTotalBytes) * 100).toFixed(1)
			: "0.0";

	console.log(
		`[assets] Built portable pack "${stats.packName}" -> ${path.join("public", "packages", stats.packName)} in ${elapsedMs}ms`,
	);
	console.log(
		`[assets] Textures: ${stats.texturesCompiled} (${Math.round(stats.textureBytes / 1024)} KB) | Audio: ${stats.audioCompiled} (${Math.round(stats.audioBytes / 1024)} KB) | Models: ${stats.modelsCompiled} (${Math.round(stats.modelCompressedBytes / 1024)} KB Huffman, ${ratio}% smaller) | Maps: ${stats.mapsCopied}`,
	);
	console.log(
		`[assets] Portable SMPK: ${Math.round(stats.smpkBytes / 1024)} KB (from ${Math.round(stats.unpackedTotalBytes / 1024)} KB unpacked, ${smpkRatio}% smaller)`,
	);
}

void main(process.argv.slice(2));
