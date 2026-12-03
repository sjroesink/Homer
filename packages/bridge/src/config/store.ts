import fs from "node:fs";
import path from "node:path";
import {
  HomerConfig,
  HomerConfigSchema,
  PublicHomerConfig,
  RuntimeMode,
  maskSecret
} from "@homer/shared";

export interface EffectiveHaConnection {
  mode: RuntimeMode;
  httpUrl: string;
  wsUrl: string;
  token: string;
}

export interface ConfigStoreOptions {
  dataDir?: string;
  optionsJsonPath?: string;
  env?: NodeJS.ProcessEnv;
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<infer U>
    ? Array<U>
    : T[K] extends Record<string, unknown>
      ? DeepPartial<T[K]>
      : T[K];
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepMerge<T extends Record<string, unknown>>(
  base: T,
  patch: Record<string, unknown>
): T {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      continue;
    }
    const existing = result[key];
    if (isPlainObject(existing) && isPlainObject(value)) {
      result[key] = deepMerge(existing, value);
    } else {
      result[key] = value;
    }
  }
  return result as T;
}

export function normalizeHaWsUrl(httpOrWsUrl: string): string {
  const trimmed = httpOrWsUrl.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("ws://") || trimmed.startsWith("wss://")) {
    return trimmed.endsWith("/websocket") || trimmed.endsWith("/api/websocket")
      ? trimmed
      : `${trimmed}/api/websocket`;
  }
  const wsBase = trimmed.replace(/^http:\/\//i, "ws://").replace(/^https:\/\//i, "wss://");
  return `${wsBase}/api/websocket`;
}

export class ConfigStore {
  private readonly env: NodeJS.ProcessEnv;
  private readonly runtimeMode: RuntimeMode;
  private readonly configFilePath: string;
  private readonly optionsJsonPath: string;
  private config: HomerConfig;
  private listeners: Array<(cfg: HomerConfig) => void> = [];

  constructor(opts: ConfigStoreOptions = {}) {
    this.env = opts.env ?? process.env;
    this.runtimeMode = this.env.SUPERVISOR_TOKEN?.trim() ? "ha-addon" : "standalone";

    const dataDir =
      opts.dataDir ??
      this.env.HOMER_DATA_DIR ??
      (this.runtimeMode === "ha-addon"
        ? "/data"
        : path.resolve(process.cwd(), "data"));

    this.configFilePath = path.join(dataDir, "config.json");
    this.optionsJsonPath =
      opts.optionsJsonPath ??
      (this.runtimeMode === "ha-addon"
        ? "/data/options.json"
        : path.join(dataDir, "options.json"));

    this.config = this.loadInitialConfig();
  }

  public getRuntimeMode(): RuntimeMode {
    return this.runtimeMode;
  }

  public getConfigPath(): string {
    return this.configFilePath;
  }

  public getConfig(): HomerConfig {
    return structuredClone(this.config);
  }

