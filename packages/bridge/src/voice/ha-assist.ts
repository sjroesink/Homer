import { HomerConfig, Language } from "@homer/shared";
import { DecodeAudioOptions, decodeAudioToPcm16kMono } from "./audio-decode.js";
import { SttProvider, SttSession, TtsProvider, TtsSynthesisResult } from "./types.js";

export interface HaAssistTransport {
  isConnected(): boolean;
  runSubscription(
    payload: Record<string, unknown>,
    onEvent: (event: Record<string, unknown>) => void,
    onError?: (err: Error) => void
  ): Promise<() => void>;
  sendBinary(data: Buffer): void;
  fetchCoreUrl(url: string): Promise<{ buffer: Buffer; contentType: string }>;
}

export type AudioDecoderFn = (
  input: Buffer,
  contentType?: string,
  opts?: DecodeAudioOptions
) => Promise<Buffer>;

export interface HaAssistProviderOptions {
  transport: HaAssistTransport;
  getPipelineId: () => string;
  decodeAudio?: AudioDecoderFn;
  timeoutMs?: number;
}

export class HaAssistSttProvider implements SttProvider {
  public readonly id = "ha-assist" as const;
  private readonly opts: HaAssistProviderOptions;

  constructor(opts: HaAssistProviderOptions) {
    this.opts = opts;
  }

  public async startSession(
    _language: Language,
    _config: HomerConfig["stt"]
  ): Promise<SttSession> {
    if (!this.opts.transport.isConnected()) {
      throw new Error("Home Assistant is not connected");
    }

    const transport = this.opts.transport;
    const pipelineId = this.opts.getPipelineId().trim();
    const timeoutMs = this.opts.timeoutMs ?? 20_000;

    let handlerId: number | null = null;
    const pendingChunks: Buffer[] = [];
    let pendingFinish = false;
    let finishSent = false;
    let aborted = false;
    let settled = false;
    let unsubscribe: (() => void) | null = null;

    let resolveTranscript!: (text: string) => void;
    let rejectTranscript!: (err: Error) => void;
    const transcriptPromise = new Promise<string>((resolve, reject) => {
      resolveTranscript = resolve;
      rejectTranscript = reject;
    });

    let finishTimer: NodeJS.Timeout | null = null;
    const cleanup = () => {
      if (finishTimer) {
        clearTimeout(finishTimer);
        finishTimer = null;
      }
      if (unsubscribe) {
        const fn = unsubscribe;
        unsubscribe = null;
        fn();
      }
    };

    const doneOk = (text: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveTranscript(text);
    };

    const doneErr = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectTranscript(err);
    };

    const sendPrefixed = (hid: number, pcm: Buffer) => {
      if (aborted || settled) return;
      const frame = Buffer.allocUnsafe(1 + pcm.length);
      frame[0] = hid & 0xff;
      pcm.copy(frame, 1);
      this.opts.transport.sendBinary(frame);
    };

    const sendTrailer = (hid: number) => {
      if (aborted || settled || finishSent) return;
      finishSent = true;
      this.opts.transport.sendBinary(Buffer.from([hid & 0xff]));
    };

    const payload: Record<string, unknown> = {
      type: "assist_pipeline/run",
      start_stage: "stt",
      end_stage: "stt",
      input: { sample_rate: 16000 },
      ...(pipelineId ? { pipeline: pipelineId } : {})
    };

    unsubscribe = await this.opts.transport.runSubscription(
      payload,
      (ev) => {
        if (aborted || settled) return;
        const evType = String(ev.type ?? "");
        const data = (ev.data ?? {}) as Record<string, unknown>;

        if (evType === "run-start") {
          const runnerData = data.runner_data as { stt_binary_handler_id?: number } | undefined;
          if (typeof runnerData?.stt_binary_handler_id === "number") {
            handlerId = runnerData.stt_binary_handler_id;
            for (const chunk of pendingChunks.splice(0)) {
              sendPrefixed(handlerId, chunk);
            }
            if (pendingFinish) {
              sendTrailer(handlerId);
            }
          }
          return;
        }

        if (evType === "stt-end") {
          const sttOut = data.stt_output as { text?: string } | undefined;
          doneOk(typeof sttOut?.text === "string" ? sttOut.text.trim() : "");
          return;
        }

        if (evType === "error") {
          const msg =
            typeof data.message === "string" && data.message.trim()
              ? data.message
              : typeof data.code === "string"
                ? data.code
                : "Home Assistant STT failed";
          doneErr(new Error(msg));
          return;
        }

        if (evType === "run-end") {
          // If run-end arrived without stt-end, treat as empty transcript
          doneOk("");
        }
      },
      (err) => {
        doneErr(err);
      }
    );

