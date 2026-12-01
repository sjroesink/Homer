import fs from "node:fs";
import path from "node:path";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import Fastify, { FastifyInstance } from "fastify";
import { WebSocket } from "ws";
import {
  FirmwareManifest,
  FirmwareManifestSchema,
  HOMER_VERSION,
  HealthResponse,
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
import { ActiveWakeWordPush, SatelliteHub } from "./satellite-hub.js";
import { DeepgramStreamingSttProvider, MultipartWhisperSttProvider } from "./voice/cloud-stt.js";
import { NoneTtsProvider, OpenAiTtsProvider } from "./voice/cloud-tts.js";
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
  const wakeWordStore = new WakeWordStore({
    builtinDir:
      opts.builtinWakeWordsDir ??
      process.env.HOMER_WAKEWORDS_DIR ??
      path.resolve(process.cwd(), "packages/bridge/wakewords"),
    customDir: path.join(path.dirname(configStore.getConfigPath()), "wakewords")
  });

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
      tensorArenaSize: loaded.meta.tensorArenaSize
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
      exposedTargetsCount: haClient.getExposedTargets().length,
      maxTargets: cfg.entities.maxTargets,
      connectedSatellites: satelliteHub.listSatellites().length,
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
      }
    });

  const decisionRouter =
    opts.decisionRouter ?? new DecisionRouter(createDefaultDecisionProviders());

  const sttProviders = opts.sttProviders ?? [
    new WyomingSttProvider(),
    new DeepgramStreamingSttProvider(),
    new MultipartWhisperSttProvider("groq"),
    new MultipartWhisperSttProvider("openai-whisper")
  ];

  const ttsProviders = opts.ttsProviders ?? [
    new WyomingPiperTtsProvider(),
    new OpenAiTtsProvider(),
    new NoneTtsProvider()
  ];

  const pipeline = new VoicePipeline({
    getConfig: () => configStore.getConfig(),
    ha: haClient,
    decisionRouter,
    sttProviders,
    ttsProviders,
    onTrace: (trace) => broadcastEvent({ type: "trace", trace }),
    onWarn: (msg) => app.log.warn(msg)
  });

  const satelliteHub = new SatelliteHub({
    pipeline,
    getAuthToken: () => configStore.getConfig().satelliteAuthToken,
    getActiveWakeWord: getActiveWakeWordPush,
    onSatellitesChange: (satellites) => {
      broadcastEvent({ type: "satellites", satellites });
      broadcastEvent({ type: "health", health: getHealth() });
    }
  });

  const firmwareDistDir =
    opts.firmwareDistDir ??
    process.env.HOMER_FIRMWARE_DIR ??
    path.resolve(process.cwd(), "firmware/dist");

  const webDistDir =
    opts.webDistDir ??
    process.env.HOMER_WEB_DIR ??
    path.resolve(process.cwd(), "packages/web/dist");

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

    broadcastEvent({ type: "health", health: getHealth() });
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

  app.get("/api/satellites", async () => satelliteHub.listSatellites());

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
  }

  return {
    app,
    configStore,
    haClient,
    pipeline,
    satelliteHub,
    close: async () => {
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
