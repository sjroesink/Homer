import {
  DecisionActionSchema,
  DecisionIntentTypeSchema,
  DecisionRequest,
  HomerConfig
} from "@homer/shared";
import { DecisionProviderError } from "../router.js";
import { DecisionProvider, DecisionQuestionSet, RawProviderDecision } from "../types.js";
import { FetchLike, clamp01, mapHttpError } from "./jev.js";

export class OpenAiDecisionsProvider implements DecisionProvider {
  public readonly id = "openai-decisions" as const;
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
    const { baseUrl, apiKey, model } = config.openaiDecisions;
    if (!apiKey.trim()) {
      throw new DecisionProviderError(
        "AUTH_ERROR",
        "OpenAI Decisions API key is not configured"
      );
    }

    const body = {
      model,
      input: questions.stateText,
      questions: [
        {
          id: "is_command",
          type: "boolean",
          instructions: questions.isCommandInstructions
        },
        {
          id: "intent",
          type: "choice",
          instructions: questions.intentInstructions,
          options: Object.entries(questions.intentCriteria).map(([id, description]) => ({
            id,
            description
          }))
        },
        {
          id: "target",
          type: "choice",
          instructions: questions.targetInstructions,
          options: Object.entries(questions.targetCriteria).map(([id, description]) => ({
            id,
            description
          }))
        },
        {
          id: "action",
          type: "choice",
          instructions: questions.actionInstructions,
          options: Object.entries(questions.actionCriteria).map(([id, description]) => ({
            id,
            description
          }))
        },
        {
          id: "level",
          type: "score",
          instructions: questions.levelInstructions,
          scale: questions.levelScale
        }
      ]
    };

    const res = await this.fetchFn(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey.trim()}`
      },
      body: JSON.stringify(body),
      signal
    });

    if (!res.ok) {
      throw mapHttpError("OpenAI Decisions", res.status, await res.text());
    }

    const json = (await res.json()) as {
      model?: string;
      decisions?: Array<{
        id: string;
        value?: string | number | boolean;
        choice?: string;
        score?: number;
        probability?: number;
        confidence?: number;
      }>;
      answers?: Record<
        string,
        { value?: string | number | boolean; choice?: string; score?: number; probability?: number; confidence?: number }
      >;
    };

    const byId = new Map<
      string,
      { value?: string | number | boolean; choice?: string; score?: number; probability?: number; confidence?: number }
    >();

    if (Array.isArray(json.decisions)) {
      for (const item of json.decisions) {
        if (item?.id) byId.set(item.id, item);
      }
    } else if (json.answers && typeof json.answers === "object") {
      for (const [k, v] of Object.entries(json.answers)) {
        byId.set(k, v);
      }
    } else {
      throw new DecisionProviderError(
        "INVALID_RESPONSE",
        "OpenAI Decisions response missing decisions/answers"
      );
    }

    const isCmd = byId.get("is_command");
    const intent = byId.get("intent");
    const target = byId.get("target");
    const action = byId.get("action");
    const level = byId.get("level");

    const isCmdProb =
      typeof isCmd?.probability === "number"
        ? isCmd.probability
        : typeof isCmd?.value === "boolean"
          ? isCmd.value
            ? 0.95
            : 0.05
          : 0;

    const intentVal = String(intent?.choice ?? intent?.value ?? "none");
    const actionVal = String(action?.choice ?? action?.value ?? "none");
    const targetVal = target?.choice ?? (typeof target?.value === "string" ? target.value : null);
    const levelVal =
      typeof level?.score === "number"
        ? level.score
        : typeof level?.value === "number"
          ? level.value
          : null;

    const intentParsed = DecisionIntentTypeSchema.safeParse(intentVal);
    const actionParsed = DecisionActionSchema.safeParse(actionVal);

    return {
      model: json.model ?? model,
      isCommandProbability: clamp01(isCmdProb),
      intentType: intentParsed.success ? intentParsed.data : "none",
      targetId: targetVal,
      action: actionParsed.success ? actionParsed.data : "none",
      level: levelVal !== null ? Math.min(10, Math.max(0, Number(levelVal.toFixed(1)))) : null,
      confidence: clamp01(target?.confidence ?? target?.probability ?? intent?.confidence ?? 0)
    };
  }
}
