import { z } from "zod";
import { DecisionProviderIdSchema, LanguageSchema } from "./decision.js";
import { WakeWordConfigSchema } from "./wakeword.js";

export const SttProviderIdSchema = z.enum([
  "wyoming",
  "deepgram",
  "groq",
  "openai-whisper",
  "ha-assist"
]);
export type SttProviderId = z.infer<typeof SttProviderIdSchema>;

export const TtsProviderIdSchema = z.enum([
  "wyoming-piper",
  "openai-tts",
  "ha-assist",
  "none"
]);
export type TtsProviderId = z.infer<typeof TtsProviderIdSchema>;

export const HaAssistExecutionModeSchema = z.enum(["hybrid", "full-assist"]);
export type HaAssistExecutionMode = z.infer<typeof HaAssistExecutionModeSchema>;

export const HaAssistConfigSchema = z.object({
  pipelineId: z.string().default(""),
  executionMode: HaAssistExecutionModeSchema.default("hybrid")
});
export type HaAssistConfig = z.infer<typeof HaAssistConfigSchema>;

export const HaAssistPipelineInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  language: z.string(),
  conversationEngine: z.string(),
  conversationLanguage: z.string().nullable().optional(),
  sttEngine: z.string().nullable().optional(),
  sttLanguage: z.string().nullable().optional(),
  ttsEngine: z.string().nullable().optional(),
  ttsLanguage: z.string().nullable().optional(),
  ttsVoice: z.string().nullable().optional()
});
export type HaAssistPipelineInfo = z.infer<typeof HaAssistPipelineInfoSchema>;

export const HaAssistPipelinesResponseSchema = z.object({
  connected: z.boolean(),
  preferredPipelineId: z.string().nullable(),
  pipelines: z.array(HaAssistPipelineInfoSchema)
});
export type HaAssistPipelinesResponse = z.infer<typeof HaAssistPipelinesResponseSchema>;

export const HaIntegrationInstallStateSchema = z.enum([
  "not_installed",
  "outdated",
  "up_to_date",
  "unavailable"
]);
export type HaIntegrationInstallState = z.infer<typeof HaIntegrationInstallStateSchema>;

export const HaIntegrationStatusSchema = z.object({
  status: HaIntegrationInstallStateSchema,
  canInstall: z.boolean(),
  bundledVersion: z.string().nullable(),
  installedVersion: z.string().nullable(),
  targetPath: z.string().nullable(),
  restartRequired: z.boolean().default(false),
  message: z.string().optional()
});
export type HaIntegrationStatus = z.infer<typeof HaIntegrationStatusSchema>;

export const ControllableDomainsDefault = [
  "light",
  "switch",
  "cover",
  "climate",
  "fan",
  "media_player",
  "scene",
  "script",
  "lock"
] as const;

export const HomeAssistantConfigSchema = z.object({
  url: z.string().default("http://homeassistant.local:8123"),
  token: z.string().default("")
});

export const DecisionConfigSchema = z.object({
  activeProvider: DecisionProviderIdSchema.default("jev"),
  timeoutMs: z.number().int().min(200).max(30000).default(3000),
  minCommandProbability: z.number().min(0).max(1).default(0.65),
  minTargetConfidence: z.number().min(0).max(1).default(0.7),
  jev: z
    .object({
      baseUrl: z.string().default("https://api.typesafe.ai/v1/systemone"),
      apiKey: z.string().default(""),
      model: z.string().default("jev-latest")
    })
    .default({}),
  openaiDecisions: z
    .object({
      baseUrl: z.string().default("https://api.openai.com/v1/decisions"),
      apiKey: z.string().default(""),
      model: z.string().default("gpt-6-luna")
    })
    .default({}),
  microsoftDecision: z
    .object({
      baseUrl: z.string().default(""),
      apiKey: z.string().default(""),
      model: z.string().default("Microsoft-Decision-1"),
      apiVersion: z.string().default("2025-04-01-preview")
    })
    .default({}),
  openaiCompatible: z
    .object({
      baseUrl: z.string().default("http://localhost:11434/v1/chat/completions"),
      apiKey: z.string().default(""),
      model: z.string().default("llama3.2:3b")
    })
    .default({})
});

