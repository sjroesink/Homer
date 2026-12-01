import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { IrDeviceStore } from "./store.js";

const VALID_PRONTO = "0000 006D 0002 0000 00AB 00AA 0013 0038";

describe("IrDeviceStore", () => {
  it("creates, persists, updates, upserts learned commands, and deletes IR devices", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "homer-irstore-"));
    const filePath = path.join(tmpDir, "ir-devices.json");

    const store = new IrDeviceStore(filePath);
    const created = store.create({
      name: "Woonkamer TV",
      area: "Woonkamer",
      category: "tv",
      manufacturer: "Samsung",
      model: "QE55QN85A",
      satelliteId: "box3-cb8d00",
      exposeToVoice: true,
      volumeStepRepeats: 3,
      commands: [
        {
          name: "PowerToggle",
          pronto: VALID_PRONTO,
          source: "harmony",
          exposeToVoice: false,
          exposeToMqtt: true
        }
      ]
    });

    expect(created.id).toBe("woonkamer_tv");
    expect(store.list()).toHaveLength(1);

    // Reload from disk to verify persistence
    const reloaded = new IrDeviceStore(filePath);
    expect(reloaded.get("woonkamer_tv")?.commands).toHaveLength(1);

    const afterLearn = reloaded.upsertCommand("woonkamer_tv", {
      name: "InputHdmi2",
      pronto: VALID_PRONTO,
      source: "learned",
      exposeToVoice: true,
      exposeToMqtt: true
    });
    expect(afterLearn?.commands).toHaveLength(2);

    expect(reloaded.delete("woonkamer_tv")).toBe(true);
    expect(reloaded.list()).toHaveLength(0);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
