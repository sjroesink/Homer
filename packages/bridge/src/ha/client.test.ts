import { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { HomerConfigSchema } from "@homer/shared";
import { HomeAssistantClient } from "./client.js";

const servers: WebSocketServer[] = [];
const clients: HomeAssistantClient[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) {
    c.stop();
  }
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.close(() => resolve());
        })
    )
  );
});

async function waitUntil(fn: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("HomeAssistantClient", () => {
  it("authenticates, caches entities/areas, handles live state_changed, caps <=255, and executes services", async () => {
    const receivedServiceCalls: Array<Record<string, unknown>> = [];
    let stateEventSubId: number | null = null;
    let activeSocket: import("ws").WebSocket | null = null;

    const wss = new WebSocketServer({ port: 0 });
    servers.push(wss);
    const port = (wss.address() as AddressInfo).port;

    const states = [
      {
        entity_id: "light.woonkamer_staande_lamp",
        state: "off",
        attributes: { friendly_name: "Staande lamp" }
      },
      {
        entity_id: "light.hal",
        state: "on",
        attributes: { friendly_name: "Hal" }
      },
      {
        entity_id: "light.wc_broken",
        state: "unavailable",
        attributes: { friendly_name: "WC" }
      },
      {
        entity_id: "light.box3_screen",
        state: "on",
        attributes: { friendly_name: "BOX-3 Screen" }
      },
      {
        entity_id: "binary_sensor.achterdeur",
        state: "off",
        attributes: { friendly_name: "Achterdeur" }
      },
      ...Array.from({ length: 270 }, (_, i) => ({
        entity_id: `sensor.diag_${i}`,
        state: String(i),
        attributes: { friendly_name: `Diag ${i}` }
      }))
    ];

    wss.on("connection", (ws) => {
      activeSocket = ws;
      ws.send(JSON.stringify({ type: "auth_required" }));
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        if (msg.type === "auth") {
          if (msg.access_token === "valid-token") {
            ws.send(JSON.stringify({ type: "auth_ok" }));
          } else {
            ws.send(JSON.stringify({ type: "auth_invalid" }));
          }
          return;
        }
        if (msg.type === "get_states") {
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: states }));
          return;
        }
        if (msg.type === "config/entity_registry/list") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "result",
              success: true,
              result: [
                {
                  entity_id: "light.woonkamer_staande_lamp",
                  device_id: "dev_wk",
                  aliases: ["schemerlamp"]
                },
                {
                  entity_id: "light.hal",
                  area_id: "hal"
                },
                {
                  entity_id: "light.wc_broken",
                  area_id: "hal"
                },
                {
                  entity_id: "light.box3_screen",
                  area_id: "woonkamer"
                },
                {
                  entity_id: "binary_sensor.achterdeur",
                  area_id: "hal"
                }
              ]
            })
          );
          return;
        }
        if (msg.type === "config/device_registry/list") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "result",
              success: true,
              result: [{ id: "dev_wk", area_id: "woonkamer", labels: ["sfeer"] }]
            })
          );
          return;
        }
        if (msg.type === "config/area_registry/list") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "result",
              success: true,
              result: [
                { area_id: "woonkamer", name: "Woonkamer", floor_id: "beneden" },
                { area_id: "hal", name: "Hal", floor_id: "beneden" }
              ]
            })
          );
          return;
        }
        if (msg.type === "config/floor_registry/list") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "result",
              success: true,
              result: [{ floor_id: "beneden", name: "Beneden" }]
            })
          );
          return;
        }
        if (msg.type === "config/label_registry/list") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "result",
              success: true,
              result: [{ label_id: "sfeer", name: "Sfeerverlichting" }]
            })
          );
          return;
        }
        if (msg.type === "homeassistant/expose_entity/list") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "result",
              success: true,
              result: {
                exposed_entities: {
                  "light.woonkamer_staande_lamp": { conversation: true },
                  "binary_sensor.achterdeur": { conversation: true }
                }
              }
            })
          );
          return;
        }
        if (msg.type === "subscribe_events") {
          if (msg.event_type === "state_changed") {
            stateEventSubId = msg.id as number;
          }
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: null }));
          return;
        }
        if (msg.type === "call_service") {
          receivedServiceCalls.push(msg);
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: {} }));
        }
      });
    });

    const cfg = HomerConfigSchema.parse({
      entities: {
        excludedEntityIds: ["light.box3_screen"]
      }
    });
    const client = new HomeAssistantClient({
      getConnection: () => ({
        mode: "standalone",
        httpUrl: `http://127.0.0.1:${port}`,
        wsUrl: `ws://127.0.0.1:${port}`,
        token: "valid-token"
      }),
      getEntityConfig: () => cfg.entities,
      reconnectBaseMs: 50
    });
    clients.push(client);
    client.start();

    await waitUntil(() => client.isConnected() && client.getExposedTargets().length >= 3);

    const exposed = client.getExposedTargets();
    expect(exposed.length).toBeLessThanOrEqual(255);
    expect(exposed.map((t) => t.id)).toContain("light.woonkamer_staande_lamp");
    expect(exposed.map((t) => t.id)).toContain("binary_sensor.achterdeur");
    expect(exposed.map((t) => t.id)).toContain("area:woonkamer");
    expect(exposed.map((t) => t.id)).toContain("all:light");
    expect(exposed.map((t) => t.id)).toContain("floor_light:beneden");
    expect(exposed.map((t) => t.id)).toContain("label:sfeer");
    // Unexposed diagnostic sensors and excluded screen backlight are omitted
    expect(exposed.map((t) => t.id)).not.toContain("sensor.diag_0");
    expect(exposed.map((t) => t.id)).not.toContain("light.box3_screen");

    // Push live state_changed event
    expect(stateEventSubId).not.toBeNull();
    activeSocket!.send(
      JSON.stringify({
        id: stateEventSubId,
        type: "event",
        event: {
          event_type: "state_changed",
          data: {
            entity_id: "binary_sensor.achterdeur",
            new_state: {
              entity_id: "binary_sensor.achterdeur",
              state: "on",
              attributes: { friendly_name: "Achterdeur" }
            }
          }
        }
      })
    );
    await waitUntil(() => client.getEntityState("binary_sensor.achterdeur")?.state === "on");

    // Execute dim command
    const dimRes = await client.executeDecision({
      status: "ok",
      providerId: "jev",
      isCommandProbability: 0.97,
      intentType: "control",
      targetId: "light.woonkamer_staande_lamp",
      action: "set_level",
      level: 3,
      confidence: 0.95,
      rawLatencyMs: 120
    });
    expect(dimRes.executed).toBe(true);
    expect(receivedServiceCalls[0]).toMatchObject({
      domain: "light",
      service: "turn_on",
      service_data: { brightness_pct: 30 },
      target: { entity_id: "light.woonkamer_staande_lamp" }
    });

    // Execute area turn_off command (exposed-only resolution skips excluded light.box3_screen)
    await client.executeDecision({
      status: "ok",
      providerId: "jev",
      isCommandProbability: 0.98,
      intentType: "control",
      targetId: "area:woonkamer",
      action: "turn_off",
      level: null,
      confidence: 0.93,
      rawLatencyMs: 110
    });
    expect(receivedServiceCalls[1]).toMatchObject({
      domain: "light",
      service: "turn_off",
      target: { entity_id: ["light.woonkamer_staande_lamp"] }
    });

    // Execute global all:light turn_on (skips unavailable light.wc_broken & excluded light.box3_screen)
    await client.executeDecision({
      status: "ok",
      providerId: "jev",
      isCommandProbability: 0.99,
      intentType: "control",
      targetId: "all:light",
      action: "turn_on",
      level: null,
      confidence: 0.95,
      rawLatencyMs: 105
    });
    expect(receivedServiceCalls[2]).toMatchObject({
      domain: "light",
      service: "turn_on",
      target: { entity_id: ["light.hal", "light.woonkamer_staande_lamp"] }
    });

    // Execute floor_light:beneden dim command
    await client.executeDecision({
      status: "ok",
      providerId: "jev",
      isCommandProbability: 0.99,
      intentType: "control",
      targetId: "floor_light:beneden",
      action: "set_level",
      level: 4,
      confidence: 0.94,
      rawLatencyMs: 102
    });
    expect(receivedServiceCalls[3]).toMatchObject({
      domain: "light",
      service: "turn_on",
      service_data: { brightness_pct: 40 },
      target: { entity_id: ["light.hal", "light.woonkamer_staande_lamp"] }
    });
  });

  it("lists HA Assist pipelines and streams assist_pipeline/run events + binary audio", async () => {
    const receivedBinaries: Buffer[] = [];
    const wss = new WebSocketServer({ port: 0 });
    servers.push(wss);
    const port = (wss.address() as AddressInfo).port;

    wss.on("connection", (ws) => {
      ws.send(JSON.stringify({ type: "auth_required" }));
      ws.on("message", (raw, isBinary) => {
        if (isBinary) {
          const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
          receivedBinaries.push(buf);
          // Empty trailer [handlerId] signals end-of-speech
          if (buf.length === 1 && buf[0] === 7) {
            ws.send(
              JSON.stringify({
                id: activeRunId,
                type: "event",
                event: {
                  type: "stt-end",
                  data: { stt_output: { text: "Zet alle verlichting aan" } }
                }
              })
            );
            ws.send(
              JSON.stringify({
                id: activeRunId,
                type: "event",
                event: { type: "run-end", data: {} }
              })
            );
          }
          return;
        }
        const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        if (msg.type === "auth") {
          ws.send(JSON.stringify({ type: "auth_ok" }));
          return;
        }
        if (msg.type === "assist_pipeline/pipeline/list") {
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "result",
              success: true,
              result: {
                preferred_pipeline: "ha-cloud-nl",
                pipelines: [
                  {
                    id: "ha-cloud-nl",
                    name: "Home Assistant Cloud NL",
                    language: "nl",
                    conversation_engine: "conversation.homer",
                    stt_engine: "stt.home_assistant_cloud",
                    tts_engine: "tts.home_assistant_cloud",
                    tts_voice: "Colette"
                  }
                ]
              }
            })
          );
          return;
        }
        if (msg.type === "assist_pipeline/run") {
          activeRunId = Number(msg.id);
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: null }));
          ws.send(
            JSON.stringify({
              id: msg.id,
              type: "event",
              event: {
                type: "run-start",
                data: { runner_data: { stt_binary_handler_id: 7 } }
              }
            })
          );
          return;
        }
        if (msg.type === "get_states") {
          ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: [] }));
          return;
        }
        ws.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: [] }));
      });
    });

    let activeRunId = 0;
    const cfg = HomerConfigSchema.parse({});
    const client = new HomeAssistantClient({
      getConnection: () => ({
        mode: "ha-addon",
        httpUrl: `http://127.0.0.1:${port}`,
        wsUrl: `ws://127.0.0.1:${port}/api/websocket`,
        token: "valid-token"
      }),
      getEntityConfig: () => cfg.entities,
      reconnectBaseMs: 50,
      commandTimeoutMs: 2000
    });
    clients.push(client);
    client.start();
    await waitUntil(() => client.isConnected());

    const list = await client.listAssistPipelines();
    expect(list.connected).toBe(true);
    expect(list.preferredPipelineId).toBe("ha-cloud-nl");
    expect(list.pipelines).toHaveLength(1);
    expect(list.pipelines[0]).toMatchObject({
      id: "ha-cloud-nl",
      name: "Home Assistant Cloud NL",
      ttsVoice: "Colette"
    });

    const events: string[] = [];
    let handlerId = -1;
    let transcript = "";
    const unsubscribe = await client.runSubscription(
      {
        type: "assist_pipeline/run",
        start_stage: "stt",
        end_stage: "stt",
        input: { sample_rate: 16000 },
        pipeline: "ha-cloud-nl"
      },
      (ev) => {
        events.push(String(ev.type));
        if (ev.type === "run-start") {
          const data = ev.data as { runner_data?: { stt_binary_handler_id?: number } };
          handlerId = data.runner_data?.stt_binary_handler_id ?? -1;
        } else if (ev.type === "stt-end") {
          const data = ev.data as { stt_output?: { text?: string } };
          transcript = data.stt_output?.text ?? "";
        }
      }
    );

    await waitUntil(() => handlerId === 7);
    client.sendBinary(Buffer.from([7, 1, 2, 3, 4]));
    client.sendBinary(Buffer.from([7]));

    await waitUntil(() => events.includes("run-end"));
    unsubscribe();

    expect(transcript).toBe("Zet alle verlichting aan");
    expect(receivedBinaries).toHaveLength(2);
    expect(events).toEqual(["run-start", "stt-end", "run-end"]);
  });
});
