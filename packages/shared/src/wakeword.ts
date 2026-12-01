import { z } from "zod";

export const WakeWordModelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  builtin: z.boolean().default(false),
  probabilityCutoff: z.number().min(0.1).max(0.999).default(0.9),
  slidingWindowSize: z.number().int().min(1).max(20).default(5),
  tensorArenaSize: z.number().int().min(8192).max(262144).default(32768),
  featureStepSize: z.number().int().min(5).max(30).default(10),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().min(8),
  createdAt: z.string().optional()
});
export type WakeWordModel = z.infer<typeof WakeWordModelSchema>;

export const WakeWordConfigSchema = z.object({
  activeModelId: z.string().default("hey_jarvis"),
  probabilityCutoffOverride: z.number().min(0.1).max(0.999).nullable().default(null),
  slidingWindowOverride: z.number().int().min(1).max(20).nullable().default(null)
});
export type WakeWordConfig = z.infer<typeof WakeWordConfigSchema>;

export const WakeWordUploadRequestSchema = z.object({
  name: z.string().min(1).max(48).optional(),
  filename: z.string().min(1).optional(),
  tfliteBase64: z.string().min(16),
  manifestJson: z.string().optional(),
  probabilityCutoff: z.number().min(0.1).max(0.999).optional(),
  slidingWindowSize: z.number().int().min(1).max(20).optional(),
  tensorArenaSize: z.number().int().min(8192).max(262144).optional(),
  activate: z.boolean().default(true)
});
export type WakeWordUploadRequest = z.infer<typeof WakeWordUploadRequestSchema>;

export const WakeWordActivateRequestSchema = z.object({
  modelId: z.string().min(1),
  probabilityCutoffOverride: z.number().min(0.1).max(0.999).nullable().optional(),
  slidingWindowOverride: z.number().int().min(1).max(20).nullable().optional()
});
export type WakeWordActivateRequest = z.infer<typeof WakeWordActivateRequestSchema>;

export const WakeWordListResponseSchema = z.object({
  activeModelId: z.string(),
  probabilityCutoffOverride: z.number().nullable(),
  slidingWindowOverride: z.number().nullable(),
  models: z.array(WakeWordModelSchema)
});
export type WakeWordListResponse = z.infer<typeof WakeWordListResponseSchema>;
