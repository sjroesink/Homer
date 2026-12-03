import { describe, expect, it } from "vitest";
import { HomerConfigSchema } from "@homer/shared";
import { decodeAudioToPcm16kMono, parsePcmWav } from "./audio-decode.js";
import {
  HaAssistSttProvider,
  HaAssistTransport,
  HaAssistTtsProvider,
  startFullHaAssistTurn
} from "./ha-assist.js";
import { pcm16MonoToWav } from "./types.js";

function createMockTransport(
  onRun: (
    payload: Record<string, unknown>,
    emit: (ev: Record<string, unknown>) => void
  ) => void,
  fetchResp?: { buffer: Buffer; contentType: string }
): {
  transport: HaAssistTransport;
  binaries: Buffer[];
  lastPayload: () => Record<string, unknown> | null;
  triggerBinary: (fn: (buf: Buffer) => void) => void;
} {
  const binaries: Buffer[] = [];
  let lastPayload: Record<string, unknown> | null = null;
  let binaryHandler: ((buf: Buffer) => void) | null = null;

  const transport: HaAssistTransport = {
    isConnected: () => true,
    async runSubscription(payload, onEvent) {
      lastPayload = payload;
      queueMicrotask(() => onRun(payload, onEvent));
      return () => undefined;
    },
    sendBinary(buf) {
      binaries.push(buf);
      binaryHandler?.(buf);
    },
    async fetchCoreUrl() {
      return (
        fetchResp ?? {
          buffer: pcm16MonoToWav(Buffer.alloc(320, 7), 16000),
          contentType: "audio/wav"
        }
      );
    }
  };

  return {
    transport,
    binaries,
    lastPayload: () => lastPayload,
    triggerBinary: (fn) => {
      binaryHandler = fn;
    }
  };
}

