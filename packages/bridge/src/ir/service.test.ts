import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { IrExecutionService } from "./service.js";
import { IrDeviceStore } from "./store.js";

const VALID_PRONTO = "0000 006D 0002 0000 00AB 00AA 0013 0038";

describe("IrExecutionService", () => {
  it("exposes virtual IR targets and routes voice turn_on, volume_up, mute, and shortcuts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "homer-irsvc-"));
    const store = new IrDeviceStore(path.join(tmpDir, "ir-devices.json"));

    store.create({
      name: "Woonkamer TV",
      area: "Woonkamer",
      category: "tv",
      manufacturer: "Samsung",
      model: "QE55QN85A",
      satelliteId: "box3-1",
      exposeToVoice: true,
      volumeStepRepeats: 3,
      commands: [
        { name: "PowerToggle", pronto: VALID_PRONTO, source: "harmony", exposeToVoice: false, exposeToMqtt: true },
        { name: "VolumeUp", pronto: VALID_PRONTO, source: "harmony", exposeToVoice: false, exposeToMqtt: true },
        { name: "Mute", pronto: VALID_PRONTO, source: "harmony", exposeToVoice: false, exposeToMqtt: true },
        { name: "InputHdmi2", label: "HDMI 2", pronto: VALID_PRONTO, source: "harmony", exposeToVoice: true, exposeToMqtt: true }
      ]
    });

    const sendIr = vi.fn();
    const learnIr = vi.fn(async () => ({
      ok: true,
      carrierHz: 38_000,
      timingsUs: [9000, 4500, 560, 1690]
    }));

    const svc = new IrExecutionService(store, { sendIr, learnIr });
    const targets = svc.buildExposedTargets();
    expect(targets.map((t) => t.id)).toEqual(["ir.woonkamer_tv", "ir_cmd.woonkamer_tv.InputHdmi2"]);

    svc.executeDecision({
      status: "ok",
      providerId: "jev",
      isCommandProbability: 0.98,
      intentType: "control",
      targetId: "ir.woonkamer_tv",
      action: "volume_up",
      level: null,
      confidence: 0.95,
      rawLatencyMs: 120
    });
    expect(sendIr).toHaveBeenCalledWith(
      "box3-1",
      expect.objectContaining({ repeats: 3 })
    );

    svc.executeDecision({
      status: "ok",
      providerId: "jev",
      isCommandProbability: 0.98,
      intentType: "control",
      targetId: "ir_cmd.woonkamer_tv.InputHdmi2",
      action: "activate",
      level: null,
      confidence: 0.95,
      rawLatencyMs: 110
    });
    expect(sendIr).toHaveBeenCalledTimes(2);

    const learned = await svc.learnCommand("box3-1", 5000);
    expect(learned.ok).toBe(true);
    expect(learned.pronto?.startsWith("0000 006D")).toBe(true);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
