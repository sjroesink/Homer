import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore, normalizeHaWsUrl } from "./store.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "homer-cfg-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("ConfigStore", () => {
  it("normalizes HTTP/HTTPS/WS Home Assistant URLs", () => {
    expect(normalizeHaWsUrl("http://192.168.1.50:8123")).toBe(
      "ws://192.168.1.50:8123/api/websocket"
    );
    expect(normalizeHaWsUrl("https://ha.example.com/")).toBe(
      "wss://ha.example.com/api/websocket"
    );
    expect(normalizeHaWsUrl("ws://supervisor/core/websocket")).toBe(
      "ws://supervisor/core/websocket"
    );
  });

  it("detects Home Assistant Add-on mode via SUPERVISOR_TOKEN and reads options.json", () => {
    const dir = createTempDir();
    const optionsPath = path.join(dir, "options.json");
    fs.writeFileSync(
      optionsPath,
      JSON.stringify({
        language: "en",
        wyoming_stt_host: "core-whisper",
        wyoming_stt_port: 10300,
        wyoming_tts_host: "core-piper",
        wyoming_tts_port: 10200,
        mqtt_enabled: true,
        mqtt_url: "mqtt://core-mosquitto:1883"
      })
    );

    const store = new ConfigStore({
      dataDir: dir,
      optionsJsonPath: optionsPath,
      env: { SUPERVISOR_TOKEN: "sup_tok_123456" }
    });

    expect(store.getRuntimeMode()).toBe("ha-addon");
    expect(store.getEffectiveHaConnection()).toEqual({
      mode: "ha-addon",
      httpUrl: "http://supervisor/core",
      wsUrl: "ws://supervisor/core/websocket",
      token: "sup_tok_123456"
    });
    expect(store.getConfig().language).toBe("en");
    expect(store.getConfig().stt.activeProvider).toBe("ha-assist");
    expect(store.getConfig().tts.activeProvider).toBe("ha-assist");
    expect(store.getConfig().haAssist.executionMode).toBe("hybrid");
    expect(store.getConfig().stt.wyoming.host).toBe("core-whisper");
    expect(store.getConfig().tts.wyomingPiper.host).toBe("core-piper");
    expect(store.getConfig().mqtt.enabled).toBe(true);
    expect(store.getConfig().mqtt.url).toBe("mqtt://core-mosquitto:1883");

    // In ha-addon mode, updating config preserves ha-assist as the active STT/TTS provider
    store.updateConfig({
      haAssist: { pipelineId: "ha-cloud-nl", executionMode: "full-assist" },
      stt: { activeProvider: "wyoming" }
    });
    expect(store.getConfig().stt.activeProvider).toBe("ha-assist");
    expect(store.getConfig().tts.activeProvider).toBe("ha-assist");
    expect(store.getConfig().haAssist).toEqual({
      pipelineId: "ha-cloud-nl",
      executionMode: "full-assist"
    });
  });

  it("persists updates to config.json and redacts secrets in public config", () => {
    const dir = createTempDir();
    const store = new ConfigStore({
      dataDir: dir,
      env: { HA_URL: "http://nuc.local:8123", HA_TOKEN: "llat_secret_abcd" }
    });

    expect(store.getRuntimeMode()).toBe("standalone");
    store.updateConfig({
      decision: {
        activeProvider: "openai-decisions",
        jev: { apiKey: "jv_live_secret_9999" },
        openaiDecisions: { apiKey: "sk-proj-secret-4321" }
      }
    });

    const pub = store.getPublicConfig();
    expect(pub.decision.activeProvider).toBe("openai-decisions");
    expect(pub.decision.jev.apiKey).toEqual({ configured: true, masked: "••••9999" });
    expect(pub.decision.openaiDecisions.apiKey).toEqual({
      configured: true,
      masked: "••••4321"
    });
    expect(JSON.stringify(pub)).not.toContain("jv_live_secret");
    expect(JSON.stringify(pub)).not.toContain("sk-proj-secret");
    expect(JSON.stringify(pub)).not.toContain("llat_secret");

    // Re-open store from disk and verify persistence
    const reloaded = new ConfigStore({ dataDir: dir, env: {} });
    expect(reloaded.getConfig().decision.activeProvider).toBe("openai-decisions");
    expect(reloaded.getConfig().decision.jev.apiKey).toBe("jv_live_secret_9999");

    // Partial update preserves existing secrets when omitted
    reloaded.updateConfig({ language: "en" });
    expect(reloaded.getConfig().decision.jev.apiKey).toBe("jv_live_secret_9999");
  });
});
