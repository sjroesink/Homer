import {
  DecisionActionSchema,
  DecisionIntentTypeSchema,
  DecisionRequest,
  HomerConfig
} from "@homer/shared";
import { DecisionProviderError } from "../router.js";
import { DecisionProvider, DecisionQuestionSet, RawProviderDecision } from "../types.js";

export type FetchLike = typeof fetch;

export function mapHttpError(provider: string, status: number, bodyText: string): DecisionProviderError {
  if (status === 401 || status === 403) {
    return new DecisionProviderError("AUTH_ERROR", `${provider} authentication failed (${status})`);
  }
  if (status === 429) {
    return new DecisionProviderError("RATE_LIMIT", `${provider} rate limit exceeded (429)`);
  }
  return new DecisionProviderError(
    "HTTP_ERROR",
    `${provider} returned HTTP ${status}: ${bodyText.slice(0, 200)}`
  );
}

export class JevDecisionProvider implements DecisionProvider {
  public readonly id = "jev" as const;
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
    const { baseUrl, apiKey, model } = config.jev;
    if (!apiKey.trim()) {
      throw new DecisionProviderError("AUTH_ERROR", "Jev API key is not configured");
    }

    const body = {
      model,
      state: questions.stateText,
      questions: {
        is_command: {
          type: "noul",
          instructions: questions.isCommandInstructions
        },
        intent: {
          type: "choice",
          instructions: questions.intentInstructions,
          criteria: questions.intentCriteria
        },
        target: {
          type: "choice",
          instructions: questions.targetInstructions,
          criteria: questions.targetCriteria
        },
        action: {
          type: "choice",
          instructions: questions.actionInstructions,
          criteria: questions.actionCriteria
        },
        level: {
          type: "score",
          instructions: questions.levelInstructions,
          criteria: questions.levelScale
        }
      }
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
      throw mapHttpError("Jev", res.status, await res.text());
    }

    const json = (await res.json()) as {
      model?: string;
      answers?: {
        is_command?: { noul?: number };
        intent?: { choice?: string; confidence?: number };
        target?: { choice?: string; confidence?: number };
        action?: { choice?: string; confidence?: number };
        level?: { score?: number };
      };
    };

    const answers = json.answers;
    if (!answers) {
      throw new DecisionProviderError("INVALID_RESPONSE", "Jev response missing answers object");
    }

    const intentParsed = DecisionIntentTypeSchema.safeParse(answers.intent?.choice);
    const actionParsed = DecisionActionSchema.safeParse(answers.action?.choice);
    const rawLevel =
      typeof answers.level?.score === "number"
        ? Math.min(10, Math.max(0, Number(answers.level.score.toFixed(1))))
        : null;

    return {
      model: json.model ?? model,
      isCommandProbability: clamp01(answers.is_command?.noul ?? 0),
      intentType: intentParsed.success ? intentParsed.data : "none",
      targetId: answers.target?.choice ?? null,
      action: actionParsed.success ? actionParsed.data : "none",
      level: rawLevel,
      confidence: clamp01(answers.target?.confidence ?? answers.intent?.confidence ?? 0)
    };
  }
}

export function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.min(1, Math.max(0, val));
}