  public getPublicConfig(): PublicHomerConfig {
    const c = this.config;
    const effectiveHa = this.getEffectiveHaConnection();
    return {
      runtimeMode: this.runtimeMode,
      language: c.language,
      homeAssistant: {
        url: effectiveHa.httpUrl,
        token: maskSecret(effectiveHa.token)
      },
      haAssist: structuredClone(c.haAssist),
      decision: {
        activeProvider: c.decision.activeProvider,
        timeoutMs: c.decision.timeoutMs,
        minCommandProbability: c.decision.minCommandProbability,
        minTargetConfidence: c.decision.minTargetConfidence,
        jev: {
          baseUrl: c.decision.jev.baseUrl,
          model: c.decision.jev.model,
          apiKey: maskSecret(c.decision.jev.apiKey)
        },
        openaiDecisions: {
          baseUrl: c.decision.openaiDecisions.baseUrl,
          model: c.decision.openaiDecisions.model,
          apiKey: maskSecret(c.decision.openaiDecisions.apiKey)
        },
        microsoftDecision: {
          baseUrl: c.decision.microsoftDecision.baseUrl,
          model: c.decision.microsoftDecision.model,
          apiVersion: c.decision.microsoftDecision.apiVersion,
          apiKey: maskSecret(c.decision.microsoftDecision.apiKey)
        },
        openaiCompatible: {
          baseUrl: c.decision.openaiCompatible.baseUrl,
          model: c.decision.openaiCompatible.model,
          apiKey: maskSecret(c.decision.openaiCompatible.apiKey)
        }
      },
      stt: {
        activeProvider: c.stt.activeProvider,
        wyoming: { ...c.stt.wyoming },
        deepgram: {
          model: c.stt.deepgram.model,
          endpoint: c.stt.deepgram.endpoint,
          apiKey: maskSecret(c.stt.deepgram.apiKey)
        },
        groq: {
          model: c.stt.groq.model,
          baseUrl: c.stt.groq.baseUrl,
          apiKey: maskSecret(c.stt.groq.apiKey)
        },
        openaiWhisper: {
          model: c.stt.openaiWhisper.model,
          baseUrl: c.stt.openaiWhisper.baseUrl,
          apiKey: maskSecret(c.stt.openaiWhisper.apiKey)
        }
      },
      tts: {
        activeProvider: c.tts.activeProvider,
        wyomingPiper: { ...c.tts.wyomingPiper },
        openaiTts: {
          model: c.tts.openaiTts.model,
          voice: c.tts.openaiTts.voice,
          baseUrl: c.tts.openaiTts.baseUrl,
          apiKey: maskSecret(c.tts.openaiTts.apiKey)
        }
      },
      entities: structuredClone(c.entities),
      wakeWord: structuredClone(c.wakeWord),
      dashboard: structuredClone(c.dashboard),
      mqtt: {
        enabled: c.mqtt.enabled,
        url: c.mqtt.url,
        username: c.mqtt.username,
        password: maskSecret(c.mqtt.password),
        discoveryPrefix: c.mqtt.discoveryPrefix
      },
      satelliteOverrides: structuredClone(c.satelliteOverrides),
      satelliteAuthToken: maskSecret(c.satelliteAuthToken)
    };
  }

  public getEffectiveHaConnection(): EffectiveHaConnection {
    if (this.runtimeMode === "ha-addon") {
      const supervisorToken = this.env.SUPERVISOR_TOKEN?.trim() ?? "";
      return {
        mode: "ha-addon",
        httpUrl: "http://supervisor/core",
        wsUrl: "ws://supervisor/core/websocket",
        token: supervisorToken
      };
    }
    const httpUrl = this.config.homeAssistant.url.trim();
    return {
      mode: "standalone",
      httpUrl,
      wsUrl: normalizeHaWsUrl(httpUrl),
      token: this.config.homeAssistant.token.trim()
    };
  }

  public updateConfig(patch: DeepPartial<HomerConfig>): HomerConfig {
    const merged = deepMerge(
      this.config as unknown as Record<string, unknown>,
      patch as Record<string, unknown>
    );
    const validated = HomerConfigSchema.parse(merged);
    if (this.runtimeMode === "ha-addon") {
      validated.stt.activeProvider = "ha-assist";
      validated.tts.activeProvider = "ha-assist";
    }
    this.config = validated;
    this.persist();
    for (const listener of this.listeners) {
      listener(this.getConfig());
    }
    return this.getConfig();
  }

