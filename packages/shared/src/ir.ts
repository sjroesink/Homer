import { z } from "zod";

export const SatelliteDockTypeSchema = z.enum(["sensor", "standard", "unknown"]);
export type SatelliteDockType = z.infer<typeof SatelliteDockTypeSchema>;

export const SatelliteCapabilitiesSchema = z.object({
  irTx: z.boolean().default(false),
  irRx: z.boolean().default(false),
  radar: z.boolean().default(false),
  tempHumidity: z.boolean().default(false)
});
export type SatelliteCapabilities = z.infer<typeof SatelliteCapabilitiesSchema>;

export const IrDeviceCategorySchema = z.enum([
  "tv",
  "soundbar",
  "receiver",
  "ac",
  "fan",
  "projector",
  "other"
]);
export type IrDeviceCategory = z.infer<typeof IrDeviceCategorySchema>;

export const IrCommandSchema = z.object({
  name: z.string().min(1).max(64),
  label: z.string().min(1).max(40).optional(),
  pronto: z.string().min(16),
  protocol: z.string().optional(),
  source: z.enum(["harmony", "learned", "manual"]).default("harmony"),
  exposeToVoice: z.boolean().default(false),
  exposeToMqtt: z.boolean().default(true)
});
export type IrCommand = z.infer<typeof IrCommandSchema>;

export const IrDeviceSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(64),
  area: z.string().max(48).default(""),
  category: IrDeviceCategorySchema.default("tv"),
  manufacturer: z.string().default(""),
  model: z.string().default(""),
  satelliteId: z.string().min(1),
  exposeToVoice: z.boolean().default(true),
  volumeStepRepeats: z.number().int().min(1).max(10).default(3),
  commands: z.array(IrCommandSchema).default([]),
  createdAt: z.string(),
  updatedAt: z.string()
});
export type IrDevice = z.infer<typeof IrDeviceSchema>;

export const IrDeviceCreateRequestSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  name: z.string().min(1).max(64),
  area: z.string().max(48).default(""),
  category: IrDeviceCategorySchema.default("tv"),
  manufacturer: z.string().default(""),
  model: z.string().default(""),
  satelliteId: z.string().min(1),
  exposeToVoice: z.boolean().default(true),
  volumeStepRepeats: z.number().int().min(1).max(10).default(3),
  commands: z.array(IrCommandSchema).default([])
});
export type IrDeviceCreateRequest = z.infer<typeof IrDeviceCreateRequestSchema>;

export const IrDeviceUpdateRequestSchema = IrDeviceCreateRequestSchema.partial();
export type IrDeviceUpdateRequest = z.infer<typeof IrDeviceUpdateRequestSchema>;

export const IrSendRequestSchema = z.object({
  deviceId: z.string().min(1),
  command: z.string().min(1),
  repeats: z.number().int().min(1).max(10).optional()
});
export type IrSendRequest = z.infer<typeof IrSendRequestSchema>;

export const IrRawSendRequestSchema = z.object({
  satelliteId: z.string().min(1),
  pronto: z.string().min(16),
  repeats: z.number().int().min(1).max(10).default(1)
});
export type IrRawSendRequest = z.infer<typeof IrRawSendRequestSchema>;

export const IrLearnRequestSchema = z.object({
  satelliteId: z.string().min(1),
  timeoutMs: z.number().int().min(1000).max(30000).default(10000)
});
export type IrLearnRequest = z.infer<typeof IrLearnRequestSchema>;

export const HarmonyCommandPreviewSchema = z.object({
  name: z.string(),
  protocol: z.string().optional(),
  pronto: z.string().optional(),
  hasPronto: z.boolean()
});
export type HarmonyCommandPreview = z.infer<typeof HarmonyCommandPreviewSchema>;

export const HarmonyDeviceProfileSchema = z.object({
  manufacturer: z.string(),
  model: z.string(),
  deviceType: z.number().optional(),
  commands: z.array(HarmonyCommandPreviewSchema)
});
export type HarmonyDeviceProfile = z.infer<typeof HarmonyDeviceProfileSchema>;
