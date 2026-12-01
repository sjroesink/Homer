import { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { HomerConfigSchema } from "@homer/shared";
import { DeepgramStreamingSttProvider, MultipartWhisperSttProvider } from "./cloud-stt.js";
import { NoneTtsProvider, OpenAiTtsProvider } from "./cloud-tts.js";

const servers: WebSocketServer[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.close(() => resolve());
        })
    )
  );
});

describe("Cloud STT and TTS providers", () => {
  it("streams PCM audio live to Deepgram WebSocket and receives final transcript", async () => {
    let receivedBinaryBytes = 0;
    let authHeader = "";

    const wss = new WebSocketServer({ port: 0 });
    servers.push(wss);
    const port = (wss.address() as AddressInfo).port;

    wss.on("connection", (ws, req) => {
      authHeader = String(req.headers.authorization ?? "");
      ws.on("message", (data, isBinary) => {
        if (isBinary) {
          receivedBinaryBytes += (data as Buffer).length;
        } else {
          const msg = JSON.parse(data.toString("utf8")) as { type?: string };
          if (msg.type === "Finalize") {
            ws.send(
              JSON.stringify({
                is_final: true,
                channel: { alternatives: [{ transcript: "Doe de woonkamer uit" }] }
              })
            );
          } else if (msg.type === "CloseStream") {
            ws.close();
          }
        }
      });
    });

    const cfg = HomerConfigSchema.parse({
      stt: {
        activeProvider: "deepgram",
        deepgram: {
          apiKey: "dg_test_key",
          endpoint: `ws://127.0.0.1:${port}/v1/listen`
        }
      }
    }).stt;

    const provider = new DeepgramStreamingSttProvider();
    const session = await provider.startSession("nl", cfg);
    session.pushAudio(Buffer.alloc(640, 3));
    session.pushAudio(Buffer.alloc(640, 4));
    const transcript = await session.finish();

    expect(authHeader).toBe("Token dg_test_key");
    expect(receivedBinaryBytes).toBe(1280);
    expect(transcript).toBe("Doe de woonkamer uit");
  });

  it("uploads buffered WAV audio to Groq Whisper fallback", async () => {
    let sawFormData = false;
    const mockFetch: typeof fetch = async (_url, init) => {
      sawFormData = init?.body instanceof FormData;
      return new Response(JSON.stringify({ text: "Turn on kitchen lights" }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    };

    const cfg = HomerConfigSchema.parse({
      stt: { activeProvider: "groq", groq: { apiKey: "gsk_test" } }
    }).stt;

    const provider = new MultipartWhisperSttProvider("groq", mockFetch);
    const session = await provider.startSession("en", cfg);
    session.pushAudio(Buffer.alloc(1600));
    const text = await session.finish();

    expect(sawFormData).toBe(true);
    expect(text).toBe("Turn on kitchen lights");
  });

  it("synthesizes via OpenAI TTS (24kHz -> 16kHz) and supports none TTS", async () => {
    const mockFetch: typeof fetch = async () => {
      // 2400 samples at 24kHz = 100ms -> resampled to 1600 samples = 3200 bytes
      const pcm24k = Buffer.alloc(2400 * 2);
      return new Response(pcm24k, { status: 200 });
    };

    const cfg = HomerConfigSchema.parse({
      tts: { openaiTts: { apiKey: "sk-tts-test" } }
    }).tts;

    const openaiTts = new OpenAiTtsProvider(mockFetch);
    const res = await openaiTts.synthesize("Gedaan", "nl", cfg);
    expect(res.pcm16k.length).toBe(3200);

    const noneTts = new NoneTtsProvider();
    const empty = await noneTts.synthesize();
    expect(empty.pcm16k.length).toBe(0);
  });
});
