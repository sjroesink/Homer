import { z } from "zod";
import {
  DecisionActionSchema,
  DecisionIntentTypeSchema,
  DecisionProviderIdSchema,
  DecisionStatusSchema
} from "./decision.js";
import { RuntimeModeSchema, SttProviderIdSchema, TtsProviderIdSchema } from "./config.js";
import { SatelliteCapabilitiesSchema, SatelliteDockTypeSchema } from "./ir.js";
import { SatelliteUiStateSchema } from "./protocol.js";

export const PipelineLatencySchema = z.object({
  sttMs: z.number().nonnegative(),
  decisionMs: z.number().nonnegative(),
  haMs: z.number().nonnegative(),
  ttsMs: z.number().nonnegative(),
  actionTotalMs: z.number().nonnegative(),
  totalMs: z.number().nonnegative()
});
export type PipelineLatency = z.infer<typeof PipelineLatencySchema>;

export const PipelineTraceSchema = z.object({
  id: z.string().min(1),
  timestamp: z.string(),
  source: z.enum(["satellite", "test-console", "ha-assist"]),
  satelliteId: z.string().optional(),
  satelliteName: z.string().optional(),
  dryRun: z.boolean().default(false),
  transcript: z.string(),
  sttProvider: SttProviderIdSchema.optional(),
  decisionProvider: DecisionProviderIdSchema,
  ttsProvider: TtsProviderIdSchema.optional(),
  decisionStatus: DecisionStatusSchema,
  intentType: DecisionIntentTypeSchema,
  targetId: z.string().nullable(),
  targetName: z.string().nullable(),
  action: DecisionActionSchema,
  level: z.number().nullable(),
  confidence: z.number().min(0).max(1),
  isCommandProbability: z.number().min(0).max(1),
  executed: z.boolean(),
  responseText: z.string(),
  errorMessage: z.string().optional(),
  latency: PipelineLatencySchema
});
export type PipelineTrace = z.infer<typeof PipelineTraceSchema>;

export const SatelliteInfoSchema = z.object({
  deviceId: z.string(),
  name: z.string(),
  board: z.string(),
  firmwareVersion: z.string(),
  connected: z.boolean(),
  muted: z.boolean(),
  uiState: SatelliteUiStateSchema,
  connectedAt: z.string(),
  lastSeenAt: z.string(),
  wakeWordId: z.string().optional(),
  dock: SatelliteDockTypeSchema.default("unknown"),
  capabilities: SatelliteCapabilitiesSchema.default({}),
  forceIrTx: z.boolean().default(false),
  temperatureC: z.number().optional(),
  humidityPct: z.number().optional(),
  presence: z.boolean().optional(),
  lastLatencyMs: z.number().nonnegative().optional()
});
export type SatelliteInfo = z.infer<typeof SatelliteInfoSchema>;

export const FirmwareBuildPartSchema = z.object({
  path: z.string().min(1),
  offset: z.number().int().nonnegative(),
  size: z.number().int().nonnegative().optional(),
  sha256: z.string().optional()
});

export const FirmwareManifestSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  chipFamily: z.literal("ESP32-S3"),
  board: z.string().default("esp32-s3-box-3"),
  builtAt: z.string().optional(),
  available: z.boolean().default(true),
  parts: z.array(FirmwareBuildPartSchema)
});
export type FirmwareManifest = z.infer<typeof FirmwareManifestSchema>;

export const TestCommandRequestSchema = z.object({
  transcript: z.string().min(1),
  dryRun: z.boolean().default(true),
  providerOverride: DecisionProviderIdSchema.optional()
});
export type TestCommandRequest = z.infer<typeof TestCommandRequestSchema>;

export const AssistRequestSchema = z.object({
  text: z.string().min(1),
  language: z.string().optional(),
  conversationId: z.string().nullable().optional(),
  deviceId: z.string().nullable().optional()
});
export type AssistRequest = z.infer<typeof AssistRequestSchema>;

export const AssistResponseSchema = z.object({
  responseText: z.string(),
  status: DecisionStatusSchema,
  executed: z.boolean(),
  intentType: DecisionIntentTypeSchema,
  targetId: z.string().nullable(),
  targetName: z.string().nullable(),
  action: DecisionActionSchema,
  latencyMs: z.number().nonnegative(),
  conversationId: z.string().optional()
});
export type AssistResponse = z.infer<typeof AssistResponseSchema>;

export const HealthResponseSchema = z.object({
  ok: z.boolean(),
  version: z.string(),
  runtimeMode: RuntimeModeSchema,
  haConnected: z.boolean(),
  exposedTargetsCount: z.number().int().nonnegative(),
  maxTargets: z.number().int().positive(),
  connectedSatellites: z.number().int().nonnegative(),
  mqttConnected: z.boolean().optional(),
  activeDecisionProvider: DecisionProviderIdSchema,
  activeSttProvider: SttProviderIdSchema,
  activeTtsProvider: TtsProviderIdSchema
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const WebEventMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("trace"),
    trace: PipelineTraceSchema
  }),
  z.object({
    type: z.literal("satellites"),
    satellites: z.array(SatelliteInfoSchema)
  }),
  z.object({
    type: z.literal("health"),
    health: HealthResponseSchema
  })
]);
export type WebEventMessage = z.infer<typeof WebEventMessageSchema>;
