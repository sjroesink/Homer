import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ExposedTarget } from "@homer/shared";
import { ConfigStore } from "./config/store.js";
import { DecisionRouter } from "./decision/router.js";
import { DecisionProvider } from "./decision/types.js";
import { HomeAssistantClient } from "./ha/client.js";
import { HomerServerBundle, createHomerServer } from "./server.js";
import { SttProvider, TtsProvider } from "./voice/types.js";

const bundles: HomerServerBundle[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const b of bundles.splice(0)) {
    await b.close();
  }
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("Homer Fastify HTTP & WebSocket server", () => {
  it("serves health, redacted config CRUD, firmware manifest, and dry-run test-command", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "homer-srv-"));
    const fwDir = path.join(dir, "fw");
    fs.mkdirSync(fwDir, { recursive: true });
    fs.writeFileSync(
      path.join(fwDir, "manifest.json"),
      JSON.stringify({
        name: "Homer BOX-3",
        version: "0.1.0",
        chipFamily: "ESP32-S3",
        available: true,
        parts: [{ path: "homer-box3.bin", offset: 0 }]
      })
    );
    fs.writeFileSync(path.join(fwDir, "homer-box3.bin"), Buffer.from([0xe9, 0x00, 0x01, 0x02]));
    tempDirs.push(dir);

    const store = new ConfigStore({ dataDir: dir, env: {} });
    const mockTargets: ExposedTarget[] = [
      {
        id: "light.keuken",
        kind: "entity",
        domain: "light",
        name: "Keukenlamp",
        aliases: [],
        description: "Keukenlamp [light]"
      }
    ];

    const haClient = new HomeAssistantClient({
      getConnection: () => store.getEffectiveHaConnection(),
      getEntityConfig: () => store.getConfig().entities
    });
    haClient.getExposedTargets = () => mockTargets;
    haClient.getInventory = () => ({
      exposed: mockTargets,
      inventory: [
        {
          id: "light.keuken",
          kind: "entity",
          domain: "light",
          name: "Keukenlamp",
          state: "off",
          haExposed: true,
          exposed: true
        }
      ]
    });

    const mockDecision: DecisionProvider = {
      id: "jev",
      async evaluate() {
        return {
          isCommandProbability: 0.99,
          intentType: "control",
          targetId: "light.keuken",
          action: "turn_on",
          level: null,
          confidence: 0.96
        };
      }
    };

    const bundle = await createHomerServer({
      configStore: store,
      haClient,
      decisionRouter: new DecisionRouter([mockDecision]),
      firmwareDistDir: fwDir,
      autoConnectHa: false
    });
    bundles.push(bundle);

    const healthRes = await bundle.app.inject({ method: "GET", url: "/api/health" });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json().ok).toBe(true);

    const putRes = await bundle.app.inject({
      method: "PUT",
      url: "/api/config",
      payload: { decision: { jev: { apiKey: "jv_live_secret7777" } } }
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json().decision.jev.apiKey).toEqual({
      configured: true,
      masked: "••••7777"
    });
    expect(putRes.body).not.toContain("secret7777");

    const testRes = await bundle.app.inject({
      method: "POST",
      url: "/api/test-command",
      payload: { transcript: "Keukenlamp aan", dryRun: true }
    });
    expect(testRes.statusCode).toBe(200);
    const trace = testRes.json();
    expect(trace.targetId).toBe("light.keuken");
    expect(trace.action).toBe("turn_on");
    expect(trace.executed).toBe(false);

    haClient.executeDecision = async () => ({
      executed: true,
      domain: "light",
      service: "turn_on",
      serviceData: {},
      target: { entity_id: "light.keuken" },
      latencyMs: 8
    });
    const assistRes = await bundle.app.inject({
      method: "POST",
      url: "/api/assist",
      payload: { text: "Keukenlamp aan", language: "nl", conversationId: "conv-1" }
    });
    expect(assistRes.statusCode).toBe(200);
    const assistBody = assistRes.json();
    expect(assistBody.status).toBe("ok");
    expect(assistBody.executed).toBe(true);
    expect(assistBody.targetId).toBe("light.keuken");
    expect(assistBody.conversationId).toBe("conv-1");
    expect(assistBody.responseText).toContain("Keukenlamp");

    const manifestRes = await bundle.app.inject({ method: "GET", url: "/api/firmware/manifest" });
    expect(manifestRes.statusCode).toBe(200);
    expect(manifestRes.json().available).toBe(true);

    const binRes = await bundle.app.inject({ method: "GET", url: "/api/firmware/homer-box3.bin" });
    expect(binRes.statusCode).toBe(200);
    expect(binRes.rawPayload.length).toBe(4);

    const pipelinesRes = await bundle.app.inject({ method: "GET", url: "/api/ha/assist/pipelines" });
    expect(pipelinesRes.statusCode).toBe(200);
    expect(pipelinesRes.json()).toEqual({
      connected: false,
      preferredPipelineId: null,
      pipelines: []
    });

    const intStatusRes = await bundle.app.inject({
      method: "GET",
      url: "/api/ha/integration/status"
    });
    expect(intStatusRes.statusCode).toBe(200);
    expect(intStatusRes.json().status).toBe("unavailable");
  });

  it("handles /ws/satellite audio turn and broadcasts trace on /ws/events", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "homer-ws-"));
    tempDirs.push(dir);
    const store = new ConfigStore({ dataDir: dir, env: {} });

    const mockTargets: ExposedTarget[] = [
      {
        id: "light.woonkamer",
        kind: "entity",
        domain: "light",
        name: "Woonkamer",
        aliases: [],
        description: "Woonkamer [light]"
      }
    ];

    const haClient = new HomeAssistantClient({
      getConnection: () => store.getEffectiveHaConnection(),
      getEntityConfig: () => store.getConfig().entities
    });
    haClient.getExposedTargets = () => mockTargets;
    haClient.executeDecision = async () => ({
      executed: true,
      domain: "light",
      service: "turn_off",
      serviceData: {},
      target: { entity_id: "light.woonkamer" },
      latencyMs: 6
    });

    const mockStt: SttProvider = {
      id: "wyoming",
      async startSession() {
        let bytes = 0;
        return {
          pushAudio(chunk) {
            bytes += chunk.length;
          },
          async finish() {
            return bytes > 0 ? "Woonkamer uit" : "";
          },
          abort() {}
        };
      }
    };

    const mockTts: TtsProvider = {
      id: "wyoming-piper",
      async synthesize() {
        return { pcm16k: Buffer.alloc(1280, 7), latencyMs: 12, cached: false };
      }
    };

    const mockDecision: DecisionProvider = {
      id: "jev",
      async evaluate() {
        return {
          isCommandProbability: 0.98,
          intentType: "control",
          targetId: "light.woonkamer",
          action: "turn_off",
          level: null,
          confidence: 0.97
        };
      }
    };

    const bundle = await createHomerServer({
      configStore: store,
      haClient,
      decisionRouter: new DecisionRouter([mockDecision]),
      sttProviders: [mockStt],
      ttsProviders: [mockTts],
      autoConnectHa: false
    });
    bundles.push(bundle);

    const address = await bundle.app.listen({ port: 0, host: "127.0.0.1" });
    const wsBase = address.replace("http://", "ws://");

    const receivedEvents: Array<Record<string, unknown>> = [];
    const eventsWs = new WebSocket(`${wsBase}/ws/events`);
    await new Promise<void>((resolve) => eventsWs.once("open", resolve));
    eventsWs.on("message", (d) => receivedEvents.push(JSON.parse(d.toString("utf8"))));

    const satMessages: Array<Record<string, unknown>> = [];
    let ttsBinaryBytes = 0;
    const satWs = new WebSocket(`${wsBase}/ws/satellite`);
    await new Promise<void>((resolve) => satWs.once("open", resolve));
    satWs.on("message", (data, isBinary) => {
      if (isBinary) {
        ttsBinaryBytes += (data as Buffer).length;
      } else {
        satMessages.push(JSON.parse(data.toString("utf8")));
      }
    });

    satWs.send(
      JSON.stringify({
        type: "hello",
        deviceId: "box3-test",
        name: "Test BOX-3",
        firmwareVersion: "0.1.0"
      })
    );
    satWs.send(JSON.stringify({ type: "wake", turnId: "t1", sampleRate: 16000 }));
    await new Promise((r) => setTimeout(r, 30));
    satWs.send(Buffer.alloc(640, 1));
    satWs.send(JSON.stringify({ type: "eos", turnId: "t1" }));

    await new Promise<void>((resolve, reject) => {
      const start = Date.now();
      const iv = setInterval(() => {
        if (
          satMessages.some((m) => m.type === "tts_end") &&
          receivedEvents.some((e) => e.type === "trace")
        ) {
          clearInterval(iv);
          resolve();
        } else if (Date.now() - start > 3000) {
          clearInterval(iv);
          reject(new Error("Timed out waiting for satellite turn completion"));
        }
      }, 20);
    });

    expect(satMessages.some((m) => m.type === "ui_state" && m.state === "success")).toBe(true);
    expect(ttsBinaryBytes).toBe(1280);
    const traceEv = receivedEvents.find((e) => e.type === "trace") as {
      trace: { executed: boolean; targetId: string; responseText: string };
    };
    expect(traceEv.trace.executed).toBe(true);
    expect(traceEv.trace.targetId).toBe("light.woonkamer");
    expect(traceEv.trace.responseText).toBe("Woonkamer staat uit");

    satWs.close();
    eventsWs.close();
  });
});
