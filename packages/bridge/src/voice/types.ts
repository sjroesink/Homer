import { HomerConfig, Language, SttProviderId, TtsProviderId } from "@homer/shared";

export interface SttSession {
  pushAudio(pcm16kChunk: Buffer): void;
  finish(): Promise<string>;
  abort(): void;
}

export interface SttProvider {
  readonly id: SttProviderId;
  startSession(language: Language, config: HomerConfig["stt"]): Promise<SttSession>;
}

export interface TtsSynthesisResult {
  pcm16k: Buffer;
  latencyMs: number;
  cached: boolean;
}

export interface TtsProvider {
  readonly id: TtsProviderId;
  synthesize(
    text: string,
    language: Language,
    config: HomerConfig["tts"]
  ): Promise<TtsSynthesisResult>;
}

/**
 * Resample 16-bit signed little-endian PCM (1 or 2 channels) to 16 kHz mono PCM16.
 */
export function resamplePcm16To16kMono(
  input: Buffer,
  srcRate: number,
  srcChannels: number
): Buffer {
  if (input.length === 0) return Buffer.alloc(0);

  // Downmix stereo -> mono if needed
  let mono: Int16Array;
  if (srcChannels === 2) {
    const frames = Math.floor(input.length / 4);
    mono = new Int16Array(frames);
    for (let i = 0; i < frames; i++) {
      const l = input.readInt16LE(i * 4);
      const r = input.readInt16LE(i * 4 + 2);
      mono[i] = Math.round((l + r) / 2);
    }
  } else {
    const samples = Math.floor(input.length / 2);
    mono = new Int16Array(samples);
    for (let i = 0; i < samples; i++) {
      mono[i] = input.readInt16LE(i * 2);
    }
  }

  const dstRate = 16000;
  if (srcRate === dstRate || mono.length === 0) {
    const out = Buffer.allocUnsafe(mono.length * 2);
    for (let i = 0; i < mono.length; i++) {
      out.writeInt16LE(mono[i]!, i * 2);
    }
    return out;
  }

  const ratio = srcRate / dstRate;
  const outLength = Math.max(1, Math.floor(mono.length / ratio));
  const out = Buffer.allocUnsafe(outLength * 2);

  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = mono[idx] ?? 0;
    const s1 = mono[Math.min(idx + 1, mono.length - 1)] ?? s0;
    const interpolated = Math.max(-32768, Math.min(32767, Math.round(s0 + (s1 - s0) * frac)));
    out.writeInt16LE(interpolated, i * 2);
  }

  return out;
}

export function pcm16MonoToWav(pcm: Buffer, sampleRate = 16000): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * 2;
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
