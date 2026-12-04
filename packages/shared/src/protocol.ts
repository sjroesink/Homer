import { z } from "zod";
import { SatelliteCapabilitiesSchema, SatelliteDockTypeSchema } from "./ir.js";

export const SatelliteUiStateSchema = z.enum([
  "idle",
  "listening",
  "processing",
  "success",
  "error",
  "muted",
  "disconnected"
]);
export type SatelliteUiState = z.infer<typeof SatelliteUiStateSchema>;

export const SatelliteHelloMessageSchema = z.object({
  type: z.literal("hello"),
  deviceId: z.string().min(1),
  name: z.string().min(1),
  firmwareVersion: z.string().min(1),
  board: z.string().default("esp32-s3-box-3"),
  sampleRate: z.number().int().default(16000),
  wakeWordId: z.string().optional(),
  wakeWordSha256: z.string().optional(),
  dock: SatelliteDockTypeSchema.optional(),
  capabilities: SatelliteCapabilitiesSchema.optional(),
  token: z.string().optional()
});

export const SatelliteWakeMessageSchema = z.object({
  type: z.literal("wake"),
  turnId: z.string().min(1),
  sampleRate: z.number().int().default(16000),
  trigger: z.enum(["wake_word", "touch"]).default("wake_word")
});

export const SatelliteEosMessageSchema = z.object({
  type: z.literal("eos"),
  turnId: z.string().min(1),
  reason: z.enum(["vad", "timeout", "manual"]).default("vad")
});

export const SatelliteMuteMessageSchema = z.object({
  type: z.literal("mute_state"),
  muted: z.boolean()
});

export const SatelliteTileActionMessageSchema = z.object({
  type: z.literal("tile_action"),
  tileIndex: z.number().int().min(0).max(3),
  entityId: z.string().min(1)
});

export const SatelliteSensorTelemetryMessageSchema = z.object({
  type: z.literal("sensor_telemetry"),
  temperatureC: z.number().min(-40).max(125).optional(),
  humidityPct: z.number().min(0).max(100).optional(),
  presence: z.boolean().optional()
});

export const SatelliteIrLearnedMessageSchema = z.object({
  type: z.literal("ir_learned"),
  requestId: z.string().optional(),
  ok: z.boolean(),
  carrierHz: z.number().int().min(20000).max(80000).default(38000),
  timingsUs: z.array(z.number().int().positive()).default([]),
  reason: z.string().optional()
});

export const SatellitePingMessageSchema = z.object({
  type: z.literal("ping"),
  ts: z.number().int().optional()
});

export const SatelliteInboundMessageSchema = z.discriminatedUnion("type", [
  SatelliteHelloMessageSchema,
  SatelliteWakeMessageSchema,
  SatelliteEosMessageSchema,
  SatelliteMuteMessageSchema,
  SatelliteTileActionMessageSchema,
  SatelliteSensorTelemetryMessageSchema,
  SatelliteIrLearnedMessageSchema,
  SatellitePingMessageSchema
]);
export type SatelliteInboundMessage = z.infer<typeof SatelliteInboundMessageSchema>;

export const BridgeUiStateMessageSchema = z.object({
  type: z.literal("ui_state"),
  state: SatelliteUiStateSchema,
  turnId: z.string().optional(),
  title: z.string().optional(),
  subtitle: z.string().optional(),
  latencyMs: z.number().nonnegative().optional(),
  chime: z.enum(["none", "listen", "success", "error"]).optional()
});

export const BridgeTtsStartMessageSchema = z.object({
  type: z.literal("tts_start"),
  turnId: z.string().min(1),
  sampleRate: z.number().int().default(16000),
  channels: z.number().int().default(1),
  bitsPerSample: z.number().int().default(16),
  text: z.string().optional()
});

export const BridgeTtsEndMessageSchema = z.object({
  type: z.literal("tts_end"),
  turnId: z.string().min(1)
});

export const BridgeWakeWordStartMessageSchema = z.object({
  type: z.literal("wake_word_start"),
  id: z.string().min(1),
  name: z.string().min(1),
  sha256: z.string().min(8),
  size: z.number().int().positive(),
  probabilityCutoff: z.number().min(0.1).max(0.999),
  slidingWindowSize: z.number().int().min(1).max(20),
  tensorArenaSize: z.number().int().min(8192).max(262144)
});

export const BridgeWakeWordEndMessageSchema = z.object({
  type: z.literal("wake_word_end"),
  id: z.string().min(1)
});

export const DashboardTileStateSchema = z.object({
  label: z.string(),
  entityId: z.string(),
  state: z.string(),
  active: z.boolean()
});
export type DashboardTileState = z.infer<typeof DashboardTileStateSchema>;

export const BridgeDashboardStateMessageSchema = z.object({
  type: z.literal("dashboard_state"),
  time: z.string(),
  date: z.string(),
  tempText: z.string(),
  lightsOn: z.number().int().nonnegative(),
  wakeWord: z.string(),
  tiles: z.array(DashboardTileStateSchema).max(4),
  screenOffEnabled: z.boolean().optional(),
  dimAfterSec: z.number().int().min(0).max(3600).optional(),
  offAfterSec: z.number().int().min(5).max(3600).optional()
});
export type BridgeDashboardStateMessage = z.infer<typeof BridgeDashboardStateMessageSchema>;

export const BridgeIrSendMessageSchema = z.object({
  type: z.literal("ir_send"),
  carrierHz: z.number().int().min(20000).max(80000).default(38000),
  timingsUs: z.array(z.number().int().positive()).min(2).max(1024),
  repeats: z.number().int().min(1).max(10).default(1)
});
export type BridgeIrSendMessage = z.infer<typeof BridgeIrSendMessageSchema>;

export const BridgeIrLearnStartMessageSchema = z.object({
  type: z.literal("ir_learn_start"),
  requestId: z.string().min(1),
  timeoutMs: z.number().int().min(1000).max(30000).default(10000)
});
export type BridgeIrLearnStartMessage = z.infer<typeof BridgeIrLearnStartMessageSchema>;

export const BridgePongMessageSchema = z.object({
  type: z.literal("pong"),
  ts: z.number().int().optional()
});

export const BridgeOutboundMessageSchema = z.discriminatedUnion("type", [
  BridgeUiStateMessageSchema,
  BridgeTtsStartMessageSchema,
  BridgeTtsEndMessageSchema,
  BridgeWakeWordStartMessageSchema,
  BridgeWakeWordEndMessageSchema,
  BridgeDashboardStateMessageSchema,
  BridgeIrSendMessageSchema,
  BridgeIrLearnStartMessageSchema,
  BridgePongMessageSchema
]);
export type BridgeOutboundMessage = z.infer<typeof BridgeOutboundMessageSchema>;

export const SerialProvisionPayloadSchema = z.object({
  cmd: z.literal("provision"),
  wifi_ssid: z.string().min(1),
  wifi_pass: z.string().default(""),
  bridge_url: z.string().min(1),
  device_name: z.string().min(1).default("BOX-3"),
  device_token: z.string().default("")
});
export type SerialProvisionPayload = z.infer<typeof SerialProvisionPayloadSchema>;

export const SerialProvisionResponseSchema = z.object({
  status: z.enum(["ok", "error", "wifi_connected", "bridge_connected"]),
  message: z.string().optional(),
  device_id: z.string().optional(),
  ip: z.string().optional()
});
export type SerialProvisionResponse = z.infer<typeof SerialProvisionResponseSchema>;
