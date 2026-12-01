import WebSocket from "ws";
import { HomerConfig, Language, SttProviderId } from "@homer/shared";
import { FetchLike } from "../decision/providers/jev.js";
import { SttProvider, SttSession, pcm16MonoToWav } from "./types.js";

export class DeepgramStreamingSttProvider implements SttProvider {
  public readonly id = "deepgram" as const;

  public async startSession(
    language: Language,
    config: HomerConfig["stt"]
  ): Promise<SttSession> {
    const { apiKey, model, endpoint } = config.deepgram;
    if (!apiKey.trim()) {
      throw new Error("Deepgram API key is not configured");
    }

    const url = new URL(endpoint);
    url.searchParams.set("encoding", "linear16");
    url.searchParams.set("sample_rate", "16000");
    url.searchParams.set("channels", "1");
    url.searchParams.set("model", model);
    url.searchParams.set("language", language);
    url.searchParams.set("smart_format", "true");
    url.searchParams.set("interim_results", "true");

    const ws = new WebSocket(url.toString(), {
      headers: { Authorization: `Token ${apiKey.trim()}` }
    });

    const pendingChunks: Buffer[] = [];
    const finalSegments: string[] = [];
    let latestInterim = "";
    let opened = false;
    let closed = false;
    let finishResolver: ((text: string) => void) | null = null;
    let finishRejecter: ((err: Error) => void) | null = null;
    let lastError: Error | null = null;

    const buildTranscript = () =>
      (finalSegments.join(" ").trim() || latestInterim.trim()).trim();

    ws.on("open", () => {
      opened = true;
      for (const chunk of pendingChunks.splice(0)) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(chunk);
        }
      }
    });

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf8")) as {
          type?: string;
          is_final?: boolean;
          channel?: { alternatives?: Array<{ transcript?: string }> };
        };
        const transcript = msg.channel?.alternatives?.[0]?.transcript?.trim() ?? "";
        if (transcript) {
          if (msg.is_final) {
            finalSegments.push(transcript);
            latestInterim = "";
          } else {
            latestInterim = transcript;
          }
        }
      } catch {
        // Ignore non-JSON frames
      }
    });

    ws.on("error", (err) => {
      lastError = err;
      finishRejecter?.(err);
    });

    ws.on("close", () => {
      closed = true;
      if (finishResolver) {
        if (lastError && !buildTranscript()) {
          finishRejecter?.(lastError);
        } else {
          finishResolver(buildTranscript());
        }
        finishResolver = null;
        finishRejecter = null;
      }
    });

    return {
      pushAudio(pcm16kChunk: Buffer): void {
        if (closed || pcm16kChunk.length === 0) return;
        if (opened && ws.readyState === WebSocket.OPEN) {
          ws.send(pcm16kChunk);
        } else {
          pendingChunks.push(pcm16kChunk);
        }
      },
      finish(): Promise<string> {
        if (closed) {
          if (lastError && !buildTranscript()) return Promise.reject(lastError);
          return Promise.resolve(buildTranscript());
        }

        const sendFinalize = () => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "Finalize" }));
            ws.send(JSON.stringify({ type: "CloseStream" }));
          }
        };

        if (opened) {
          sendFinalize();
        } else {
          ws.once("open", sendFinalize);
        }

        return new Promise<string>((resolve, reject) => {
          const timer = setTimeout(() => {
            ws.close();
            resolve(buildTranscript());
          }, 5000);

          finishResolver = (text) => {
            clearTimeout(timer);
            resolve(text);
          };
          finishRejecter = (err) => {
            clearTimeout(timer);
            reject(err);
          };
        });
      },
      abort(): void {
        closed = true;
        ws.close();
      }
    };
  }
}

export class MultipartWhisperSttProvider implements SttProvider {
  public readonly id: Extract<SttProviderId, "groq" | "openai-whisper">;
  private readonly fetchFn: FetchLike;

  constructor(
    id: Extract<SttProviderId, "groq" | "openai-whisper">,
    fetchFn: FetchLike = fetch
  ) {
    this.id = id;
    this.fetchFn = fetchFn;
  }

  public async startSession(
    language: Language,
    config: HomerConfig["stt"]
  ): Promise<SttSession> {
    const providerCfg = this.id === "groq" ? config.groq : config.openaiWhisper;
    if (!providerCfg.apiKey.trim()) {
      throw new Error(`${this.id} API key is not configured`);
    }

    const chunks: Buffer[] = [];
    let aborted = false;

    return {
      pushAudio(pcm16kChunk: Buffer): void {
        if (!aborted && pcm16kChunk.length > 0) {
          chunks.push(pcm16kChunk);
        }
      },
      finish: async (): Promise<string> => {
        if (aborted) return "";
        const wav = pcm16MonoToWav(Buffer.concat(chunks), 16000);
        const form = new FormData();
        form.append(
          "file",
          new Blob([new Uint8Array(wav)], { type: "audio/wav" }),
          "audio.wav"
        );
        form.append("model", providerCfg.model);
        form.append("language", language);
        form.append("response_format", "json");

        const res = await this.fetchFn(providerCfg.baseUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${providerCfg.apiKey.trim()}`
          },
          body: form
        });

        if (!res.ok) {
          throw new Error(
            `${this.id} STT failed (${res.status}): ${(await res.text()).slice(0, 200)}`
          );
        }

        const json = (await res.json()) as { text?: string };
        return (json.text ?? "").trim();
      },
      abort(): void {
        aborted = true;
        chunks.length = 0;
      }
    };
  }
}
