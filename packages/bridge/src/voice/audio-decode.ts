import { spawn } from "node:child_process";
import { resamplePcm16To16kMono } from "./types.js";

export interface ParsedPcmWav {
  pcm: Buffer;
  sampleRate: number;
  channels: number;
}

/**
 * Parse an uncompressed 16-bit PCM RIFF/WAVE buffer without spawning an external process.
 * Returns null if the input is not a standard 16-bit PCM WAV file.
 */
export function parsePcmWav(buffer: Buffer): ParsedPcmWav | null {
  if (buffer.length < 44) return null;
  if (buffer.toString("ascii", 0, 4) !== "RIFF") return null;
  if (buffer.toString("ascii", 8, 12) !== "WAVE") return null;

  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataBuf: Buffer | null = null;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;
    const chunkDataEnd = Math.min(buffer.length, chunkDataStart + chunkSize);

    if (chunkId === "fmt " && chunkSize >= 16 && chunkDataStart + 16 <= buffer.length) {
      audioFormat = buffer.readUInt16LE(chunkDataStart);
      channels = buffer.readUInt16LE(chunkDataStart + 2);
      sampleRate = buffer.readUInt32LE(chunkDataStart + 4);
      bitsPerSample = buffer.readUInt16LE(chunkDataStart + 14);
    } else if (chunkId === "data") {
      dataBuf = buffer.subarray(chunkDataStart, chunkDataEnd);
      break;
    }

    // Chunks are word-aligned (padded to even byte boundary)
    offset = chunkDataStart + chunkSize + (chunkSize % 2);
  }

  if (
    audioFormat !== 1 ||
    bitsPerSample !== 16 ||
    (channels !== 1 && channels !== 2) ||
    sampleRate < 8000 ||
    sampleRate > 96000 ||
    !dataBuf
  ) {
    return null;
  }

  return { pcm: dataBuf, sampleRate, channels };
}

export interface DecodeAudioOptions {
  ffmpegPath?: string;
  timeoutMs?: number;
}

/**
 * Decode arbitrary audio (WAV, MP3, OGG, FLAC, Opus) into 16 kHz 16-bit little-endian mono PCM.
 * Uses a zero-overhead pure-JS fast path for 16-bit PCM WAV, and ffmpeg stdio piping for MP3/other codecs.
 */
export async function decodeAudioToPcm16kMono(
  input: Buffer,
  _contentType?: string,
  opts: DecodeAudioOptions = {}
): Promise<Buffer> {
  if (input.length === 0) return Buffer.alloc(0);

  const wav = parsePcmWav(input);
  if (wav) {
    return resamplePcm16To16kMono(wav.pcm, wav.sampleRate, wav.channels);
  }

  const ffmpegBin = opts.ffmpegPath ?? process.env.FFMPEG_PATH ?? "ffmpeg";
  const timeoutMs = opts.timeoutMs ?? 15_000;

  return new Promise<Buffer>((resolve, reject) => {
    const proc = spawn(
      ffmpegBin,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        "-f",
        "s16le",
        "-acodec",
        "pcm_s16le",
        "-ac",
        "1",
        "-ar",
        "16000",
        "pipe:1"
      ],
      { stdio: ["pipe", "pipe", "pipe"] }
    );

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill("SIGKILL");
      reject(new Error(`ffmpeg audio decode timed out after ${timeoutMs} ms`));
    }, timeoutMs);

    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    proc.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
    proc.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));

    proc.on("error", (err) => {
      finishErr(new Error(`ffmpeg spawn failed (${ffmpegBin}): ${err.message}`));
    });

    proc.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const stderr = Buffer.concat(errChunks).toString("utf8").trim();
        reject(
          new Error(`ffmpeg decode exited with code ${code}${stderr ? `: ${stderr.slice(0, 200)}` : ""}`)
        );
        return;
      }
      resolve(Buffer.concat(outChunks));
    });

    proc.stdin.on("error", () => {
      // Ignore EPIPE when ffmpeg closes stdin early
    });
    proc.stdin.end(input);
  });
}
