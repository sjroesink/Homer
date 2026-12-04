import fs from "node:fs";
import path from "node:path";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import Fastify, { FastifyInstance } from "fastify";
import { WebSocket } from "ws";
import {
  AssistRequestSchema,
  AssistResponse,
  BridgeDashboardStateMessage,
  DashboardTileState,
  FirmwareManifest,
  FirmwareManifestSchema,
  HOMER_VERSION,
  HealthResponse,
  IrDeviceCreateRequestSchema,
  IrDeviceUpdateRequestSchema,
  IrLearnRequestSchema,
  IrRawSendRequestSchema,
  IrSendRequestSchema,
  TestCommandRequestSchema,
  WakeWordActivateRequestSchema,
  WakeWordListResponse,
  WakeWordUploadRequestSchema,
  WebEventMessage
} from "@homer/shared";
import { ConfigStore, DeepPartial } from "./config/store.js";
import { createDefaultDecisionProviders } from "./decision/providers/index.js";
import { DecisionRouter } from "./decision/router.js";
import { HomeAssistantClient } from "./ha/client.js";
import { HaIntegrationInstaller } from "./ha/integration-installer.js";
import { HarmonyArchiveClient } from "./ir/harmony-client.js";
import { IrExecutionService } from "./ir/service.js";
import { IrDeviceStore } from "./ir/store.js";
import { MqttDiscoveryBridge } from "./mqtt/bridge.js";
import { ActiveWakeWordPush, SatelliteHub } from "./satellite-hub.js";
import { DeepgramStreamingSttProvider, MultipartWhisperSttProvider } from "./voice/cloud-stt.js";
import { NoneTtsProvider, OpenAiTtsProvider } from "./voice/cloud-tts.js";
import {
  HaAssistSttProvider,
  HaAssistTtsProvider,
  startFullHaAssistTurn
} from "./voice/ha-assist.js";
import { VoicePipeline } from "./voice/pipeline.js";
import { SttProvider, TtsProvider } from "./voice/types.js";
import { WyomingPiperTtsProvider, WyomingSttProvider } from "./voice/wyoming.js";
import { WakeWordStore } from "./wakewords/store.js";

export interface CreateHomerServerOptions {
  configStore?: ConfigStore;
  haClient?: HomeAssistantClient;
  decisionRouter?: DecisionRouter;
  sttProviders?: SttProvider[];
  ttsProviders?: TtsProvider[];
  webDistDir?: string;
  firmwareDistDir?: string;
  builtinWakeWordsDir?: string;
  bundledIntegrationDir?: string;
  haConfigDir?: string;
  autoConnectHa?: boolean;
  logger?: boolean;
}

export interface HomerServerBundle {
  app: FastifyInstance;
  configStore: ConfigStore;
  haClient: HomeAssistantClient;
  pipeline: VoicePipeline;
  satelliteHub: SatelliteHub;
  close: () => Promise<void>;
}

