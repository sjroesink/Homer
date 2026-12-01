import { HomerConfig, Language } from "@homer/shared";
import { FetchLike } from "../decision/providers/jev.js";
import { TtsProvider, TtsSynthesisResult, resamplePcm16To16kMono } from "./types.js";

export class NoneTtsProvider implements TtsProvider {
  public readonly id = "none" as const;

  public async synthesize(): Promise<TtsSynthesisResult> {
    return { pcm16k: Buffer.alloc(0), latencyMs: 0, cached: true };
  }
}

export class OpenAiTtsProvider implements TtsProvider {
  public readonly id = "openai-tts" as const;
  private readonly fetchFn: FetchLike;

  constructor(fetchFn: FetchLike = fetch) {
    this.fetchFn = fetchFn;
  }

  public async synthesize(
    text: string,
    _language: Language,
    config: HomerConfig["tts"]
  ): Promise<TtsSynthesisResult> {
    const started = performance.now();
    const { apiKey, model, voice, baseUrl } = config.openaiTts;
    if (!apiKey.trim()) {
      throw new Error("OpenAI TTS API key is not configured");
    }

    const res = await this.fetchFn(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey.trim()}`
      },
      body: JSON.stringify({
        model,
        voice,
        input: text,
        response_format: "pcm"
      })
    });

    if (!res.ok) {
      throw new Error(
        `OpenAI TTS failed (${res.status}): ${(await res.text()).slice(0, 200)}`
      );
    }

    const pcm24k = Buffer.from(await res.arrayBuffer());
    const pcm16k = resamplePcm16To16kMono(pcm24k, 24000, 1);

    return {
      pcm16k,
      latencyMs: Math.round(performance.now() - started),
      cached: false
    };
  }
}
