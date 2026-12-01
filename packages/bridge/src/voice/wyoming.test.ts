import net, { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { HomerConfigSchema } from "@homer/shared";
import {
  WyomingParser,
  WyomingPiperTtsProvider,
  WyomingSttProvider,
  encodeWyomingEvent
} from "./wyoming.js";

const servers: net.Server[] = [];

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

describe("Wyoming TCP STT & TTS client", () => {
  it("streams PCM audio to mock Wyoming Whisper and returns transcript", async () => {
    let receivedAudioBytes = 0;
    let receivedLanguage = "";

    const server = net.createServer((socket) => {
      const parser = new WyomingParser();
      socket.on("data", (chunk: Buffer) => {
        for (const ev of parser.push(chunk)) {
          if (ev.type === "transcribe") {
            receivedLanguage = String(ev.data?.language ?? "");
          } else if (ev.type === "audio-chunk" && ev.payload) {
            receivedAudioBytes += ev.payload.length;
          } else if (ev.type === "audio-stop") {
            socket.write(
              encodeWyomingEvent({
                type: "transcript",
                data: { text: "Zet de keukenlamp aan" }
              })
            );
          }
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;

    const cfg = HomerConfigSchema.parse({
      stt: { wyoming: { host: "127.0.0.1", port } }
    }).stt;

    const stt = new WyomingSttProvider();
    const session = await stt.startSession("nl", cfg);
    session.pushAudio(Buffer.alloc(640, 1));
    session.pushAudio(Buffer.alloc(640, 2));
    const transcript = await session.finish();

    expect(transcript).toBe("Zet de keukenlamp aan");
    expect(receivedLanguage).toBe("nl");
    expect(receivedAudioBytes).toBe(1280);
  });

  it("synthesizes via mock Wyoming Piper, resamples 22050Hz -> 16000Hz, and caches repeated phrases", async () => {
    let synthCalls = 0;

    const server = net.createServer((socket) => {
      const parser = new WyomingParser();
      socket.on("data", (chunk: Buffer) => {
        for (const ev of parser.push(chunk)) {
          if (ev.type === "synthesize") {
            synthCalls++;
            socket.write(
              encodeWyomingEvent({
                type: "audio-start",
                data: { rate: 22050, width: 2, channels: 1 }
              })
            );
            // 2205 samples (~100ms at 22050 Hz) -> should resample to ~1600 samples (3200 bytes)
            const pcm22k = Buffer.alloc(2205 * 2);
            for (let i = 0; i < 2205; i++) {
              pcm22k.writeInt16LE(Math.round(Math.sin(i / 10) * 10000), i * 2);
            }
            socket.write(
              encodeWyomingEvent({
                type: "audio-chunk",
                data: { rate: 22050, width: 2, channels: 1 },
                payload: pcm22k
              })
            );
            socket.write(encodeWyomingEvent({ type: "audio-stop" }));
          }
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;

    const cfg = HomerConfigSchema.parse({
      tts: { wyomingPiper: { host: "127.0.0.1", port, voice: "nl_NL-mls-medium" } }
    }).tts;

    const tts = new WyomingPiperTtsProvider();
    const first = await tts.synthesize("Keukenlamp staat aan", "nl", cfg);
    expect(first.cached).toBe(false);
    expect(first.pcm16k.length).toBe(3200);
    expect(synthCalls).toBe(1);

    const second = await tts.synthesize("Keukenlamp staat aan", "nl", cfg);
    expect(second.cached).toBe(true);
    expect(second.pcm16k.length).toBe(3200);
    expect(synthCalls).toBe(1);
  });
});
