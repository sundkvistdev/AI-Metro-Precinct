import { spawnSync } from "node:child_process";
import type { ProceduralAudioAsset } from "../assets/assetTypes.ts";

const DEFAULT_SAMPLE_RATE = 24000;

function mulberry32(seed: number): () => number {
	let a = seed | 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function sampleOscillator(waveform: OscillatorType, phase01: number): number {
	const p = ((phase01 % 1) + 1) % 1;
	switch (waveform) {
		case "sine":
			return Math.sin(p * Math.PI * 2);
		case "square":
			return p < 0.5 ? 1 : -1;
		case "sawtooth":
			return 2 * p - 1;
		case "triangle":
			return 1 - 4 * Math.abs(p - 0.5);
		default:
			return Math.sin(p * Math.PI * 2);
	}
}

function applyBiquadFilter(
	samples: Float32Array,
	sampleRate: number,
	filterType: BiquadFilterType,
	freqStart: number,
	freqEnd: number,
	qValue: number,
): Float32Array {
	const out = new Float32Array(samples.length);
	let x1 = 0;
	let x2 = 0;
	let y1 = 0;
	let y2 = 0;

	const n = samples.length;
	const q = Math.max(0.2, qValue);
	const f0 = Math.max(20, Math.min(sampleRate * 0.45, freqStart));
	const f1 = Math.max(20, Math.min(sampleRate * 0.45, freqEnd));

	for (let i = 0; i < n; i++) {
		const t = n > 1 ? i / (n - 1) : 0;
		const freq = f0 + (f1 - f0) * t;
		const omega = (2 * Math.PI * freq) / sampleRate;
		const sinW = Math.sin(omega);
		const cosW = Math.cos(omega);
		const alpha = sinW / (2 * q);

		let b0 = 1;
		let b1 = 0;
		let b2 = 0;
		let a0 = 1 + alpha;
		let a1 = -2 * cosW;
		let a2 = 1 - alpha;

		if (filterType === "lowpass") {
			b0 = (1 - cosW) * 0.5;
			b1 = 1 - cosW;
			b2 = (1 - cosW) * 0.5;
		} else if (filterType === "highpass") {
			b0 = (1 + cosW) * 0.5;
			b1 = -(1 + cosW);
			b2 = (1 + cosW) * 0.5;
		} else if (filterType === "bandpass") {
			b0 = alpha;
			b1 = 0;
			b2 = -alpha;
		}

		const invA0 = 1 / a0;
		const x0 = samples[i];
		const y0 =
			(b0 * invA0) * x0 +
			(b1 * invA0) * x1 +
			(b2 * invA0) * x2 -
			(a1 * invA0) * y1 -
			(a2 * invA0) * y2;

		x2 = x1;
		x1 = x0;
		y2 = y1;
		y1 = y0;
		out[i] = y0;
	}
	return out;
}

function encodeWavPcm16(samples: Float32Array, sampleRate: number): Uint8Array {
	const numSamples = samples.length;
	const dataSize = numSamples * 2;
	const buffer = new ArrayBuffer(44 + dataSize);
	const view = new DataView(buffer);

	const writeAscii = (offset: number, str: string): void => {
		for (let i = 0; i < str.length; i++) {
			view.setUint8(offset + i, str.charCodeAt(i));
		}
	};

	writeAscii(0, "RIFF");
	view.setUint32(4, 36 + dataSize, true);
	writeAscii(8, "WAVE");
	writeAscii(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, 1, true); // Mono
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	writeAscii(36, "data");
	view.setUint32(40, dataSize, true);

	for (let i = 0; i < numSamples; i++) {
		const clamped = Math.max(-1, Math.min(1, samples[i]));
		view.setInt16(44 + i * 2, clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), true);
	}

	return new Uint8Array(buffer);
}

export interface CompiledAudioOutput {
	bytes: Uint8Array;
	format: "wav" | "mp3";
	durationSec: number;
	loop: boolean;
}

