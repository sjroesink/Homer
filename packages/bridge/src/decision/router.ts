import {
  DecisionProviderId,
  DecisionRequest,
  DecisionRequestSchema,
  DecisionResult,
  HomerConfig
} from "@homer/shared";
import { DecisionProvider, buildDecisionQuestions } from "./types.js";

export class DecisionProviderError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DecisionProviderError";
    this.code = code;
  }
}

export class DecisionRouter {
  private readonly providers = new Map<DecisionProviderId, DecisionProvider>();

  constructor(providers: DecisionProvider[] = []) {
    for (const p of providers) {
      this.register(p);
    }
  }

  public register(provider: DecisionProvider): void {
    this.providers.set(provider.id, provider);
  }

  public listProviders(): DecisionProviderId[] {
    return [...this.providers.keys()];
  }

  public async evaluate(
    rawReq: DecisionRequest,
    decisionConfig: HomerConfig["decision"],
    providerOverride?: DecisionProviderId
  ): Promise<DecisionResult> {
    const started = performance.now();
    const providerId = providerOverride ?? decisionConfig.activeProvider;
    const provider = this.providers.get(providerId);

    if (!provider) {
      return this.errorResult(
        providerId,
        "UNKNOWN_PROVIDER",
        `Decision provider '${providerId}' is not registered`,
        started
      );
    }

    const parsed = DecisionRequestSchema.safeParse({
      ...rawReq,
      timeoutMs: rawReq.timeoutMs ?? decisionConfig.timeoutMs
    });
    if (!parsed.success) {
      return this.errorResult(
        providerId,
        "INVALID_REQUEST",
        parsed.error.issues.map((i) => i.message).join("; "),
        started
      );
    }

    if (parsed.data.targets.length === 0) {
      return this.errorResult(
        providerId,
        "NO_TARGETS",
        "No Home Assistant targets are exposed for decision routing",
        started
      );
    }

    const questions = buildDecisionQuestions(parsed.data);
    const controller = new AbortController();
    const timeoutMs = parsed.data.timeoutMs;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const raw = await provider.evaluate(
        parsed.data,
        questions,
        decisionConfig,
        controller.signal
      );
      const rawLatencyMs = Math.round(performance.now() - started);

      const normalizedTargetId =
        raw.targetId && raw.targetId !== "none" ? raw.targetId : null;

      if (
        raw.isCommandProbability < decisionConfig.minCommandProbability ||
        raw.intentType === "none"
      ) {
        return {
          status: "rejected_non_command",
          providerId,
          model: raw.model,
          isCommandProbability: raw.isCommandProbability,
          intentType: "none",
          targetId: normalizedTargetId,
          action: "none",
          level: null,
          confidence: raw.confidence,
          rawLatencyMs
        };
      }

      if (
        !normalizedTargetId ||
        raw.confidence < decisionConfig.minTargetConfidence ||
        (raw.intentType === "control" && raw.action === "none")
      ) {
        return {
          status: "low_confidence",
          providerId,
          model: raw.model,
          isCommandProbability: raw.isCommandProbability,
          intentType: raw.intentType,
          targetId: normalizedTargetId,
          action: raw.action,
          level: raw.level,
          confidence: raw.confidence,
          rawLatencyMs
        };
      }

      return {
        status: "ok",
        providerId,
        model: raw.model,
        isCommandProbability: raw.isCommandProbability,
        intentType: raw.intentType,
        targetId: normalizedTargetId,
        action: raw.intentType === "status_query" ? "query_state" : raw.action,
        level:
          raw.action === "set_level" || raw.action === "set_temperature"
            ? raw.level
            : null,
        confidence: raw.confidence,
        rawLatencyMs
      };
    } catch (err) {
      if (controller.signal.aborted) {
        return this.errorResult(
          providerId,
          "TIMEOUT",
          `Decision provider '${providerId}' timed out after ${timeoutMs}ms`,
          started
        );
      }
      if (err instanceof DecisionProviderError) {
        return this.errorResult(providerId, err.code, err.message, started);
      }
      return this.errorResult(
        providerId,
        "PROVIDER_ERROR",
        err instanceof Error ? err.message : String(err),
        started
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private errorResult(
    providerId: DecisionProviderId,
    errorCode: string,
    errorMessage: string,
    started: number
  ): DecisionResult {
    return {
      status: "error",
      providerId,
      isCommandProbability: 0,
      intentType: "none",
      targetId: null,
      action: "none",
      level: null,
      confidence: 0,
      rawLatencyMs: Math.round(performance.now() - started),
      errorCode,
      errorMessage
    };
  }
}
