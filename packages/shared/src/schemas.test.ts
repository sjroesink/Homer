import { describe, expect, it } from "vitest";
import {
  BridgeOutboundMessageSchema,
  DecisionActionSchema,
  DecisionRequestSchema,
  DecisionResultSchema,
  FirmwareManifestSchema,
  HomerConfigSchema,
  IrDeviceSchema,
  SatelliteInboundMessageSchema,
  SerialProvisionPayloadSchema,
  maskSecret
} from "./index.js";

describe("@homer/shared schemas", () => {
  it("parses default HomerConfig cleanly", () => {
    const cfg = HomerConfigSchema.parse({});
    expect(cfg.language).toBe("nl");
    expect(cfg.decision.activeProvider).toBe("jev");
    expect(cfg.stt.activeProvider).toBe("wyoming");
    expect(cfg.tts.activeProvider).toBe("wyoming-piper");
    expect(cfg.haAssist.pipelineId).toBe("");
    expect(cfg.haAssist.executionMode).toBe("hybrid");
    expect(cfg.dashboard.screenOffEnabled).toBe(true);
    expect(cfg.dashboard.dimAfterSec).toBe(20);
    expect(cfg.dashboard.offAfterSec).toBe(60);
    expect(cfg.entities.maxTargets).toBe(255);
    expect(cfg.entities.includeGlobalGroups).toBe(true);
    expect(cfg.entities.includeFloors).toBe(true);
    expect(cfg.entities.includeLabels).toBe(true);

    const assistCfg = HomerConfigSchema.parse({
      stt: { activeProvider: "ha-assist" },
      tts: { activeProvider: "ha-assist" },
      haAssist: { pipelineId: "pipe-1", executionMode: "full-assist" }
    });
    expect(assistCfg.stt.activeProvider).toBe("ha-assist");
    expect(assistCfg.tts.activeProvider).toBe("ha-assist");
    expect(assistCfg.haAssist.executionMode).toBe("full-assist");
  });

  it("masks secrets without exposing raw keys", () => {
    expect(maskSecret("")).toEqual({ configured: false, masked: "" });
    const masked = maskSecret("jv_live_supersecret9876");
    expect(masked.configured).toBe(true);
    expect(masked.masked).toBe("••••9876");
    expect(masked.masked).not.toContain("supersecret");
  });

  it("rejects DecisionRequest with more than 255 targets", () => {
    const targets = Array.from({ length: 256 }, (_, idx) => ({
      id: `light.lamp_${idx}`,
      kind: "entity" as const,
      domain: "light",
      name: `Lamp ${idx}`,
      aliases: [],
      description: `Lamp ${idx}`
    }));

    const parsed = DecisionRequestSchema.safeParse({
      transcript: "Zet lamp 1 aan",
      targets
    });
    expect(parsed.success).toBe(false);

    const groupReq = DecisionRequestSchema.safeParse({
      transcript: "Zet alle verlichting beneden aan",
      targets: [
        {
          id: "floor_light:beneden",
          kind: "group",
          domain: "light",
          name: "Verlichting Beneden",
          aliases: ["Alle lampen beneden"],
          description: "Alle verlichting op Beneden / lampen Beneden [group]"
        }
      ]
    });
    expect(groupReq.success).toBe(true);
  });

  it("validates DecisionResult and satellite protocol messages", () => {
    const res = DecisionResultSchema.parse({
      status: "ok",
      providerId: "jev",
      isCommandProbability: 0.96,
      intentType: "control",
      targetId: "light.woonkamer",
      action: "set_level",
      level: 3,
      confidence: 0.94,
      rawLatencyMs: 142
    });
    expect(res.level).toBe(3);

    const hello = SatelliteInboundMessageSchema.parse({
      type: "hello",
      deviceId: "box3-living",
      name: "Woonkamer BOX-3",
      firmwareVersion: "0.1.0"
    });
    expect(hello.type).toBe("hello");

    const ui = BridgeOutboundMessageSchema.parse({
      type: "ui_state",
      state: "success",
      title: "Woonkamer",
      subtitle: "Uit",
      latencyMs: 280,
      chime: "success"
    });
    expect(ui.type).toBe("ui_state");
  });

  it("validates serial provisioning and firmware manifest", () => {
    const prov = SerialProvisionPayloadSchema.parse({
      cmd: "provision",
      wifi_ssid: "HomeWiFi",
      wifi_pass: "secret",
      bridge_url: "ws://192.168.1.10:3000/ws/satellite"
    });
    expect(prov.device_name).toBe("BOX-3");

    const manifest = FirmwareManifestSchema.parse({
      name: "Homer BOX-3 Satellite",
      version: "0.1.0",
      chipFamily: "ESP32-S3",
      parts: [{ path: "homer-box3-merged.bin", offset: 0 }]
    });
    expect(manifest.parts).toHaveLength(1);
  });

  it("validates IR devices, Sensor Dock telemetry, and media decision actions", () => {
    expect(DecisionActionSchema.parse("volume_up")).toBe("volume_up");
    expect(DecisionActionSchema.parse("volume_down")).toBe("volume_down");
    expect(DecisionActionSchema.parse("mute")).toBe("mute");

    const dev = IrDeviceSchema.parse({
      id: "woonkamer_tv",
      name: "Woonkamer TV",
      area: "Woonkamer",
      category: "tv",
      manufacturer: "Samsung",
      model: "1000P",
      satelliteId: "box3-cb8d00",
      commands: [
        {
          name: "PowerToggle",
          pronto: "0000 006D 0002 0000 00AB 00AA 0013 0038"
        }
      ],
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z"
    });
    expect(dev.volumeStepRepeats).toBe(3);

    const telem = SatelliteInboundMessageSchema.parse({
      type: "sensor_telemetry",
      temperatureC: 21.4,
      humidityPct: 48.2,
      presence: true
    });
    expect(telem.type).toBe("sensor_telemetry");

    const irSend = BridgeOutboundMessageSchema.parse({
      type: "ir_send",
      carrierHz: 38000,
      timingsUs: [4500, 4450, 560, 1690],
      repeats: 2
    });
    expect(irSend.type).toBe("ir_send");
  });
});