    return {
      pushAudio(pcm16kChunk: Buffer): void {
        if (aborted || settled || finishSent || pcm16kChunk.length === 0) return;
        if (handlerId !== null) {
          sendPrefixed(handlerId, pcm16kChunk);
        } else {
          pendingChunks.push(pcm16kChunk);
        }
      },
      finish(): Promise<string> {
        if (aborted) return Promise.resolve("");
        if (!settled) {
          if (handlerId !== null) {
            sendTrailer(handlerId);
          } else {
            pendingFinish = true;
          }
          if (!finishTimer) {
            finishTimer = setTimeout(() => {
              doneErr(new Error(`Home Assistant STT timed out after ${timeoutMs} ms`));
            }, timeoutMs);
          }
        }
        return transcriptPromise;
      },
      abort(): void {
        if (aborted) return;
        aborted = true;
        if (handlerId !== null && !finishSent && !settled) {
          try {
            finishSent = true;
            transport.sendBinary(Buffer.from([handlerId & 0xff]));
          } catch {
            // Ignore send error on abort
          }
        }
        doneOk("");
      }
    };
  }
}

export class HaAssistTtsProvider implements TtsProvider {
  public readonly id = "ha-assist" as const;
  private readonly opts: HaAssistProviderOptions;

  constructor(opts: HaAssistProviderOptions) {
    this.opts = opts;
  }

  public async synthesize(
    text: string,
    _language: Language,
    _config: HomerConfig["tts"]
  ): Promise<TtsSynthesisResult> {
    if (!text.trim()) {
      return { pcm16k: Buffer.alloc(0), latencyMs: 0, cached: false };
    }
    if (!this.opts.transport.isConnected()) {
      throw new Error("Home Assistant is not connected");
    }

    const started = performance.now();
    const pipelineId = this.opts.getPipelineId().trim();
    const timeoutMs = this.opts.timeoutMs ?? 20_000;
    const decodeAudio = this.opts.decodeAudio ?? decodeAudioToPcm16kMono;

    let unsubscribe: (() => void) | null = null;
    let timer: NodeJS.Timeout | null = null;

    const ttsOut = await new Promise<{ url: string; mimeType: string }>((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error, val?: { url: string; mimeType: string }) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (unsubscribe) {
          const fn = unsubscribe;
          unsubscribe = null;
          fn();
        }
        if (err) reject(err);
        else resolve(val!);
      };

      timer = setTimeout(() => {
        finish(new Error(`Home Assistant TTS timed out after ${timeoutMs} ms`));
      }, timeoutMs);

      const payload: Record<string, unknown> = {
        type: "assist_pipeline/run",
        start_stage: "tts",
        end_stage: "tts",
        input: { text },
        ...(pipelineId ? { pipeline: pipelineId } : {})
      };

      void this.opts.transport
        .runSubscription(
          payload,
          (ev) => {
            const evType = String(ev.type ?? "");
            const data = (ev.data ?? {}) as Record<string, unknown>;
            if (evType === "tts-end") {
              const out = data.tts_output as { url?: string; mime_type?: string } | undefined;
              if (out?.url) {
                finish(undefined, { url: out.url, mimeType: out.mime_type ?? "" });
              } else {
                finish(new Error("Home Assistant TTS returned no audio URL"));
              }
              return;
            }
            if (evType === "error") {
              const msg =
                typeof data.message === "string" && data.message.trim()
                  ? data.message
                  : typeof data.code === "string"
                    ? data.code
                    : "Home Assistant TTS failed";
              finish(new Error(msg));
              return;
            }
            if (evType === "run-end") {
              finish(new Error("Home Assistant TTS ended without audio"));
            }
          },
          (err) => finish(err)
        )
        .then((unsub) => {
          if (settled) unsub();
          else unsubscribe = unsub;
        })
        .catch((err) => finish(err instanceof Error ? err : new Error(String(err))));
    });

    const { buffer, contentType } = await this.opts.transport.fetchCoreUrl(ttsOut.url);
    const pcm16k = await decodeAudio(buffer, contentType || ttsOut.mimeType);

    return {
      pcm16k,
      latencyMs: Math.round(performance.now() - started),
      cached: false
    };
  }
}