  public onChange(listener: (cfg: HomerConfig) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  private loadInitialConfig(): HomerConfig {
    let raw: Record<string, unknown> = {};

    if (fs.existsSync(this.optionsJsonPath)) {
      try {
        const addonOptions = JSON.parse(fs.readFileSync(this.optionsJsonPath, "utf8"));
        if (isPlainObject(addonOptions)) {
          raw = this.mapAddonOptions(addonOptions);
        }
      } catch {
        // Ignore invalid options.json and fall back to config.json / defaults
      }
    }

    if (fs.existsSync(this.configFilePath)) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.configFilePath, "utf8"));
        if (isPlainObject(saved)) {
          raw = deepMerge(raw, saved);
        }
      } catch {
        // Ignore corrupted file; defaults will be parsed below
      }
    }

    const parsed = HomerConfigSchema.parse(raw);

    // Apply environment variable defaults only when fields are not already set
    if (!parsed.homeAssistant.token && this.env.HA_TOKEN) {
      parsed.homeAssistant.token = this.env.HA_TOKEN;
    }
    if (this.env.HA_URL && parsed.homeAssistant.url === "http://homeassistant.local:8123") {
      parsed.homeAssistant.url = this.env.HA_URL;
    }
    if (!parsed.decision.jev.apiKey && this.env.JEV_API_KEY) {
      parsed.decision.jev.apiKey = this.env.JEV_API_KEY;
    }
    if (!parsed.decision.openaiDecisions.apiKey && this.env.OPENAI_API_KEY) {
      parsed.decision.openaiDecisions.apiKey = this.env.OPENAI_API_KEY;
    }
    if (!parsed.decision.microsoftDecision.apiKey && this.env.MS_DECISION_API_KEY) {
      parsed.decision.microsoftDecision.apiKey = this.env.MS_DECISION_API_KEY;
    }
    if (!parsed.stt.deepgram.apiKey && this.env.DEEPGRAM_API_KEY) {
      parsed.stt.deepgram.apiKey = this.env.DEEPGRAM_API_KEY;
    }
    if (!parsed.stt.groq.apiKey && this.env.GROQ_API_KEY) {
      parsed.stt.groq.apiKey = this.env.GROQ_API_KEY;
    }

    if (this.runtimeMode === "ha-addon") {
      parsed.stt.activeProvider = "ha-assist";
      parsed.tts.activeProvider = "ha-assist";
    }

    return parsed;
  }

  private mapAddonOptions(options: Record<string, unknown>): Record<string, unknown> {
    const mapped: Record<string, unknown> = {};
    if (options.language === "nl" || options.language === "en") {
      mapped.language = options.language;
    }
    if (typeof options.wyoming_stt_host === "string" || typeof options.wyoming_stt_port === "number") {
      mapped.stt = {
        wyoming: {
          ...(typeof options.wyoming_stt_host === "string" ? { host: options.wyoming_stt_host } : {}),
          ...(typeof options.wyoming_stt_port === "number" ? { port: options.wyoming_stt_port } : {})
        }
      };
    }
    if (typeof options.wyoming_tts_host === "string" || typeof options.wyoming_tts_port === "number") {
      mapped.tts = {
        wyomingPiper: {
          ...(typeof options.wyoming_tts_host === "string" ? { host: options.wyoming_tts_host } : {}),
          ...(typeof options.wyoming_tts_port === "number" ? { port: options.wyoming_tts_port } : {})
        }
      };
    }
    if (
      typeof options.mqtt_enabled === "boolean" ||
      typeof options.mqtt_url === "string" ||
      typeof options.mqtt_username === "string" ||
      typeof options.mqtt_password === "string"
    ) {
      mapped.mqtt = {
        ...(typeof options.mqtt_enabled === "boolean" ? { enabled: options.mqtt_enabled } : {}),
        ...(typeof options.mqtt_url === "string" && options.mqtt_url.trim()
          ? { url: options.mqtt_url.trim() }
          : {}),
        ...(typeof options.mqtt_username === "string" ? { username: options.mqtt_username } : {}),
        ...(typeof options.mqtt_password === "string" ? { password: options.mqtt_password } : {})
      };
    }
    return mapped;
  }

  private persist(): void {
    const dir = path.dirname(this.configFilePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.configFilePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.config, null, 2), {
      encoding: "utf8",
      mode: 0o600
    });
    fs.renameSync(tmpPath, this.configFilePath);
  }
}
