import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WakeWordStore } from "./store.js";

const tmpDirs: string[] = [];

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

function makeFakeTflite(size = 2048): Buffer {
  const buf = Buffer.alloc(size, 0);
  buf.write("TFL3", 4, "ascii");
  return buf;
}

describe("WakeWordStore", () => {
  it("loads built-in Hey Jarvis and uploads/deletes custom microWakeWord models", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "homer-ww-"));
    tmpDirs.push(tmp);
    const builtinDir = path.resolve(process.cwd(), "wakewords");
    const customDir = path.join(tmp, "custom");

    const store = new WakeWordStore({ builtinDir, customDir });
    const initial = store.listModels();
    expect(initial.some((m) => m.id === "hey_jarvis" && m.builtin)).toBe(true);

    const uploaded = store.uploadModel({
      name: "Hey Huis",
      tfliteBase64: makeFakeTflite(4096).toString("base64"),
      manifestJson: JSON.stringify({
        wake_word: "Hey Huis",
        micro: { probability_cutoff: 0.85, sliding_window_size: 5, tensor_arena_size: 24000 }
      }),
      activate: true
    });

    expect(uploaded.id).toBe("hey_huis");
    expect(uploaded.probabilityCutoff).toBe(0.85);
    expect(uploaded.tensorArenaSize).toBe(24000);
    expect(store.getModel("hey_huis")?.tflite.length).toBe(4096);

    expect(store.deleteModel("hey_huis")).toBe(true);
    expect(store.getModel("hey_huis")).toBeNull();
  });

  it("rejects non-TFLite uploads", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "homer-ww-"));
    tmpDirs.push(tmp);
    const store = new WakeWordStore({ builtinDir: tmp, customDir: tmp });
    expect(() =>
      store.uploadModel({
        name: "Invalid",
        tfliteBase64: Buffer.alloc(2048, 0x41).toString("base64"),
        activate: false
      })
    ).toThrow(/TFLite/);
  });
});