export interface FullAssistIntentEvent {
  speech: string;
  isError: boolean;
  intentMs: number;
}

export interface FullAssistSummary {
  transcript: string;
  responseText: string;
  isError: boolean;
  errorMessage?: string;
  sttMs: number;
  intentMs: number;
  ttsMs: number;
}

export interface FullAssistTurnCallbacks {
  pipelineId?: string;
  decodeAudio?: AudioDecoderFn;
  timeoutMs?: number;
  onTranscript?: (transcript: string, sttMs: number) => void;
  onIntentResult?: (result: FullAssistIntentEvent) => void;
  onTtsAudio?: (pcm16k: Buffer, spokenText: string, ttsMs: number) => void;
  onError?: (message: string) => void;
  onComplete?: (summary: FullAssistSummary) => void;
}

export interface FullAssistTurnSession {
  pushAudio(pcm16kChunk: Buffer): void;
  finish(): void;
  abort(): void;
}

/**
 * Run a single full Home Assistant Assist turn (stt -> intent -> tts) for a BOX-3 satellite.
 */
export async function startFullHaAssistTurn(
  transport: HaAssistTransport,
  callbacks: FullAssistTurnCallbacks
): Promise<FullAssistTurnSession> {
  if (!transport.isConnected()) {
    throw new Error("Home Assistant is not connected");
  }

  const decodeAudio = callbacks.decodeAudio ?? decodeAudioToPcm16kMono;
  const timeoutMs = callbacks.timeoutMs ?? 25_000;
  const pipelineId = callbacks.pipelineId?.trim() ?? "";

  let handlerId: number | null = null;
  const pendingChunks: Buffer[] = [];
  let pendingFinish = false;
  let finishSent = false;
  let aborted = false;
  let completed = false;
  let unsubscribe: (() => void) | null = null;
  let finishTimer: NodeJS.Timeout | null = null;

  let eosAt = 0;
  let sttEndAt = 0;
  let intentEndAt = 0;
  let sttMs = 0;
  let intentMs = 0;
  let ttsMs = 0;
  let transcript = "";
  let responseText = "";
  let isError = false;
  let errorMessage: string | undefined;
  let pendingTtsWork: Promise<void> | null = null;

  const cleanup = () => {
    if (finishTimer) {
      clearTimeout(finishTimer);
      finishTimer = null;
    }
    if (unsubscribe) {
      const fn = unsubscribe;
      unsubscribe = null;
      fn();
    }
  };

  const finalize = async () => {
    if (completed || aborted) return;
    completed = true;
    cleanup();
    if (pendingTtsWork) {
      await pendingTtsWork;
    }
    callbacks.onComplete?.({
      transcript,
      responseText,
      isError,
      errorMessage,
      sttMs,
      intentMs,
      ttsMs
    });
  };

  const fail = (msg: string) => {
    if (completed || aborted) return;
    isError = true;
    errorMessage = msg;
    completed = true;
    cleanup();
    callbacks.onError?.(msg);
    callbacks.onComplete?.({
      transcript,
      responseText: responseText || msg,
      isError: true,
      errorMessage: msg,
      sttMs,
      intentMs,
      ttsMs
    });
  };

  const sendPrefixed = (hid: number, pcm: Buffer) => {
    if (aborted || completed) return;
    const frame = Buffer.allocUnsafe(1 + pcm.length);
    frame[0] = hid & 0xff;
    pcm.copy(frame, 1);
    transport.sendBinary(frame);
  };

  const sendTrailer = (hid: number) => {
    if (aborted || completed || finishSent) return;
    finishSent = true;
    eosAt = performance.now();
    transport.sendBinary(Buffer.from([hid & 0xff]));
  };

  const payload: Record<string, unknown> = {
    type: "assist_pipeline/run",
    start_stage: "stt",
    end_stage: "tts",
    input: { sample_rate: 16000 },
    ...(pipelineId ? { pipeline: pipelineId } : {})
  };

  unsubscribe = await transport.runSubscription(
    payload,
    (ev) => {
      if (aborted || completed) return;
      const evType = String(ev.type ?? "");
      const data = (ev.data ?? {}) as Record<string, unknown>;

      if (evType === "run-start") {
        const runnerData = data.runner_data as { stt_binary_handler_id?: number } | undefined;
        if (typeof runnerData?.stt_binary_handler_id === "number") {
          handlerId = runnerData.stt_binary_handler_id;
          for (const chunk of pendingChunks.splice(0)) {
            sendPrefixed(handlerId, chunk);
          }
          if (pendingFinish) {
            sendTrailer(handlerId);
          }
        }
        return;
      }

      if (evType === "stt-end") {
        sttEndAt = performance.now();
        sttMs = eosAt > 0 ? Math.max(0, Math.round(sttEndAt - eosAt)) : 0;
        const sttOut = data.stt_output as { text?: string } | undefined;
        transcript = typeof sttOut?.text === "string" ? sttOut.text.trim() : "";
        callbacks.onTranscript?.(transcript, sttMs);
        return;
      }

      if (evType === "intent-end") {
        intentEndAt = performance.now();
        const base = sttEndAt || eosAt || intentEndAt;
        intentMs = Math.max(0, Math.round(intentEndAt - base));
        const intentOut = data.intent_output as
          | {
              response?: {
                response_type?: string;
                speech?: { plain?: { speech?: string } };
              };
            }
          | undefined;
        const speech = intentOut?.response?.speech?.plain?.speech?.trim() ?? "";
        const respType = intentOut?.response?.response_type ?? "";
        responseText = speech;
        isError = respType === "error";
        if (isError && speech) {
          errorMessage = speech;
        }
        callbacks.onIntentResult?.({ speech, isError, intentMs });
        return;
      }

      if (evType === "tts-end") {
        const ttsStart = intentEndAt || sttEndAt || performance.now();
        const out = data.tts_output as { url?: string; mime_type?: string } | undefined;
        if (out?.url) {
          const audioUrl = out.url;
          const mimeType = out.mime_type ?? "";
          pendingTtsWork = (async () => {
            try {
              const { buffer, contentType } = await transport.fetchCoreUrl(audioUrl);
              const pcm16k = await decodeAudio(buffer, contentType || mimeType);
              ttsMs = Math.max(0, Math.round(performance.now() - ttsStart));
              if (!aborted && pcm16k.length > 0) {
                callbacks.onTtsAudio?.(pcm16k, responseText, ttsMs);
              }
            } catch {
              // TTS failure is non-fatal after intent execution
              ttsMs = Math.max(0, Math.round(performance.now() - ttsStart));
            }
          })();
        }
        return;
      }

      if (evType === "error") {
        const msg =
          typeof data.message === "string" && data.message.trim()
            ? data.message
            : typeof data.code === "string"
              ? data.code
              : "Home Assistant Assist pipeline error";
        fail(msg);
        return;
      }

      if (evType === "run-end") {
        void finalize();
      }
    },
    (err) => {
      fail(err.message);
    }
  );

  return {
    pushAudio(pcm16kChunk: Buffer): void {
      if (aborted || completed || finishSent || pcm16kChunk.length === 0) return;
      if (handlerId !== null) {
        sendPrefixed(handlerId, pcm16kChunk);
      } else {
        pendingChunks.push(pcm16kChunk);
      }
    },
    finish(): void {
      if (aborted || completed) return;
      if (handlerId !== null) {
        sendTrailer(handlerId);
      } else {
        pendingFinish = true;
      }
      if (!finishTimer) {
        finishTimer = setTimeout(() => {
          fail(`Home Assistant Assist timed out after ${timeoutMs} ms`);
        }, timeoutMs);
      }
    },
    abort(): void {
      if (aborted) return;
      aborted = true;
      if (handlerId !== null && !finishSent && !completed) {
        try {
          finishSent = true;
          transport.sendBinary(Buffer.from([handlerId & 0xff]));
        } catch {
          // Ignore send errors on abort
        }
      }
      cleanup();
    }
  };
}
