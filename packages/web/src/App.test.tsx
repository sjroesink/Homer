import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ProvidersView } from "./components/ProvidersView";
import { TestConsoleView } from "./components/TestConsoleView";

describe("Homer Web UI components", () => {
  it("renders ProvidersView with masked API key metadata and allows switching Decision API", () => {
    const onUpdated = vi.fn();
    render(
      <ProvidersView
        onUpdated={onUpdated}
        config={{
          runtimeMode: "standalone",
          language: "nl",
          homeAssistant: {
            url: "http://nuc.local:8123",
            token: { configured: true, masked: "••••1234" }
          },
          haAssist: {
            pipelineId: "",
            executionMode: "hybrid"
          },
          decision: {
            activeProvider: "jev",
            timeoutMs: 3000,
            minCommandProbability: 0.65,
            minTargetConfidence: 0.7,
            jev: {
              baseUrl: "https://api.typesafe.ai/v1/systemone",
              model: "jev-latest",
              apiKey: { configured: true, masked: "••••9999" }
            },
            openaiDecisions: {
              baseUrl: "https://api.openai.com/v1/decisions",
              model: "gpt-6-luna",
              apiKey: { configured: false, masked: "" }
            },
            microsoftDecision: {
              baseUrl: "",
              model: "Microsoft-Decision-1",
              apiVersion: "2025-04-01-preview",
              apiKey: { configured: false, masked: "" }
            },
            openaiCompatible: {
              baseUrl: "http://localhost:11434/v1/chat/completions",
              model: "llama3.2:3b",
              apiKey: { configured: false, masked: "" }
            }
          },
          stt: {
            activeProvider: "wyoming",
            wyoming: { host: "localhost", port: 10300 },
            deepgram: {
              model: "nova-3",
              endpoint: "wss://api.deepgram.com/v1/listen",
              apiKey: { configured: false, masked: "" }
            },
            groq: {
              model: "whisper-large-v3-turbo",
              baseUrl: "https://api.groq.com/openai/v1/audio/transcriptions",
              apiKey: { configured: false, masked: "" }
            },
            openaiWhisper: {
              model: "whisper-1",
              baseUrl: "https://api.openai.com/v1/audio/transcriptions",
              apiKey: { configured: false, masked: "" }
            }
          },
          tts: {
            activeProvider: "wyoming-piper",
            wyomingPiper: { host: "localhost", port: 10200, voice: "" },
            openaiTts: {
              model: "gpt-4o-mini-tts",
              voice: "alloy",
              baseUrl: "https://api.openai.com/v1/audio/speech",
              apiKey: { configured: false, masked: "" }
            }
          },
          entities: {
            maxTargets: 255,
            includeAreas: true,
            includeGlobalGroups: true,
            includeFloors: true,
            includeLabels: true,
            preferHaExposed: true,
            allowedDomains: ["light"],
            includedEntityIds: [],
            excludedEntityIds: []
          },
          wakeWord: {
            activeModelId: "hey_jarvis",
            probabilityCutoffOverride: null,
            slidingWindowOverride: null
          },
          dashboard: {
            temperatureEntityId: "",
            tiles: [],
            screenOffEnabled: true,
            dimAfterSec: 20,
            offAfterSec: 60
          },
          mqtt: {
            enabled: false,
            url: "mqtt://127.0.0.1:1883",
            username: "",
            password: { configured: false, masked: "" },
            discoveryPrefix: "homeassistant"
          },
          satelliteOverrides: {},
          satelliteAuthToken: { configured: false, masked: "" }
        }}
      />
    );

    expect(screen.getByText(/••••9999/)).toBeTruthy();
    expect(screen.getByLabelText(/Active STT Provider/i)).toBeTruthy();
    expect(screen.getByLabelText(/Active TTS Provider/i)).toBeTruthy();
    const select = screen.getByLabelText(/Active Decision API/i) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "openai-decisions" } });
    expect(select.value).toBe("openai-decisions");
  });

  it("hides standalone STT/TTS cards and shows Home Assistant Assist card in ha-addon mode", () => {
    render(
      <ProvidersView
        onUpdated={vi.fn()}
        config={{
          runtimeMode: "ha-addon",
          language: "nl",
          homeAssistant: {
            url: "http://supervisor/core",
            token: { configured: true, masked: "••••1234" }
          },
          haAssist: {
            pipelineId: "",
            executionMode: "hybrid"
          },
          decision: {
            activeProvider: "jev",
            timeoutMs: 3000,
            minCommandProbability: 0.65,
            minTargetConfidence: 0.7,
            jev: {
              baseUrl: "https://api.typesafe.ai/v1/systemone",
              model: "jev-latest",
              apiKey: { configured: true, masked: "••••9999" }
            },
            openaiDecisions: {
              baseUrl: "https://api.openai.com/v1/decisions",
              model: "gpt-6-luna",
              apiKey: { configured: false, masked: "" }
            },
            microsoftDecision: {
              baseUrl: "",
              model: "Microsoft-Decision-1",
              apiVersion: "2025-04-01-preview",
              apiKey: { configured: false, masked: "" }
            },
            openaiCompatible: {
              baseUrl: "http://localhost:11434/v1/chat/completions",
              model: "llama3.2:3b",
              apiKey: { configured: false, masked: "" }
            }
          },
          stt: {
            activeProvider: "ha-assist",
            wyoming: { host: "localhost", port: 10300 },
            deepgram: {
              model: "nova-3",
              endpoint: "wss://api.deepgram.com/v1/listen",
              apiKey: { configured: false, masked: "" }
            },
            groq: {
              model: "whisper-large-v3-turbo",
              baseUrl: "https://api.groq.com/openai/v1/audio/transcriptions",
              apiKey: { configured: false, masked: "" }
            },
            openaiWhisper: {
              model: "whisper-1",
              baseUrl: "https://api.openai.com/v1/audio/transcriptions",
              apiKey: { configured: false, masked: "" }
            }
          },
          tts: {
            activeProvider: "ha-assist",
            wyomingPiper: { host: "localhost", port: 10200, voice: "" },
            openaiTts: {
              model: "gpt-4o-mini-tts",
              voice: "alloy",
              baseUrl: "https://api.openai.com/v1/audio/speech",
              apiKey: { configured: false, masked: "" }
            }
          },
          entities: {
            maxTargets: 255,
            includeAreas: true,
            includeGlobalGroups: true,
            includeFloors: true,
            includeLabels: true,
            preferHaExposed: true,
            allowedDomains: ["light"],
            includedEntityIds: [],
            excludedEntityIds: []
          },
          wakeWord: {
            activeModelId: "hey_jarvis",
            probabilityCutoffOverride: null,
            slidingWindowOverride: null
          },
          dashboard: {
            temperatureEntityId: "",
            tiles: [],
            screenOffEnabled: true,
            dimAfterSec: 20,
            offAfterSec: 60
          },
          mqtt: {
            enabled: false,
            url: "mqtt://127.0.0.1:1883",
            username: "",
            password: { configured: false, masked: "" },
            discoveryPrefix: "homeassistant"
          },
          satelliteOverrides: {},
          satelliteAuthToken: { configured: false, masked: "" }
        }}
      />
    );

    expect(screen.queryByLabelText(/Active STT Provider/i)).toBeNull();
    expect(screen.queryByLabelText(/Active TTS Provider/i)).toBeNull();
    expect(screen.getByText(/Home Assistant Assist \(STT & TTS\)/i)).toBeTruthy();
    expect(screen.getByLabelText(/Home Assistant Voice Assistant/i)).toBeTruthy();
    expect(screen.getByLabelText(/BOX-3 Execution Mode/i)).toBeTruthy();
  });

  it("renders TestConsoleView with per-stage latency traces", () => {
    render(
      <TestConsoleView
        onNewTrace={vi.fn()}
        traces={[
          {
            id: "tr-1",
            timestamp: new Date().toISOString(),
            source: "satellite",
            dryRun: false,
            transcript: "Zet woonkamer uit",
            decisionProvider: "jev",
            decisionStatus: "ok",
            intentType: "control",
            targetId: "light.woonkamer",
            targetName: "Woonkamer",
            action: "turn_off",
            level: null,
            confidence: 0.96,
            isCommandProbability: 0.98,
            executed: true,
            responseText: "Woonkamer staat uit",
            latency: {
              sttMs: 110,
              decisionMs: 145,
              haMs: 14,
              ttsMs: 65,
              actionTotalMs: 269,
              totalMs: 334
            }
          }
        ]}
      />
    );

    expect(screen.getByText("Zet woonkamer uit")).toBeTruthy();
    expect(screen.getByText("269 ms")).toBeTruthy();
    expect(screen.getByText("Woonkamer staat uit")).toBeTruthy();
  });
});
