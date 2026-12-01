import { describe, expect, it } from "vitest";
import { ExposedTarget, HomerConfigSchema } from "@homer/shared";
import { DecisionRouter } from "../router.js";
import { createDefaultDecisionProviders } from "./index.js";

const TARGETS: ExposedTarget[] = [
  {
    id: "light.woonkamer",
    kind: "entity",
    domain: "light",
    name: "Woonkamer lamp",
    areaName: "Woonkamer",
    aliases: [],
    description: "Woonkamer lamp in Woonkamer [light]"
  },
  {
    id: "binary_sensor.achterdeur",
    kind: "entity",
    domain: "binary_sensor",
    name: "Achterdeur",
    aliases: [],
    description: "Achterdeur [binary_sensor]"
  }
];

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

describe("Decision API provider adapters", () => {
  it("maps Jev /v1/systemone request and normalizes noul/choice/score response", async () => {
    let capturedUrl = "";
    let capturedBody: Record<string, unknown> = {};
    let capturedAuth = "";

    const mockFetch: typeof fetch = async (url, init) => {
      capturedUrl = String(url);
      capturedAuth = (init?.headers as Record<string, string>).Authorization;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({
        model: "jev-1.13.0",
        answers: {
          is_command: { type: "noul", noul: 0.98 },
          intent: { type: "choice", choice: "control", confidence: 0.97 },
          target: { type: "choice", choice: "light.woonkamer", confidence: 0.95 },
          action: { type: "choice", choice: "set_level", confidence: 0.93 },
          level: { type: "score", score: 3.0 }
        }
      });
    };

    const router = new DecisionRouter(createDefaultDecisionProviders(mockFetch));
    const cfg = HomerConfigSchema.parse({
      decision: {
        activeProvider: "jev",
        jev: { apiKey: "jv_live_test123" }
      }
    }).decision;

    const res = await router.evaluate(
      { transcript: "Dim de woonkamer lamp een beetje", language: "nl", targets: TARGETS, timeoutMs: 2000 },
      cfg
    );

    expect(capturedUrl).toBe("https://api.typesafe.ai/v1/systemone");
    expect(capturedAuth).toBe("Bearer jv_live_test123");
    expect((capturedBody.questions as Record<string, unknown>).is_command).toBeTruthy();
    expect(res.status).toBe("ok");
    expect(res.providerId).toBe("jev");
    expect(res.targetId).toBe("light.woonkamer");
    expect(res.action).toBe("set_level");
    expect(res.level).toBe(3);
  });

  it("maps OpenAI Decisions /v1/decisions request and normalizes status query", async () => {
    let capturedUrl = "";
    const mockFetch: typeof fetch = async (url) => {
      capturedUrl = String(url);
      return jsonResponse({
        model: "gpt-6-luna",
        decisions: [
          { id: "is_command", probability: 0.96, value: true },
          { id: "intent", choice: "status_query", confidence: 0.95 },
          { id: "target", choice: "binary_sensor.achterdeur", confidence: 0.97 },
          { id: "action", choice: "query_state", confidence: 0.98 },
          { id: "level", score: 0 }
        ]
      });
    };

    const router = new DecisionRouter(createDefaultDecisionProviders(mockFetch));
    const cfg = HomerConfigSchema.parse({
      decision: {
        activeProvider: "openai-decisions",
        openaiDecisions: { apiKey: "sk-test-openai" }
      }
    }).decision;

    const res = await router.evaluate(
      { transcript: "Staat de achterdeur open?", language: "nl", targets: TARGETS, timeoutMs: 2000 },
      cfg
    );

    expect(capturedUrl).toBe("https://api.openai.com/v1/decisions");
    expect(res.status).toBe("ok");
    expect(res.intentType).toBe("status_query");
    expect(res.targetId).toBe("binary_sensor.achterdeur");
    expect(res.action).toBe("query_state");
    expect(res.level).toBeNull();
  });

  it("maps Microsoft-Decision-1 Foundry request and normalizes response", async () => {
    let capturedUrl = "";
    let capturedKey = "";
    const mockFetch: typeof fetch = async (url, init) => {
      capturedUrl = String(url);
      capturedKey = (init?.headers as Record<string, string>)["api-key"];
      return jsonResponse({
        model: "Microsoft-Decision-1",
        results: {
          is_command: { probability: 0.99 },
          intent: { choice: "control", confidence: 0.96 },
          target: { choice: "light.woonkamer", confidence: 0.94 },
          action: { choice: "turn_off", confidence: 0.95 },
          level: { score: 0 }
        }
      });
    };

    const router = new DecisionRouter(createDefaultDecisionProviders(mockFetch));
    const cfg = HomerConfigSchema.parse({
      decision: {
        activeProvider: "microsoft-decision-1",
        microsoftDecision: {
          baseUrl: "https://my-foundry.services.ai.azure.com/models/decisions",
          apiKey: "azure-key-123"
        }
      }
    }).decision;

    const res = await router.evaluate(
      { transcript: "Zet woonkamer lamp uit", language: "nl", targets: TARGETS, timeoutMs: 2000 },
      cfg
    );

    expect(capturedUrl).toContain("api-version=");
    expect(capturedKey).toBe("azure-key-123");
    expect(res.status).toBe("ok");
    expect(res.action).toBe("turn_off");
  });

  it("maps OpenAI-compatible / Ollama structured output and handles 401 auth failures", async () => {
    const mockFetch: typeof fetch = async (url) => {
      if (String(url).includes("auth-fail")) {
        return jsonResponse({ error: "unauthorized" }, 401);
      }
      return jsonResponse({
        model: "llama3.2:3b",
        choices: [
          {
            message: {
              content: JSON.stringify({
                isCommandProbability: 0.92,
                intentType: "control",
                targetId: "light.woonkamer",
                action: "turn_on",
                level: null,
                confidence: 0.91
              })
            }
          }
        ]
      });
    };

    const router = new DecisionRouter(createDefaultDecisionProviders(mockFetch));
    const cfg = HomerConfigSchema.parse({
      decision: {
        activeProvider: "openai-compatible",
        openaiCompatible: {
          baseUrl: "http://localhost:11434/v1/chat/completions",
          model: "llama3.2:3b"
        }
      }
    }).decision;

    const res = await router.evaluate(
      { transcript: "Woonkamer lamp aan", language: "nl", targets: TARGETS, timeoutMs: 2000 },
      cfg
    );
    expect(res.status).toBe("ok");
    expect(res.action).toBe("turn_on");

    const failRes = await router.evaluate(
      { transcript: "Woonkamer lamp aan", language: "nl", targets: TARGETS, timeoutMs: 2000 },
      {
        ...cfg,
        openaiCompatible: { ...cfg.openaiCompatible, baseUrl: "http://auth-fail/v1/chat/completions" }
      }
    );
    expect(failRes.status).toBe("error");
    expect(failRes.errorCode).toBe("AUTH_ERROR");
  });
});
