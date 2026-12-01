import { describe, expect, it } from "vitest";
import {
  BridgeOutboundMessageSchema,
  DecisionRequestSchema,
  DecisionResultSchema,
  FirmwareManifestSchema,
  HomerConfigSchema,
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
    expect(cfg.entities.maxTargets).toBe(255);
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
});