export class AudioCompiler {
	public static compile(
		asset: ProceduralAudioAsset,
		mediaBytes?: Uint8Array,
	): CompiledAudioOutput {
		const sampleRate = DEFAULT_SAMPLE_RATE;

		if (asset.kind === "audio_clip" && mediaBytes && mediaBytes.length > 0) {
			const fmt: "wav" | "mp3" = asset.targetFormat === "mp3" ? "mp3" : "wav";
			return {
				bytes: mediaBytes,
				format: fmt,
				durationSec: asset.loopDurationSec ?? 1.5,
				loop: asset.clip?.loop ?? false,
			};
		}

		let samples: Float32Array;
		let durationSec = 0.5;
		let loop = false;

		if (asset.kind === "siren_sweep" && asset.siren) {
			const s = asset.siren;
			const sweepRate = Math.max(0.1, s.sweepRateHz);
			const cycles = sweepRate >= 1.5 ? 2 : 1;
			durationSec = asset.loopDurationSec ?? cycles / sweepRate;
			loop = true;
			const count = Math.max(100, Math.round(durationSec * sampleRate));
			const raw = new Float32Array(count);

			let phase1 = 0;
			let phase2 = 0;
			for (let i = 0; i < count; i++) {
				const t = i / sampleRate;
				const sweep01 = 0.5 - 0.5 * Math.cos(2 * Math.PI * sweepRate * t);
				const freq = s.minFreq + (s.maxFreq - s.minFreq) * sweep01;
				phase1 += freq / sampleRate;
				phase2 += (freq * s.detuneRatio) / sampleRate;
				const v =
					sampleOscillator(s.waveform1, phase1) * 0.55 +
					sampleOscillator(s.waveform2, phase2) * 0.45;
				raw[i] = v;
			}
			samples = applyBiquadFilter(
				raw,
				sampleRate,
				"bandpass",
				s.bandpassFreq,
				s.bandpassFreq,
				s.bandpassQ,
			);
			// Crossfade loop ends gently over 4ms
			const fade = Math.min(Math.floor(count * 0.05), Math.round(sampleRate * 0.004));
			for (let i = 0; i < fade; i++) {
				const w = i / fade;
				const head = samples[i];
				const tail = samples[count - 1 - i];
				samples[i] = head * w + tail * (1 - w) * 0.1;
			}
		} else if (asset.kind === "siren_hilo" && asset.siren) {
			const s = asset.siren;
			const altHz = Math.max(0.25, s.hiloAlternationHz ?? 1.6);
			durationSec = asset.loopDurationSec ?? 1 / altHz;
			loop = true;
			const count = Math.max(100, Math.round(durationSec * sampleRate));
			const raw = new Float32Array(count);
			let phase1 = 0;
			let phase2 = 0;
			for (let i = 0; i < count; i++) {
				const u = i / count;
				const freq = u < 0.5 ? s.minFreq : s.maxFreq;
				phase1 += freq / sampleRate;
				phase2 += (freq * s.detuneRatio) / sampleRate;
				raw[i] =
					sampleOscillator(s.waveform1, phase1) * 0.55 +
					sampleOscillator(s.waveform2, phase2) * 0.45;
			}
			samples = applyBiquadFilter(
				raw,
				sampleRate,
				"bandpass",
				s.bandpassFreq,
				s.bandpassFreq,
				s.bandpassQ,
			);
		} else if (asset.kind === "chirp_sequence" && asset.chirp) {
			const ch = asset.chirp;
			durationSec = Math.max(0.05, ch.duration);
			const count = Math.max(100, Math.round(durationSec * sampleRate));
			samples = new Float32Array(count);
			const steps = ch.steps.length > 0 ? ch.steps : [{ time: 0, freq: 880 }];
			let phase = 0;
			for (let i = 0; i < count; i++) {
				const t = i / sampleRate;
				let freq = steps[0].freq;
				for (let k = 0; k < steps.length; k++) {
					if (t >= steps[k].time) freq = steps[k].freq;
				}
				phase += freq / sampleRate;
				const env =
					Math.min(1, t / 0.008) *
					Math.max(ch.endGain, 1 - (t / durationSec) * (1 - ch.endGain));
				samples[i] = sampleOscillator(ch.waveform, phase) * env;
			}
		} else if (asset.kind === "filtered_noise_burst" && asset.noiseBurst) {
			const nb = asset.noiseBurst;
			durationSec = Math.max(0.04, nb.duration);
			const count = Math.max(100, Math.round(durationSec * sampleRate));
			const rng = mulberry32(asset.seed || 1337);
			const raw = new Float32Array(count);
			const attack = Math.max(0.001, nb.envelope.attack);
			const decay = Math.max(0.01, nb.envelope.decay);
			const exp = nb.envelope.curveExponent ?? 1.5;

			for (let i = 0; i < count; i++) {
				const t = i / sampleRate;
				const noise = rng() * 2 - 1;
				let env = 1;
				if (t < attack) {
					env = t / attack;
				} else {
					const u = Math.min(1, (t - attack) / decay);
					env = Math.pow(Math.max(0.001, 1 - u), exp);
				}
				raw[i] = noise * env;
			}
			samples = applyBiquadFilter(
				raw,
				sampleRate,
				nb.filterType,
				nb.freqStart,
				nb.freqEnd,
				1.0,
			);
		} else {
			durationSec = 0.25;
			samples = new Float32Array(Math.round(durationSec * sampleRate));
		}

		// Normalize safely and apply asset gain
		let peak = 0;
		for (let i = 0; i < samples.length; i++) {
			const a = Math.abs(samples[i]);
			if (a > peak) peak = a;
		}
		const targetScale = peak > 1e-4 ? Math.min(0.95 / peak, Math.max(0.25, asset.gain * 2.2)) : 1;
		for (let i = 0; i < samples.length; i++) {
			samples[i] = Math.max(-0.98, Math.min(0.98, samples[i] * targetScale));
		}

		const wavBytes = encodeWavPcm16(samples, sampleRate);

		if (asset.targetFormat === "mp3") {
			const res = spawnSync(
				"ffmpeg",
				["-y", "-loglevel", "error", "-f", "wav", "-i", "pipe:0", "-codec:a", "libmp3lame", "-b:a", "128k", "-f", "mp3", "pipe:1"],
				{ input: Buffer.from(wavBytes), maxBuffer: 16 * 1024 * 1024 },
			);
			if (res.status === 0 && res.stdout && res.stdout.length > 0) {
				return {
					bytes: new Uint8Array(res.stdout),
					format: "mp3",
					durationSec,
					loop,
				};
			}
		}

		return {
			bytes: wavBytes,
			format: "wav",
			durationSec,
			loop,
		};
	}
}

export default AudioCompiler;
