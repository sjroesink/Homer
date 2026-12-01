import {
  DecisionActionSchema,
  DecisionIntentTypeSchema,
  DecisionRequest,
  HomerConfig
} from "@homer/shared";
import { DecisionProviderError } from "../router.js";
import { DecisionProvider, DecisionQuestionSet, RawProviderDecision } from "../types.js";
import { FetchLike, clamp01, mapHttpError } from "./jev.js";

export class MicrosoftDecisionProvider implements DecisionProvider {
  public readonly id = "microsoft-decision-1" as const;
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
    const { baseUrl, apiKey, model, apiVersion } = config.microsoftDecision;
    if (!baseUrl.trim()) {
      throw new DecisionProviderError(
        "CONFIG_ERROR",
        "Microsoft-Decision-1 endpoint URL is not configured"
      );
    }
    if (!apiKey.trim()) {
      throw new DecisionProviderError(
        "AUTH_ERROR",
        "Microsoft-Decision-1 API key is not configured"
      );
    }

    const url = baseUrl.includes("api-version=")
      ? baseUrl
      : `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}api-version=${encodeURIComponent(apiVersion)}`;

    const body = {
      model,
      context: questions.stateText,
      questions: {
        is_command: {
          type: "boolean",
          instructions: questions.isCommandInstructions
        },
        intent: {
          type: "choice",
          instructions: questions.intentInstructions,
          choices: questions.intentCriteria
        },
        target: {
          type: "choice",
          instructions: questions.targetInstructions,
          choices: questions.targetCriteria
        },
        action: {
          type: "choice",
          instructions: questions.actionInstructions,
          choices: questions.actionCriteria
        },
        level: {
          type: "score",
          instructions: questions.levelInstructions,
          levels: questions.levelScale
        }
      }
    };

    const trimmedKey = apiKey.trim();
    const headers: Record<string, string> = {
      "Content-Type": "application/json"
    };
    if (trimmedKey.toLowerCase().startsWith("bearer ")) {
      headers.Authorization = trimmedKey;
    } else {
      headers["api-key"] = trimmedKey;
    }

    const res = await this.fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal
    });

    if (!res.ok) {
      throw mapHttpError("Microsoft-Decision-1", res.status, await res.text());
    }

    const json = (await res.json()) as {
      model?: string;
      results?: Record<
        string,
        {
          value?: string | number | boolean;
          choice?: string;
          score?: number;
          probability?: number;
          confidence?: number;
        }
      >;
      answers?: Record<
        string,
        {
          value?: string | number | boolean;
          choice?: string;
          score?: number;
          probability?: number;
          confidence?: number;
        }
      >;
    };

    const map = json.results ?? json.answers;
    if (!map || typeof map !== "object") {
      throw new DecisionProviderError(
        "INVALID_RESPONSE",
        "Microsoft-Decision-1 response missing results/answers"
      );
    }

    const isCmd = map.is_command;
    const intent = map.intent;
    const target = map.target;
    const action = map.action;
    const level = map.level;

    const isCmdProb =
      typeof isCmd?.probability === "number"
        ? isCmd.probability
        : typeof isCmd?.value === "boolean"
          ? isCmd.value
            ? 0.95
            : 0.05
          : 0;

    const intentParsed = DecisionIntentTypeSchema.safeParse(
      String(intent?.choice ?? intent?.value ?? "none")
    );
    const actionParsed = DecisionActionSchema.safeParse(
      String(action?.choice ?? action?.value ?? "none")
    );
    const targetVal = target?.choice ?? (typeof target?.value === "string" ? target.value : null);
    const levelVal =
      typeof level?.score === "number"
        ? level.score
        : typeof level?.value === "number"
          ? level.value
          : null;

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