export const SttConfigSchema = z.object({
  activeProvider: SttProviderIdSchema.default("wyoming"),
  wyoming: z
    .object({
      host: z.string().default("localhost"),
      port: z.number().int().min(1).max(65535).default(10300)
    })
    .default({}),
  deepgram: z
    .object({
      apiKey: z.string().default(""),
      model: z.string().default("nova-3"),
      endpoint: z.string().default("wss://api.deepgram.com/v1/listen")
    })
    .default({}),
  groq: z
    .object({
      apiKey: z.string().default(""),
      model: z.string().default("whisper-large-v3-turbo"),
      baseUrl: z.string().default("https://api.groq.com/openai/v1/audio/transcriptions")
    })
    .default({}),
  openaiWhisper: z
    .object({
      apiKey: z.string().default(""),
      model: z.string().default("whisper-1"),
      baseUrl: z.string().default("https://api.openai.com/v1/audio/transcriptions")
    })
    .default({})
});

export const TtsConfigSchema = z.object({
  activeProvider: TtsProviderIdSchema.default("wyoming-piper"),
  wyomingPiper: z
    .object({
      host: z.string().default("localhost"),
      port: z.number().int().min(1).max(65535).default(10200),
      voice: z.string().default("")
    })
    .default({}),
  openaiTts: z
    .object({
      apiKey: z.string().default(""),
      model: z.string().default("gpt-4o-mini-tts"),
      voice: z.string().default("alloy"),
      baseUrl: z.string().default("https://api.openai.com/v1/audio/speech")
    })
    .default({})
});

export const EntityExposureConfigSchema = z.object({
  maxTargets: z.number().int().min(1).max(255).default(255),
  includeAreas: z.boolean().default(true),
  includeGlobalGroups: z.boolean().default(true),
  includeFloors: z.boolean().default(true),
  includeLabels: z.boolean().default(true),
  preferHaExposed: z.boolean().default(true),
  allowedDomains: z
    .array(z.string())
    .default([...ControllableDomainsDefault, "binary_sensor", "sensor"]),
  includedEntityIds: z.array(z.string()).default([]),
  excludedEntityIds: z.array(z.string()).default([])
});

export const QuickTileConfigSchema = z.object({
  label: z.string().min(1).max(24),
  entityId: z.string().min(1)
});
export type QuickTileConfig = z.infer<typeof QuickTileConfigSchema>;

export const DashboardConfigSchema = z.object({
  temperatureEntityId: z.string().default(""),
  tiles: z.array(QuickTileConfigSchema).max(4).default([]),
  screenOffEnabled: z.boolean().default(true),
  dimAfterSec: z.number().int().min(0).max(3600).default(20),
  offAfterSec: z.number().int().min(5).max(3600).default(60)
});
export type DashboardConfig = z.infer<typeof DashboardConfigSchema>;

export const MqttConfigSchema = z.object({
  enabled: z.boolean().default(false),
  url: z.string().default("mqtt://127.0.0.1:1883"),
  username: z.string().default(""),
  password: z.string().default(""),
  discoveryPrefix: z.string().default("homeassistant")
});
export type MqttConfig = z.infer<typeof MqttConfigSchema>;

export const SatelliteOverrideSchema = z.object({
  forceIrTx: z.boolean().default(false)
});
export type SatelliteOverride = z.infer<typeof SatelliteOverrideSchema>;