describe("audio-decode & HA Assist voice providers", () => {
  it("decodes 16-bit PCM WAV directly in JS and resamples to 16kHz mono", async () => {
    const raw = Buffer.alloc(640);
    for (let i = 0; i < 320; i++) {
      raw.writeInt16LE(i * 10, i * 2);
    }
    const wav = pcm16MonoToWav(raw, 16000);
    const parsed = parsePcmWav(wav);
    expect(parsed).not.toBeNull();
    expect(parsed?.sampleRate).toBe(16000);
    expect(parsed?.channels).toBe(1);

    const decoded = await decodeAudioToPcm16kMono(wav, "audio/wav");
    expect(decoded.equals(raw)).toBe(true);
  });

  it("streams buffered PCM audio with handler ID prefix in HaAssistSttProvider", async () => {
    let emitEvent: ((ev: Record<string, unknown>) => void) | null = null;
    const mock = createMockTransport((_payload, emit) => {
      emitEvent = emit;
      emit({ type: "run-start", data: { runner_data: { stt_binary_handler_id: 3 } } });
    });

    mock.triggerBinary((buf) => {
      if (buf.length === 1 && buf[0] === 3) {
        emitEvent?.({
          type: "stt-end",
          data: { stt_output: { text: "Zet alle verlichting uit" } }
        });
        emitEvent?.({ type: "run-end", data: {} });
      }
    });

    const provider = new HaAssistSttProvider({
      transport: mock.transport,
      getPipelineId: () => "ha-cloud-nl"
    });
    const cfg = HomerConfigSchema.parse({});
    const session = await provider.startSession("nl", cfg.stt);
    session.pushAudio(Buffer.from([10, 20, 30, 40]));
    const transcript = await session.finish();

    expect(transcript).toBe("Zet alle verlichting uit");
    expect(mock.lastPayload()).toMatchObject({
      type: "assist_pipeline/run",
      start_stage: "stt",
      end_stage: "stt",
      pipeline: "ha-cloud-nl"
    });
    expect(mock.binaries[0]).toEqual(Buffer.from([3, 10, 20, 30, 40]));
    expect(mock.binaries[1]).toEqual(Buffer.from([3]));
  });

  it("synthesizes audio via HaAssistTtsProvider and decodes non-WAV via injected decoder", async () => {
    const fakeMp3 = Buffer.from("ID3fake-mp3-bytes");
    const mock = createMockTransport(
      (_payload, emit) => {
        emit({
          type: "tts-end",
          data: {
            tts_output: {
              url: "/api/tts_proxy/colette.mp3",
              mime_type: "audio/mpeg"
            }
          }
        });
        emit({ type: "run-end", data: {} });
      },
      { buffer: fakeMp3, contentType: "audio/mpeg" }
    );

    let receivedMime = "";
    const provider = new HaAssistTtsProvider({
      transport: mock.transport,
      getPipelineId: () => "",
      decodeAudio: async (_buf, mime) => {
        receivedMime = mime ?? "";
        return Buffer.alloc(640, 42);
      }
    });

    const cfg = HomerConfigSchema.parse({});
    const result = await provider.synthesize("Alle verlichting staat aan", "nl", cfg.tts);

    expect(receivedMime).toBe("audio/mpeg");
    expect(result.pcm16k.length).toBe(640);
    // Empty pipelineId should omit 'pipeline' so HA uses its preferred pipeline
    expect(mock.lastPayload()).not.toHaveProperty("pipeline");
  });

  it("runs a full stt -> intent -> tts turn with ordered callbacks and handles error events", async () => {
    const events: string[] = [];
    let emitEvent: ((ev: Record<string, unknown>) => void) | null = null;
    const mock = createMockTransport((_payload, emit) => {
      emitEvent = emit;
      emit({ type: "run-start", data: { runner_data: { stt_binary_handler_id: 5 } } });
    });

    mock.triggerBinary((buf) => {
      if (buf.length === 1 && buf[0] === 5) {
        emitEvent?.({
          type: "stt-end",
          data: { stt_output: { text: "Zet woonkamer aan" } }
        });
        emitEvent?.({
          type: "intent-end",
          data: {
            intent_output: {
              response: {
                response_type: "action_done",
                speech: { plain: { speech: "Woonkamer staat aan" } }
              }
            }
          }
        });
        emitEvent?.({
          type: "tts-end",
          data: { tts_output: { url: "/api/tts_proxy/out.wav", mime_type: "audio/wav" } }
        });
        emitEvent?.({ type: "run-end", data: {} });
      }
    });

    const done = new Promise<void>((resolve) => {
      void startFullHaAssistTurn(mock.transport, {
        pipelineId: "preferred",
        onTranscript: (t) => events.push(`stt:${t}`),
        onIntentResult: (r) => events.push(`intent:${r.isError ? "err" : "ok"}:${r.speech}`),
        onTtsAudio: (pcm) => events.push(`tts:${pcm.length}`),
        onComplete: (summary) => {
          events.push(`done:${summary.responseText}`);
          resolve();
        }
      }).then((session) => {
        session.pushAudio(Buffer.alloc(320));
        session.finish();
      });
    });

    await done;
    expect(events).toEqual([
      "stt:Zet woonkamer aan",
      "intent:ok:Woonkamer staat aan",
      "tts:320",
      "done:Woonkamer staat aan"
    ]);

    // Error flow
    const errEvents: string[] = [];
    const errMock = createMockTransport((_payload, emit) => {
      emit({
        type: "error",
        data: { code: "stt-no-text-recognized", message: "No speech detected" }
      });
    });
    const errDone = new Promise<void>((resolve) => {
      void startFullHaAssistTurn(errMock.transport, {
        onError: (m) => errEvents.push(`err:${m}`),
        onComplete: (s) => {
          errEvents.push(`complete:${s.isError}`);
          resolve();
        }
      });
    });
    await errDone;
    expect(errEvents).toEqual(["err:No speech detected", "complete:true"]);
  });
});