export async function createHomerServer(
  opts: CreateHomerServerOptions = {}
): Promise<HomerServerBundle> {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 4 * 1024 * 1024 });
  await app.register(cors, { origin: true });
  await app.register(websocket);

  const configStore = opts.configStore ?? new ConfigStore();
  const dataDir = path.dirname(configStore.getConfigPath());
  const wakeWordStore = new WakeWordStore({
    builtinDir:
      opts.builtinWakeWordsDir ??
      process.env.HOMER_WAKEWORDS_DIR ??
      path.resolve(process.cwd(), "packages/bridge/wakewords"),
    customDir: path.join(dataDir, "wakewords")
  });
  const irStore = new IrDeviceStore(path.join(dataDir, "ir-devices.json"));
  const harmonyClient = new HarmonyArchiveClient({
    cacheDir: path.join(dataDir, "harmony-cache")
  });
  let irService: IrExecutionService;
  let mqttBridge: MqttDiscoveryBridge;

  const getActiveWakeWordPush = (): ActiveWakeWordPush | null => {
    const wwCfg = configStore.getConfig().wakeWord;
    const loaded =
      wakeWordStore.getModel(wwCfg.activeModelId) ?? wakeWordStore.getModel("hey_jarvis");
    if (!loaded) return null;
    return {
      id: loaded.meta.id,
      name: loaded.meta.name,
      sha256: loaded.meta.sha256,
      tflite: loaded.tflite,
      probabilityCutoff: wwCfg.probabilityCutoffOverride ?? loaded.meta.probabilityCutoff,
      slidingWindowSize: wwCfg.slidingWindowOverride ?? loaded.meta.slidingWindowSize,
      tensorArenaSize: loaded.meta.tensorArenaSize,
      hasOverrides:
        wwCfg.probabilityCutoffOverride !== null || wwCfg.slidingWindowOverride !== null
    };
  };

  let dashboardPushTimer: NodeJS.Timeout | null = null;
  const scheduleDashboardPush = () => {
    if (dashboardPushTimer) return;
    dashboardPushTimer = setTimeout(() => {
      dashboardPushTimer = null;
      satelliteHub.pushDashboardToAll();
    }, 350);
  };

  const buildDashboardState = (): BridgeDashboardStateMessage => {
    const cfg = configStore.getConfig();
    const locale = cfg.language === "en" ? "en-GB" : "nl-NL";
    const tz = process.env.TZ || "Europe/Amsterdam";
    const now = new Date();
    const time = new Intl.DateTimeFormat(locale, {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).format(now);
    const date = new Intl.DateTimeFormat(locale, {
      timeZone: tz,
      weekday: "short",
      day: "numeric",
      month: "short"
    })
      .format(now)
      .replace(/\./g, "");

    const allStates = haClient.getAllStates();
    let lightsOn = 0;
    for (const s of allStates) {
      if (s.entity_id.startsWith("light.") && s.state === "on") {
        lightsOn++;
      }
    }

    // Temperature sensor: explicit config first, else auto-pick first numeric °C sensor (prefer woonkamer/living)
    let tempText = "";
    const configuredTemp = cfg.dashboard.temperatureEntityId.trim();
    const tempEntity = configuredTemp
      ? haClient.getEntityState(configuredTemp)
      : allStates
          .filter((s) => {
            if (!s.entity_id.startsWith("sensor.")) return false;
            const n = Number(s.state);
            if (!Number.isFinite(n)) return false;
            const dc = String(s.attributes?.device_class ?? "");
            const unit = String(s.attributes?.unit_of_measurement ?? "");
            return dc === "temperature" || unit.includes("°C");
          })
          .sort((a, b) => {
            const score = (id: string) =>
              /woonkamer|living|huiskamer|indoor|binnen/i.test(id) ? 0 : 1;
            return score(a.entity_id) - score(b.entity_id);
          })[0];

    if (tempEntity && Number.isFinite(Number(tempEntity.state))) {
      const val = Math.round(Number(tempEntity.state) * 10) / 10;
      tempText = `${val.toFixed(1)}°C`;
    } else {
      const dockTemp = satelliteHub
        .listSatellites()
        .find((s) => typeof s.temperatureC === "number")?.temperatureC;
      if (typeof dockTemp === "number") {
        tempText = `${dockTemp.toFixed(1)}°C`;
      }
    }

    const activeWw = getActiveWakeWordPush();
    const wakeWord = activeWw?.name ?? "Hey Jarvis";

    const tiles: DashboardTileState[] = [];
    if (cfg.dashboard.tiles.length > 0) {
      for (const t of cfg.dashboard.tiles.slice(0, 4)) {
        if (t.entityId.startsWith("ir:")) {
          tiles.push({
            label: t.label.slice(0, 20),
            entityId: t.entityId,
            state: "IR",
            active: false
          });
          continue;
        }
        const st = haClient.getEntityState(t.entityId);
        const stateStr = st?.state ?? "unknown";
        tiles.push({
          label: t.label.slice(0, 20),
          entityId: t.entityId,
          state: stateStr,
          active: stateStr === "on" || stateStr === "open" || stateStr === "playing"
        });
      }
    } else {
      const exposed = haClient.getExposedTargets();
      const preferred = exposed.filter((e) =>
        ["light", "switch", "scene", "script", "fan"].includes(e.domain)
      );
      for (const target of preferred.slice(0, 4)) {
        const st = haClient.getEntityState(target.id);
        const stateStr = st?.state ?? "off";
        tiles.push({
          label: target.name.slice(0, 20),
          entityId: target.id,
          state: stateStr,
          active: stateStr === "on" || stateStr === "open" || stateStr === "playing"
        });
      }
    }

    return {
      type: "dashboard_state",
      time,
      date,
      tempText,
      lightsOn,
      wakeWord,
      tiles,
      screenOffEnabled: cfg.dashboard.screenOffEnabled,
      dimAfterSec: cfg.dashboard.dimAfterSec,
      offAfterSec: cfg.dashboard.offAfterSec
    };
  };
  const eventClients = new Set<WebSocket>();

  const broadcastEvent = (event: WebEventMessage) => {
    const serialized = JSON.stringify(event);
    for (const ws of eventClients) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(serialized);
      }
    }
  };

  let haClient: HomeAssistantClient;
  const getHealth = (): HealthResponse => {
    const cfg = configStore.getConfig();
    return {
      ok: true,
      version: HOMER_VERSION,
      runtimeMode: configStore.getRuntimeMode(),
      haConnected: haClient.isConnected(),
      exposedTargetsCount:
        haClient.getExposedTargets().length + (irService ? irService.buildExposedTargets().length : 0),
      maxTargets: cfg.entities.maxTargets,
      connectedSatellites: satelliteHub.listSatellites().length,
      mqttConnected: mqttBridge ? mqttBridge.isConnected() : false,
      activeDecisionProvider: cfg.decision.activeProvider,
      activeSttProvider: cfg.stt.activeProvider,
      activeTtsProvider: cfg.tts.activeProvider
    };
  };

  haClient =
    opts.haClient ??
    new HomeAssistantClient({
      getConnection: () => configStore.getEffectiveHaConnection(),
      getEntityConfig: () => configStore.getConfig().entities,
      onStatusChange: () => {
        broadcastEvent({ type: "health", health: getHealth() });
        scheduleDashboardPush();
      },
      onStateChange: () => {
        scheduleDashboardPush();
      }
    });

  const decisionRouter =
    opts.decisionRouter ?? new DecisionRouter(createDefaultDecisionProviders());

  const sttProviders = opts.sttProviders ?? [
    new WyomingSttProvider(),
    new DeepgramStreamingSttProvider(),
    new MultipartWhisperSttProvider("groq"),
    new MultipartWhisperSttProvider("openai-whisper"),
    new HaAssistSttProvider({
      transport: haClient,
      getPipelineId: () => configStore.getConfig().haAssist.pipelineId
    })
  ];

  const ttsProviders = opts.ttsProviders ?? [
    new WyomingPiperTtsProvider(),
    new OpenAiTtsProvider(),
    new HaAssistTtsProvider({
      transport: haClient,
      getPipelineId: () => configStore.getConfig().haAssist.pipelineId
    }),
    new NoneTtsProvider()
  ];

  const pipeline = new VoicePipeline({
    getConfig: () => configStore.getConfig(),
    ha: haClient,
    decisionRouter,
    sttProviders,
    ttsProviders,
    getExtraTargets: () => irService.buildExposedTargets(),
    executeExtraDecision: (decision) => irService.executeDecision(decision),
    onTrace: (trace) => broadcastEvent({ type: "trace", trace }),
    onWarn: (msg) => app.log.warn(msg)
  });

  const satelliteHub = new SatelliteHub({
    pipeline,
    getAuthToken: () => configStore.getConfig().satelliteAuthToken,
    getForceIrTx: (deviceId) =>
      Boolean(configStore.getConfig().satelliteOverrides[deviceId]?.forceIrTx),
    getActiveWakeWord: getActiveWakeWordPush,
    getDashboardState: buildDashboardState,
    isFullAssistMode: () => {
      const cfg = configStore.getConfig();
      const usingHaAssist =
        configStore.getRuntimeMode() === "ha-addon" || cfg.stt.activeProvider === "ha-assist";
      return usingHaAssist && cfg.haAssist.executionMode === "full-assist";
    },
    startFullAssistTurn: (callbacks) =>
      startFullHaAssistTurn(haClient, {
        ...callbacks,
        pipelineId: configStore.getConfig().haAssist.pipelineId
      }),
    getActiveDecisionProvider: () => configStore.getConfig().decision.activeProvider,
    recordTrace: (trace) => pipeline.recordExternalTrace(trace),
    onTileAction: async (entityId: string) => {
      if (entityId.startsWith("ir:")) {
        const parts = entityId.split(":");
        const irDeviceId = parts[1] ?? "";
        const irCmd = parts.slice(2).join(":");
        if (irDeviceId && irCmd) {
          irService.sendDeviceCommand(irDeviceId, irCmd);
        }
        return;
      }
      const domain = entityId.split(".")[0] ?? "";
      if (!domain) return;
      if (domain === "scene" || domain === "script") {
        await haClient.callService(domain, "turn_on", {}, { entity_id: entityId });
      } else if (domain === "lock") {
        const cur = haClient.getEntityState(entityId)?.state;
        await haClient.callService(
          "lock",
          cur === "locked" ? "unlock" : "lock",
          {},
          { entity_id: entityId }
        );
      } else {
        await haClient.callService(domain, "toggle", {}, { entity_id: entityId });
      }
    },
    onSensorTelemetry: (sat) => {
      mqttBridge?.publishSatelliteTelemetry(sat);
      scheduleDashboardPush();
    },
    onSatellitesChange: (satellites) => {
      for (const sat of satellites) {
        mqttBridge?.publishSatelliteSensorDiscovery(sat);
      }
      broadcastEvent({ type: "satellites", satellites });
      broadcastEvent({ type: "health", health: getHealth() });
    }
  });

  irService = new IrExecutionService(irStore, satelliteHub);
  mqttBridge = new MqttDiscoveryBridge({
    getConfig: () => configStore.getConfig().mqtt,
    listIrDevices: () => irStore.list(),
    listSatellites: () => satelliteHub.listSatellites(),
    onIrCommand: (deviceId, commandName) => {
      irService.sendDeviceCommand(deviceId, commandName);
    },
    onStatusChange: () => {
      broadcastEvent({ type: "health", health: getHealth() });
    },
    onWarn: (msg) => app.log.warn(msg)
  });

  const clockInterval = setInterval(() => {
    satelliteHub.pushDashboardToAll();
  }, 30_000);

  const firmwareDistDir =
    opts.firmwareDistDir ??
    process.env.HOMER_FIRMWARE_DIR ??
    path.resolve(process.cwd(), "firmware/dist");

  const webDistDir =
    opts.webDistDir ??
    process.env.HOMER_WEB_DIR ??
    path.resolve(process.cwd(), "packages/web/dist");

  const integrationInstaller = new HaIntegrationInstaller({
    runtimeMode: configStore.getRuntimeMode(),
    bundledDir: opts.bundledIntegrationDir,
    haConfigDir: opts.haConfigDir
  });

  // --- REST API ---
  app.get("/api/health", async () => getHealth());

  app.get("/api/config", async () => configStore.getPublicConfig());

  app.put("/api/config", async (request, reply) => {
    const prevHa = configStore.getEffectiveHaConnection();
    try {
      const body = request.body as DeepPartial<import("@homer/shared").HomerConfig>;
      configStore.updateConfig(body);
    } catch (err) {
      return reply.status(400).send({
        error: err instanceof Error ? err.message : "Invalid configuration payload"
      });
    }

    const nextHa = configStore.getEffectiveHaConnection();
    if (prevHa.wsUrl !== nextHa.wsUrl || prevHa.token !== nextHa.token) {
      haClient.reconnect();
    }

    satelliteHub.refreshOverrides();
    mqttBridge.syncConnection();
    broadcastEvent({ type: "health", health: getHealth() });
    satelliteHub.pushDashboardToAll();
    return configStore.getPublicConfig();
  });

  app.get("/api/ha/entities", async () => {
    const { exposed, inventory } = haClient.getInventory();
    const cfg = configStore.getConfig();
    return {
      connected: haClient.isConnected(),
      exposedCount: exposed.length,
      maxTargets: cfg.entities.maxTargets,
      exposed,
      inventory
    };
  });

  app.get("/api/ha/assist/pipelines", async () => haClient.listAssistPipelines());

  app.get("/api/ha/integration/status", async () => integrationInstaller.getStatus());

  app.post("/api/ha/integration/install", async (_request, reply) => {
    try {
      return integrationInstaller.install();
    } catch (err) {
      return reply.status(400).send({
        error: err instanceof Error ? err.message : "Failed to install Homer integration"
      });
    }
  });

  app.get("/api/satellites", async () => satelliteHub.listSatellites());

  // --- IR Devices & Logitech Harmony Archive ---
  app.get<{ Querystring: { q?: string } }>("/api/ir/harmony/manufacturers", async (req, reply) => {
    try {
      return await harmonyClient.searchManufacturers(req.query.q ?? "", 40);
    } catch (err) {
      return reply.status(502).send({
        error: err instanceof Error ? err.message : "Failed to fetch Harmony manufacturers"
      });
    }
  });

  app.get<{ Querystring: { manufacturer?: string; q?: string } }>(
    "/api/ir/harmony/models",
    async (req, reply) => {
      if (!req.query.manufacturer?.trim()) {
        return reply.status(400).send({ error: "manufacturer query parameter is required" });
      }
      try {
        return await harmonyClient.searchModels(req.query.manufacturer, req.query.q ?? "", 50);
      } catch (err) {
        return reply.status(502).send({
          error: err instanceof Error ? err.message : "Failed to fetch Harmony models"
        });
      }
    }
  );

  app.get<{ Querystring: { manufacturer?: string; file?: string } }>(
    "/api/ir/harmony/device",
    async (req, reply) => {
      if (!req.query.manufacturer?.trim() || !req.query.file?.trim()) {
        return reply.status(400).send({ error: "manufacturer and file query parameters are required" });
      }
      try {
        return await harmonyClient.getDeviceProfile(req.query.manufacturer, req.query.file);
      } catch (err) {
        return reply.status(502).send({
          error: err instanceof Error ? err.message : "Failed to fetch Harmony device profile"
        });
      }
    }
  );

  app.get("/api/ir/devices", async () => irStore.list());

  app.post("/api/ir/devices", async (request, reply) => {
    const parsed = IrDeviceCreateRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues.map((i) => i.message).join("; ")
      });
    }
    try {
      const created = irStore.create(parsed.data);
      mqttBridge.publishIrDiscovery();
      broadcastEvent({ type: "health", health: getHealth() });
      return created;
    } catch (err) {
      return reply.status(400).send({
        error: err instanceof Error ? err.message : "Failed to create IR device"
      });
    }
  });

  app.put<{ Params: { id: string } }>("/api/ir/devices/:id", async (request, reply) => {
    const parsed = IrDeviceUpdateRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues.map((i) => i.message).join("; ")
      });
    }
    try {
      const updated = irStore.update(request.params.id, parsed.data);
      if (!updated) return reply.status(404).send({ error: "IR device not found" });
      mqttBridge.publishIrDiscovery();
      broadcastEvent({ type: "health", health: getHealth() });
      return updated;
    } catch (err) {
      return reply.status(400).send({
        error: err instanceof Error ? err.message : "Failed to update IR device"
      });
    }
  });

  app.delete<{ Params: { id: string } }>("/api/ir/devices/:id", async (request, reply) => {
    const deleted = irStore.delete(request.params.id);
    if (!deleted) return reply.status(404).send({ error: "IR device not found" });
    broadcastEvent({ type: "health", health: getHealth() });
    return { deleted: true };
  });

  app.post("/api/ir/send", async (request, reply) => {
    const parsed = IrSendRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues.map((i) => i.message).join("; ")
      });
    }
    try {
      return irService.sendDeviceCommand(
        parsed.data.deviceId,
        parsed.data.command,
        parsed.data.repeats
      );
    } catch (err) {
      return reply.status(400).send({
        error: err instanceof Error ? err.message : "Failed to send IR command"
      });
    }
  });

  app.post("/api/ir/send-raw", async (request, reply) => {
    const parsed = IrRawSendRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues.map((i) => i.message).join("; ")
      });
    }
    try {
      return irService.sendRawPronto(
        parsed.data.satelliteId,
        parsed.data.pronto,
        parsed.data.repeats
      );
    } catch (err) {
      return reply.status(400).send({
        error: err instanceof Error ? err.message : "Failed to send raw IR"
      });
    }
  });

  app.post("/api/ir/learn", async (request, reply) => {
    const parsed = IrLearnRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues.map((i) => i.message).join("; ")
      });
    }
    return irService.learnCommand(parsed.data.satelliteId, parsed.data.timeoutMs);
  });

  app.get("/api/wakewords", async (): Promise<WakeWordListResponse> => {
    const wwCfg = configStore.getConfig().wakeWord;
    return {
      activeModelId: wwCfg.activeModelId,
      probabilityCutoffOverride: wwCfg.probabilityCutoffOverride,
      slidingWindowOverride: wwCfg.slidingWindowOverride,
      models: wakeWordStore.listModels()
    };
  });

  app.post("/api/wakewords", async (request, reply) => {
    const parsed = WakeWordUploadRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues.map((i) => i.message).join("; ")
      });
    }
    try {
      const model = wakeWordStore.uploadModel(parsed.data);
      if (parsed.data.activate) {
        configStore.updateConfig({
          wakeWord: {
            activeModelId: model.id,
            probabilityCutoffOverride: null,
            slidingWindowOverride: null
          }
        });
        const push = getActiveWakeWordPush();
        if (push) satelliteHub.pushWakeWordToAll(push);
      }
      return model;
    } catch (err) {
      return reply.status(400).send({
        error: err instanceof Error ? err.message : "Failed to upload wake word"
      });
    }
  });

  app.put("/api/wakewords/active", async (request, reply) => {
    const parsed = WakeWordActivateRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues.map((i) => i.message).join("; ")
      });
    }
    const existing = wakeWordStore.getModel(parsed.data.modelId);
    if (!existing) {
      return reply.status(404).send({ error: `Wake word '${parsed.data.modelId}' not found` });
    }
    configStore.updateConfig({
      wakeWord: {
        activeModelId: parsed.data.modelId,
        ...(parsed.data.probabilityCutoffOverride !== undefined
          ? { probabilityCutoffOverride: parsed.data.probabilityCutoffOverride }
          : {}),
        ...(parsed.data.slidingWindowOverride !== undefined
          ? { slidingWindowOverride: parsed.data.slidingWindowOverride }
          : {})
      }
    });
    const push = getActiveWakeWordPush();
    if (push) satelliteHub.pushWakeWordToAll(push);

    const wwCfg = configStore.getConfig().wakeWord;
    return {
      activeModelId: wwCfg.activeModelId,
      probabilityCutoffOverride: wwCfg.probabilityCutoffOverride,
      slidingWindowOverride: wwCfg.slidingWindowOverride,
      models: wakeWordStore.listModels()
    };
  });

  app.delete<{ Params: { id: string } }>("/api/wakewords/:id", async (request, reply) => {
    const { id } = request.params;
    const deleted = wakeWordStore.deleteModel(id);
    if (!deleted) {
      return reply.status(404).send({ error: "Custom wake word model not found" });
    }
    if (configStore.getConfig().wakeWord.activeModelId === id) {
      configStore.updateConfig({
        wakeWord: {
          activeModelId: "hey_jarvis",
          probabilityCutoffOverride: null,
          slidingWindowOverride: null
        }
      });
      const push = getActiveWakeWordPush();
      if (push) satelliteHub.pushWakeWordToAll(push);
    }
    return { deleted: true };
  });

  app.get("/api/traces", async () => pipeline.getRecentTraces(50));

  app.post("/api/test-command", async (request, reply) => {
    const parsed = TestCommandRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues.map((i) => i.message).join("; ")
      });
    }

    const trace = await pipeline.processTextCommand({
      transcript: parsed.data.transcript,
      source: "test-console",
      dryRun: parsed.data.dryRun,
      providerOverride: parsed.data.providerOverride
    });

    return trace;
  });

  app.post("/api/assist", async (request, reply) => {
    const expectedToken = configStore.getConfig().satelliteAuthToken.trim();
    if (expectedToken) {
      const auth = String(request.headers.authorization ?? "");
      const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      if (provided !== expectedToken) {
        return reply.status(401).send({ error: "Invalid Homer API token" });
      }
    }

    const parsed = AssistRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: parsed.error.issues.map((i) => i.message).join("; ")
      });
    }

    const trace = await pipeline.processTextCommand({
      transcript: parsed.data.text,
      source: "ha-assist",
      dryRun: false,
      satelliteId: parsed.data.deviceId ?? undefined,
      satelliteName: "Home Assistant Assist"
    });

    const resp: AssistResponse = {
      responseText: trace.responseText,
      status: trace.decisionStatus,
      executed: trace.executed,
      intentType: trace.intentType,
      targetId: trace.targetId,
      targetName: trace.targetName,
      action: trace.action,
      latencyMs: trace.latency.actionTotalMs,
      conversationId: parsed.data.conversationId ?? trace.id
    };
    return resp;
  });

  app.get("/api/firmware/manifest", async (): Promise<FirmwareManifest> => {
    const manifestPath = path.join(firmwareDistDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      return {
        name: "Homer ESP32-S3-BOX-3 Satellite",
        version: HOMER_VERSION,
        chipFamily: "ESP32-S3",
        board: "esp32-s3-box-3",
        available: false,
        parts: []
      };
    }
    const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    return FirmwareManifestSchema.parse(raw);
  });

  app.get<{ Params: { file: string } }>("/api/firmware/:file", async (request, reply) => {
    const safeName = path.basename(request.params.file);
    if (!safeName || safeName !== request.params.file || !safeName.endsWith(".bin")) {
      return reply.status(400).send({ error: "Invalid firmware binary filename" });
    }
    const fullPath = path.join(firmwareDistDir, safeName);
    if (!fs.existsSync(fullPath)) {
      return reply.status(404).send({ error: "Firmware binary not found" });
    }
    reply.header("Content-Type", "application/octet-stream");
    reply.header("Cache-Control", "no-cache");
    return fs.createReadStream(fullPath);
  });

  // --- WebSockets ---
  app.get("/ws/satellite", { websocket: true }, (socket) => {
    satelliteHub.handleConnection(socket);
  });

  app.get("/ws/events", { websocket: true }, (socket) => {
    eventClients.add(socket);
    socket.send(JSON.stringify({ type: "health", health: getHealth() }));
    socket.send(
      JSON.stringify({ type: "satellites", satellites: satelliteHub.listSatellites() })
    );
    socket.on("close", () => {
      eventClients.delete(socket);
    });
  });

  // --- Static Web UI (supports HA Ingress relative paths) ---
  if (fs.existsSync(webDistDir)) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: "/",
      wildcard: false
    });

    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/") || req.url.startsWith("/ws/")) {
        return reply.status(404).send({ error: "Not found" });
      }
      const indexHtml = path.join(webDistDir, "index.html");
      if (fs.existsSync(indexHtml)) {
        return reply.type("text/html").send(fs.createReadStream(indexHtml));
      }
      return reply.status(404).send({ error: "Web UI not built" });
    });
  }

  if (opts.autoConnectHa !== false) {
    haClient.start();
    mqttBridge.syncConnection();
  }

  return {
    app,
    configStore,
    haClient,
    pipeline,
    satelliteHub,
    close: async () => {
      clearInterval(clockInterval);
      if (dashboardPushTimer) {
        clearTimeout(dashboardPushTimer);
        dashboardPushTimer = null;
      }
      mqttBridge.stop();
      haClient.stop();
      for (const ws of eventClients) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      eventClients.clear();
      await app.close();
    }
  };
}