export const HomerConfigSchema = z.object({
  language: LanguageSchema.default("nl"),
  homeAssistant: HomeAssistantConfigSchema.default({}),
  haAssist: HaAssistConfigSchema.default({}),
  decision: DecisionConfigSchema.default({}),
  stt: SttConfigSchema.default({}),
  tts: TtsConfigSchema.default({}),
  entities: EntityExposureConfigSchema.default({}),
  wakeWord: WakeWordConfigSchema.default({}),
  dashboard: DashboardConfigSchema.default({}),
  mqtt: MqttConfigSchema.default({}),
  satelliteOverrides: z.record(z.string(), SatelliteOverrideSchema).default({}),
  satelliteAuthToken: z.string().default("")
});
export type HomerConfig = z.infer<typeof HomerConfigSchema>;

export const RedactedSecretMetaSchema = z.object({
  configured: z.boolean(),
  masked: z.string()
});
export type RedactedSecretMeta = z.infer<typeof RedactedSecretMetaSchema>;

export const RuntimeModeSchema = z.enum(["standalone", "ha-addon"]);
export type RuntimeMode = z.infer<typeof RuntimeModeSchema>;

export const PublicHomerConfigSchema = z.object({
  runtimeMode: RuntimeModeSchema,
  language: LanguageSchema,
  homeAssistant: z.object({
    url: z.string(),
    token: RedactedSecretMetaSchema
  }),
  haAssist: HaAssistConfigSchema,
  decision: z.object({
    activeProvider: DecisionProviderIdSchema,
    timeoutMs: z.number().int(),
    minCommandProbability: z.number(),
    minTargetConfidence: z.number(),
    jev: z.object({
      baseUrl: z.string(),
      model: z.string(),
      apiKey: RedactedSecretMetaSchema
    }),
    openaiDecisions: z.object({
      baseUrl: z.string(),
      model: z.string(),
      apiKey: RedactedSecretMetaSchema
    }),
    microsoftDecision: z.object({
      baseUrl: z.string(),
      model: z.string(),
      apiVersion: z.string(),
      apiKey: RedactedSecretMetaSchema
    }),
    openaiCompatible: z.object({
      baseUrl: z.string(),
      model: z.string(),
      apiKey: RedactedSecretMetaSchema
    })
  }),
  stt: z.object({
    activeProvider: SttProviderIdSchema,
    wyoming: z.object({ host: z.string(), port: z.number().int() }),
    deepgram: z.object({
      model: z.string(),
      endpoint: z.string(),
      apiKey: RedactedSecretMetaSchema
    }),
    groq: z.object({
      model: z.string(),
      baseUrl: z.string(),
      apiKey: RedactedSecretMetaSchema
    }),
    openaiWhisper: z.object({
      model: z.string(),
      baseUrl: z.string(),
      apiKey: RedactedSecretMetaSchema
    })
  }),
  tts: z.object({
    activeProvider: TtsProviderIdSchema,
    wyomingPiper: z.object({
      host: z.string(),
      port: z.number().int(),
      voice: z.string()
    }),
    openaiTts: z.object({
      model: z.string(),
      voice: z.string(),
      baseUrl: z.string(),
      apiKey: RedactedSecretMetaSchema
    })
  }),
  entities: EntityExposureConfigSchema,
  wakeWord: WakeWordConfigSchema,
  dashboard: DashboardConfigSchema,
  mqtt: z.object({
    enabled: z.boolean(),
    url: z.string(),
    username: z.string(),
    password: RedactedSecretMetaSchema,
    discoveryPrefix: z.string()
  }),
  satelliteOverrides: z.record(z.string(), SatelliteOverrideSchema),
  satelliteAuthToken: RedactedSecretMetaSchema
});
export type PublicHomerConfig = z.infer<typeof PublicHomerConfigSchema>;

export function maskSecret(value: string): RedactedSecretMeta {
  const trimmed = value.trim();
  if (!trimmed) {
    return { configured: false, masked: "" };
  }
  const suffix = trimmed.length > 4 ? trimmed.slice(-4) : "****";
  return {
    configured: true,
    masked: `••••${suffix}`
  };
}
