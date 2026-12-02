import { z } from "zod";

export const LanguageSchema = z.enum(["nl", "en"]);
export type Language = z.infer<typeof LanguageSchema>;

export const DecisionProviderIdSchema = z.enum([
  "jev",
  "openai-decisions",
  "microsoft-decision-1",
  "openai-compatible"
]);
export type DecisionProviderId = z.infer<typeof DecisionProviderIdSchema>;

export const DecisionIntentTypeSchema = z.enum([
  "control",
  "status_query",
  "none"
]);
export type DecisionIntentType = z.infer<typeof DecisionIntentTypeSchema>;

export const DecisionActionSchema = z.enum([
  "turn_on",
  "turn_off",
  "toggle",
  "set_level",
  "set_temperature",
  "open",
  "close",
  "activate",
  "volume_up",
  "volume_down",
  "mute",
  "query_state",
  "none"
]);
export type DecisionAction = z.infer<typeof DecisionActionSchema>;

export const ExposedTargetKindSchema = z.enum(["entity", "area", "group"]);
export type ExposedTargetKind = z.infer<typeof ExposedTargetKindSchema>;

export const ExposedTargetSchema = z.object({
  id: z.string().min(1),
  kind: ExposedTargetKindSchema,
  domain: z.string().min(1),
  name: z.string().min(1),
  areaName: z.string().optional(),
  aliases: z.array(z.string()).default([]),
  description: z.string().min(1),
  currentState: z.string().optional(),
  unitOfMeasurement: z.string().optional()
});
export type ExposedTarget = z.infer<typeof ExposedTargetSchema>;

export const DecisionRequestSchema = z.object({
  transcript: z.string().min(1),
  language: LanguageSchema.default("nl"),
  targets: z.array(ExposedTargetSchema).max(255),
  timeoutMs: z.number().int().min(100).max(30000).default(3000)
});
export type DecisionRequest = z.infer<typeof DecisionRequestSchema>;

export const DecisionStatusSchema = z.enum([
  "ok",
  "rejected_non_command",
  "low_confidence",
  "error"
]);
export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;

export const DecisionResultSchema = z.object({
  status: DecisionStatusSchema,
  providerId: DecisionProviderIdSchema,
  model: z.string().optional(),
  isCommandProbability: z.number().min(0).max(1),
  intentType: DecisionIntentTypeSchema,
  targetId: z.string().nullable(),
  action: DecisionActionSchema,
  level: z.number().min(0).max(10).nullable().default(null),
  confidence: z.number().min(0).max(1),
  rawLatencyMs: z.number().nonnegative(),
  errorCode: z.string().optional(),
  errorMessage: z.string().optional()
});
export type DecisionResult = z.infer<typeof DecisionResultSchema>;
