import net from "node:net";
import { HomerConfig, Language } from "@homer/shared";
import {
  SttProvider,
  SttSession,
  TtsProvider,
  TtsSynthesisResult,
  resamplePcm16To16kMono
} from "./types.js";

export interface WyomingEvent {
  type: string;
  data?: Record<string, unknown>;
  payload?: Buffer;
}

export function encodeWyomingEvent(event: WyomingEvent): Buffer {
  const payload = event.payload ?? Buffer.alloc(0);
  const dataBuf = event.data ? Buffer.from(JSON.stringify(event.data), "utf8") : Buffer.alloc(0);
  const header: Record<string, unknown> = {
    type: event.type,
    version: "1.5.2"
  };
  if (dataBuf.length > 0) {
    header.data_length = dataBuf.length;
  }
  if (payload.length > 0) {
    header.payload_length = payload.length;
  }
  const headerBuf = Buffer.from(`${JSON.stringify(header)}\n`, "utf8");
  return Buffer.concat([headerBuf, dataBuf, payload]);
}

export class WyomingParser {
  private buffer: Buffer = Buffer.alloc(0);

  public push(chunk: Buffer): WyomingEvent[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const events: WyomingEvent[] = [];

    while (true) {
      const nlIdx = this.buffer.indexOf(0x0a);
      if (nlIdx === -1) break;

      const headerLine = this.buffer.subarray(0, nlIdx).toString("utf8");
      const header = JSON.parse(headerLine) as {
        type: string;
        data?: Record<string, unknown>;
        data_length?: number;
        payload_length?: number;
      };

      const dataLen = header.data_length ?? 0;
      const payloadLen = header.payload_length ?? 0;
      const totalLen = nlIdx + 1 + dataLen + payloadLen;
      if (this.buffer.length < totalLen) {
        break;
      }

      let data: Record<string, unknown> | undefined = header.data;
      const dataStart = nlIdx + 1;
      if (dataLen > 0) {
        const parsedData = JSON.parse(
          this.buffer.subarray(dataStart, dataStart + dataLen).toString("utf8")
        ) as Record<string, unknown>;
        data = data ? { ...data, ...parsedData } : parsedData;
      }

      const payloadStart = dataStart + dataLen;
      const payload =
        payloadLen > 0
          ? Buffer.from(this.buffer.subarray(payloadStart, payloadStart + payloadLen))
          : undefined;

      events.push({ type: header.type, data, payload });
      this.buffer = this.buffer.subarray(totalLen);
    }

    return events;
  }
}

