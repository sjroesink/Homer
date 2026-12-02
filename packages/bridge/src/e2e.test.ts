import fs from "node:fs";
import http from "node:http";
import net, { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { ConfigStore } from "./config/store.js";
import { createDefaultDecisionProviders } from "./decision/providers/index.js";
import { DecisionRouter } from "./decision/router.js";
import { HomerServerBundle, createHomerServer } from "./server.js";
import { WyomingParser, encodeWyomingEvent } from "./voice/wyoming.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

describe("End-to-end simulated BOX-3 -> Wyoming STT -> Jev Decision API -> HA -> Wyoming Piper TTS", () => {
  it("completes a full voice turn and broadcasts live latency trace to Web UI", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "homer-e2e-"));
    cleanups.push(async () => fs.rmSync(tmpDir, { recursive: true, force: true }));

    // 1. Mock Home Assistant WebSocket Server
    const haServiceCalls: Array<Record<string, unknown>> = [];
    const haWss = new WebSocketServer({ port: 0 });
    cleanups.push(() => new Promise((r) => haWss.close(() => r())));
    const haPort = (haWss.address() as AddressInfo).port;

    haWss.on("connection", (ws) => {
      ws.send(JSON.stringify({ type: "auth_required" }));
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        if (msg.type === "auth") {
          ws.send(JSON.stringify({ type: "auth_ok" }));
        } else if (msg.type === "get_states") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "result",
              success: true,
              result: [
                {
                  entity_id: "light.woonkamer_staande_lamp",
                  state: "off",
                  attributes: { friendly_name: "Staande lamp" }
                }
              ]
            })
          );
        } else if (msg.type === "config/entity_registry/list") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "result",
              success: true,
              result: [{ entity_id: "light.woonkamer_staande_lamp", area_id: "woonkamer" }]
            })
          );
        } else if (msg.type === "config/area_registry/list") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "result",
              success: true,
              result: [{ area_id: "woonkamer", name: "Woonkamer" }]
            })
          );
        } else if (msg.type === "homeassistant/expose_entity/list") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "result",
              success: true,
              result: {
                exposed_entities: { "light.woonkamer_staande_lamp": { conversation: true } }
              }
            })
          );
        } else if (msg.type === "config/device_registry/list") {
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: [] }));
        } else if (msg.type === "config/floor_registry/list") {
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: [] }));
        } else if (msg.type === "config/label_registry/list") {
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: [] }));
        } else if (msg.type === "subscribe_events") {
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: null }));
        } else if (msg.type === "call_service") {
          haServiceCalls.push(msg);
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: {} }));
        } else if (typeof msg.id === "number") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "result",
              success: false,
              error: { code: "unknown_command", message: "Unknown command." }
            })
          );
        }
      });
    });

    // 2. Mock Wyoming Whisper TCP Server
    const sttServer = net.createServer((socket) => {
      const parser = new WyomingParser();
      socket.on("data", (chunk: Buffer) => {
        for (const ev of parser.push(chunk)) {
          if (ev.type === "audio-stop") {
            socket.write(
              encodeWyomingEvent({
                type: "transcript",
                data: { text: "Dim de staande lamp een beetje" }
              })
            );
          }
        }
      });
    });
    await new Promise<void>((r) => sttServer.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise((r) => sttServer.close(() => r())));
    const sttPort = (sttServer.address() as AddressInfo).port;

    // 3. Mock Wyoming Piper TCP Server
    const ttsServer = net.createServer((socket) => {
      const parser = new WyomingParser();
      socket.on("data", (chunk: Buffer) => {
        for (const ev of parser.push(chunk)) {
          if (ev.type === "synthesize") {
            socket.write(
              encodeWyomingEvent({
                type: "audio-start",
                data: { rate: 16000, width: 2, channels: 1 }
              })
            );
            socket.write(
              encodeWyomingEvent({
                type: "audio-chunk",
                data: { rate: 16000, width: 2, channels: 1 },
                payload: Buffer.alloc(1600, 9)
              })
            );
            socket.write(encodeWyomingEvent({ type: "audio-stop" }));
          }
        }
      });
    });
    await new Promise<void>((r) => ttsServer.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise((r) => ttsServer.close(() => r())));
    const ttsPort = (ttsServer.address() as AddressInfo).port;

    // 4. Mock Jev Decision API HTTP Server
    const jevServer = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            model: "jev-latest",
            answers: {
              is_command: { type: "noul", noul: 0.99 },
              intent: { type: "choice", choice: "control", confidence: 0.97 },
              target: { type: "choice", choice: "light.woonkamer_staande_lamp", confidence: 0.96 },
              action: { type: "choice", choice: "set_level", confidence: 0.95 },
              level: { type: "score", score: 3.0 }
            }
          })
        );
      });
    });
    await new Promise<void>((r) => jevServer.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise((r) => jevServer.close(() => r())));
    const jevPort = (jevServer.address() as AddressInfo).port;

    // 5. Boot real Homer Bridge Server
    const configStore = new ConfigStore({ dataDir: tmpDir, env: {} });
    configStore.updateConfig({
      language: "nl",
      homeAssistant: {
        url: `http://127.0.0.1:${haPort}`,
        token: "ha-e2e-token"
      },
      decision: {
        activeProvider: "jev",
        jev: {
          baseUrl: `http://127.0.0.1:${jevPort}/v1/systemone`,
          apiKey: "jv_live_e2e"
        }
      },
      stt: {
        activeProvider: "wyoming",
        wyoming: { host: "127.0.0.1", port: sttPort }
      },
      tts: {
        activeProvider: "wyoming-piper",
        wyomingPiper: { host: "127.0.0.1", port: ttsPort, voice: "" }
      }
    });

    const bundle: HomerServerBundle = await createHomerServer({
      configStore,
      decisionRouter: new DecisionRouter(createDefaultDecisionProviders()),
      autoConnectHa: true
    });
    cleanups.push(() => bundle.close());

    // Wait for HA cache sync
    await new Promise<void>((resolve, reject) => {
      const start = Date.now();
      const iv = setInterval(() => {
        if (bundle.haClient.isConnected() && bundle.haClient.getExposedTargets().length > 0) {
          clearInterval(iv);
          resolve();
        } else if (Date.now() - start > 3000) {
          clearInterval(iv);
          reject(new Error("HA client failed to sync"));
        }
      }, 20);
    });

    const address = await bundle.app.listen({ port: 0, host: "127.0.0.1" });
    const wsBase = address.replace("http://", "ws://");

    // 6. Connect Web UI /ws/events subscriber & simulated BOX-3 satellite
    const uiEvents: Array<Record<string, unknown>> = [];
    const uiWs = new WebSocket(`${wsBase}/ws/events`);
    await new Promise<void>((r) => uiWs.once("open", r));
    cleanups.push(async () => uiWs.close());
    uiWs.on("message", (d) => uiEvents.push(JSON.parse(d.toString("utf8"))));

    const satFrames: Array<Record<string, unknown>> = [];
    let rxTtsBytes = 0;
    const satWs = new WebSocket(`${wsBase}/ws/satellite`);
    await new Promise<void>((r) => satWs.once("open", r));
    cleanups.push(async () => satWs.close());
    satWs.on("message", (d, isBin) => {
      if (isBin) rxTtsBytes += (d as Buffer).length;
      else satFrames.push(JSON.parse(d.toString("utf8")));
    });

    satWs.send(
      JSON.stringify({
        type: "hello",
        deviceId: "box3-e2e",
        name: "Woonkamer BOX-3",
        firmwareVersion: "0.1.0"
      })
    );
    satWs.send(JSON.stringify({ type: "wake", turnId: "e2e-1", sampleRate: 16000 }));
    await new Promise((r) => setTimeout(r, 40));
    satWs.send(Buffer.alloc(640, 2));
    satWs.send(Buffer.alloc(640, 3));
    satWs.send(JSON.stringify({ type: "eos", turnId: "e2e-1", reason: "vad" }));

    await new Promise<void>((resolve, reject) => {
      const start = Date.now();
      const iv = setInterval(() => {
        if (
          satFrames.some((f) => f.type === "tts_end") &&
          uiEvents.some((e) => e.type === "trace")
        ) {
          clearInterval(iv);
          resolve();
        } else if (Date.now() - start > 4000) {
          clearInterval(iv);
          reject(new Error("E2E turn timed out"));
        }
      }, 20);
    });

    expect(haServiceCalls).toHaveLength(1);
    expect(haServiceCalls[0]).toMatchObject({
      domain: "light",
      service: "turn_on",
      service_data: { brightness_pct: 30 },
      target: { entity_id: "light.woonkamer_staande_lamp" }
    });
    expect(satFrames.some((f) => f.type === "ui_state" && f.state === "success")).toBe(true);
    expect(rxTtsBytes).toBe(1600);

    const traceEv = uiEvents.find((e) => e.type === "trace") as {
      trace: { responseText: string; executed: boolean; latency: { actionTotalMs: number } };
    };
    expect(traceEv.trace.executed).toBe(true);
    expect(traceEv.trace.responseText).toBe("Staande lamp op 30 procent");
    expect(traceEv.trace.latency.actionTotalMs).toBeGreaterThanOrEqual(0);
  });
});
