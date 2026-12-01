import {
  DecisionActionSchema,
  DecisionIntentTypeSchema,
  DecisionRequest,
  HomerConfig
} from "@homer/shared";
import { DecisionProviderError } from "../router.js";
import { DecisionProvider, DecisionQuestionSet, RawProviderDecision } from "../types.js";
import { FetchLike, clamp01, mapHttpError } from "./jev.js";

export class OpenAiCompatibleDecisionProvider implements DecisionProvider {
  public readonly id = "openai-compatible" as const;
  private readonly fetchFn: FetchLike;

  constructor(fetchFn: FetchLike = fetch) {
    this.fetchFn = fetchFn;
  }

  public async evaluate(
    _req: DecisionRequest,
    questions: DecisionQuestionSet,
    config: HomerConfig["decision"],
    signal: AbortSignal
  ): Promise<RawProviderDecision> {
    const { baseUrl, apiKey, model } = config.openaiCompatible;
    if (!baseUrl.trim()) {
      throw new DecisionProviderError(
        "CONFIG_ERROR",
        "OpenAI-compatible endpoint URL is not configured"
      );
    }

    const targetsList = Object.entries(questions.targetCriteria)
      .map(([id, desc]) => `- ${id}: ${desc}`)
      .join("\n");

    const actionsList = Object.keys(questions.actionCriteria).join(", ");

    const systemPrompt = [
      "You are a fast smart-home decision router. Respond ONLY with a single JSON object.",
      "Schema: {\"isCommandProbability\":0..1,\"intentType\":\"control|status_query|none\",\"targetId\":\"<id or none>\",\"action\":\"<action>\",\"level\":0..10 or null,\"confidence\":0..1}",
      `Valid actions: ${actionsList}`,
      "Available targets:",
      targetsList
    ].join("\n");

    const headers: Record<string, string> = {
      "Content-Type": "application/json"
    };
    if (apiKey.trim()) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
    }

    const res = await this.fetchFn(baseUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: questions.stateText }
        ]
      }),
      signal
    });

    if (!res.ok) {
      throw mapHttpError("OpenAI-compatible", res.status, await res.text());
    }

    const json = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = json.choices?.[0]?.message?.content;
    if (!content) {
      throw new DecisionProviderError(
        "INVALID_RESPONSE",
        "OpenAI-compatible response missing choices[0].message.content"
      );
    }

    let parsedContent: Record<string, unknown>;
    try {
      parsedContent = JSON.parse(content) as Record<string, unknown>;
    } catch {
      throw new DecisionProviderError(
        "INVALID_RESPONSE",
        "OpenAI-compatible provider did not return valid JSON"
      );
    }

    const intentParsed = DecisionIntentTypeSchema.safeParse(parsedContent.intentType);
    const actionParsed = DecisionActionSchema.safeParse(parsedContent.action);
    const rawLevel =
      typeof parsedContent.level === "number"
        ? Math.min(10, Math.max(0, Number(parsedContent.level.toFixed(1))))
        : null;

    return {
      model: json.model ?? model,
      isCommandProbability: clamp01(Number(parsedContent.isCommandProbability ?? 0)),
      intentType: intentParsed.success ? intentParsed.data : "none",
      targetId: typeof parsedContent.targetId === "string" ? parsedContent.targetId : null,
      action: actionParsed.success ? actionParsed.data : "none",
      level: rawLevel,
      confidence: clamp01(Number(parsedContent.confidence ?? 0))
    };
  }
}