function connectTcp(host: string, port: number, timeoutMs = 4000): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Wyoming connection to ${host}:${port} timed out`));
    }, timeoutMs);

    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

export class WyomingSttProvider implements SttProvider {
  public readonly id = "wyoming" as const;

  public async startSession(
    language: Language,
    config: HomerConfig["stt"]
  ): Promise<SttSession> {
    const { host, port } = config.wyoming;
    const socket = await connectTcp(host, port);
    const parser = new WyomingParser();

    let finished = false;
    let resolveTranscript: ((text: string) => void) | null = null;
    let rejectTranscript: ((err: Error) => void) | null = null;
    let resolvedText: string | null = null;
    let pendingErr: Error | null = null;

    socket.on("data", (chunk: Buffer) => {
      try {
        for (const ev of parser.push(chunk)) {
          if (ev.type === "transcript") {
            const text = String(ev.data?.text ?? "").trim();
            resolvedText = text;
            resolveTranscript?.(text);
            socket.end();
          } else if (ev.type === "error") {
            const err = new Error(String(ev.data?.text ?? "Wyoming STT error"));
            pendingErr = err;
            rejectTranscript?.(err);
            socket.destroy();
          }
        }
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err));
        pendingErr = e;
        rejectTranscript?.(e);
        socket.destroy();
      }
    });

    socket.on("error", (err) => {
      pendingErr = err;
      rejectTranscript?.(err);
    });

    socket.on("close", () => {
      if (resolvedText === null && !pendingErr && rejectTranscript) {
        rejectTranscript(new Error("Wyoming STT socket closed before transcript"));
      }
    });

    socket.write(encodeWyomingEvent({ type: "transcribe", data: { language } }));
    socket.write(
      encodeWyomingEvent({
        type: "audio-start",
        data: { rate: 16000, width: 2, channels: 1 }
      })
    );

    return {
      pushAudio(pcm16kChunk: Buffer): void {
        if (finished || pcm16kChunk.length === 0 || socket.destroyed) return;
        socket.write(
          encodeWyomingEvent({
            type: "audio-chunk",
            data: { rate: 16000, width: 2, channels: 1 },
            payload: pcm16kChunk
          })
        );
      },
      finish(): Promise<string> {
        if (finished) {
          return Promise.resolve(resolvedText ?? "");
        }
        finished = true;
        if (!socket.destroyed) {
          socket.write(encodeWyomingEvent({ type: "audio-stop" }));
        }
        if (resolvedText !== null) {
          return Promise.resolve(resolvedText);
        }
        if (pendingErr) {
          return Promise.reject(pendingErr);
        }
        return new Promise<string>((resolve, reject) => {
          const timer = setTimeout(() => {
            socket.destroy();
            reject(new Error("Wyoming STT timed out waiting for transcript"));
          }, 10000);
          resolveTranscript = (text) => {
            clearTimeout(timer);
            resolve(text);
          };
          rejectTranscript = (err) => {
            clearTimeout(timer);
            reject(err);
          };
        });
      },
      abort(): void {
        finished = true;
        socket.destroy();
      }
    };
  }
}

export class WyomingPiperTtsProvider implements TtsProvider {
  public readonly id = "wyoming-piper" as const;
  private readonly cache = new Map<string, Buffer>();
  private readonly maxCacheEntries: number;

  constructor(maxCacheEntries = 64) {
    this.maxCacheEntries = maxCacheEntries;
  }

  public async synthesize(
    text: string,
    language: Language,
    config: HomerConfig["tts"]
  ): Promise<TtsSynthesisResult> {
    const started = performance.now();
    const trimmed = text.trim();
    if (!trimmed) {
      return { pcm16k: Buffer.alloc(0), latencyMs: 0, cached: true };
    }

    const { host, port, voice } = config.wyomingPiper;
    const cacheKey = `${language}:${voice}:${trimmed}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      // Refresh LRU ordering
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return {
        pcm16k: cached,
        latencyMs: Math.round(performance.now() - started),
        cached: true
      };
    }

    const socket = await connectTcp(host, port);
    const parser = new WyomingParser();

    const chunks: Buffer[] = [];
    let srcRate = 22050;
    let srcChannels = 1;

    const pcm = await new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error("Wyoming Piper TTS timed out"));
      }, 8000);

      socket.on("data", (chunk: Buffer) => {
        try {
          for (const ev of parser.push(chunk)) {
            if (ev.type === "audio-start") {
              if (typeof ev.data?.rate === "number") srcRate = ev.data.rate;
              if (typeof ev.data?.channels === "number") srcChannels = ev.data.channels;
            } else if (ev.type === "audio-chunk" && ev.payload) {
              if (typeof ev.data?.rate === "number") srcRate = ev.data.rate;
              if (typeof ev.data?.channels === "number") srcChannels = ev.data.channels;
              chunks.push(ev.payload);
            } else if (ev.type === "audio-stop") {
              clearTimeout(timer);
              socket.end();
              const combined = Buffer.concat(chunks);
              resolve(resamplePcm16To16kMono(combined, srcRate, srcChannels));
            } else if (ev.type === "error") {
              clearTimeout(timer);
              socket.destroy();
              reject(new Error(String(ev.data?.text ?? "Wyoming Piper error")));
            }
          }
        } catch (err) {
          clearTimeout(timer);
          socket.destroy();
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });

      socket.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });

      const synthData: Record<string, unknown> = { text: trimmed };
      if (voice.trim()) {
        synthData.voice = { name: voice.trim() };
      }
      socket.write(encodeWyomingEvent({ type: "synthesize", data: synthData }));
    });

    if (trimmed.length <= 80) {
      if (this.cache.size >= this.maxCacheEntries) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey) this.cache.delete(oldestKey);
      }
      this.cache.set(cacheKey, pcm);
    }

    return {
      pcm16k: pcm,
      latencyMs: Math.round(performance.now() - started),
      cached: false
    };
  }
}
