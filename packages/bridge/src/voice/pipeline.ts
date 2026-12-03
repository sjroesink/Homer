import crypto from "node:crypto";
import {
  DecisionProviderId,
  ExposedTarget,
  HomerConfig,
  PipelineTrace,
  SttProviderId,
  TtsProviderId
} from "@homer/shared";
import { DecisionRouter } from "../decision/router.js";
import { HaEntityState } from "../ha/catalog.js";
import { HaExecutionResult } from "../ha/client.js";
import {
  formatControlResponse,
  formatFailureResponse,
  formatGroupStatusResponse,
  formatStatusResponse,
  GroupMemberState
} from "./templates.js";
import { SttProvider, SttSession, TtsProvider } from "./types.js";

export interface HaAdapterForPipeline {
  getExposedTargets(): ExposedTarget[];
  getEntityState(entityId: string): HaEntityState | undefined;
  getGroupMemberStates?(targetId: string): GroupMemberState[];
  executeDecision(decision: Parameters<import("../ha/client.js").HomeAssistantClient["executeDecision"]>[0]): Promise<HaExecutionResult>;
}

export interface ImmediateFeedbackPayload {
  state: "success" | "error" | "idle";
  title: string;
  subtitle: string;
  latencyMs: number;
  chime: "none" | "success" | "error";
}

export interface ProcessTextCommandParams {
  transcript: string;
  source: "satellite" | "test-console" | "ha-assist";
  dryRun?: boolean;
  providerOverride?: DecisionProviderId;
  satelliteId?: string;
  satelliteName?: string;
  sttMs?: number;
  sttProvider?: SttProviderId;
  onImmediateFeedback?: (feedback: ImmediateFeedbackPayload) => void;
  onTtsAudio?: (pcm16k: Buffer, spokenText: string) => void;
}

export interface VoicePipelineOptions {
  getConfig: () => HomerConfig;
  ha: HaAdapterForPipeline;
  decisionRouter: DecisionRouter;
  sttProviders: SttProvider[];
  ttsProviders: TtsProvider[];
  getExtraTargets?: () => ExposedTarget[];
  executeExtraDecision?: (
    decision: Parameters<import("../ha/client.js").HomeAssistantClient["executeDecision"]>[0]
  ) => { executed: boolean; latencyMs: number };
  maxTraces?: number;
  onTrace?: (trace: PipelineTrace) => void;
  onWarn?: (message: string) => void;
}

export class VoicePipeline {
  private readonly opts: VoicePipelineOptions;
  private readonly sttMap = new Map<SttProviderId, SttProvider>();
  private readonly ttsMap = new Map<TtsProviderId, TtsProvider>();
  private readonly traces: PipelineTrace[] = [];
  private readonly maxTraces: number;

  constructor(opts: VoicePipelineOptions) {
    this.opts = opts;
    this.maxTraces = opts.maxTraces ?? 100;
    for (const p of opts.sttProviders) {
      this.sttMap.set(p.id, p);
    }
    for (const p of opts.ttsProviders) {
      this.ttsMap.set(p.id, p);
    }
  }

  public getRecentTraces(limit = 50): PipelineTrace[] {
    return this.traces.slice(0, limit);
  }

  public recordExternalTrace(trace: PipelineTrace): void {
    this.traces.unshift(trace);
    if (this.traces.length > this.maxTraces) {
      this.traces.length = this.maxTraces;
    }
    this.opts.onTrace?.(trace);
  }

  public async startSttSession(): Promise<{
    providerId: SttProviderId;
    session: SttSession;
  }> {
    const cfg = this.opts.getConfig();
    const providerId = cfg.stt.activeProvider;
    const provider = this.sttMap.get(providerId);
    if (!provider) {
      throw new Error(`STT provider '${providerId}' is not registered`);
    }
    const session = await provider.startSession(cfg.language, cfg.stt);
    return { providerId, session };
  }

  public async processTextCommand(
    params: ProcessTextCommandParams
  ): Promise<PipelineTrace> {
    const overallStart = performance.now();
    const cfg = this.opts.getConfig();
    const sttMs = params.sttMs ?? 0;
    const dryRun = params.dryRun ?? false;
    const haTargets = this.opts.ha.getExposedTargets();
    const extraTargets = this.opts.getExtraTargets?.() ?? [];
    const maxTargets = Math.min(254, cfg.entities.maxTargets);
    const targets = [...extraTargets, ...haTargets].slice(0, maxTargets);

    const decision = await this.opts.decisionRouter.evaluate(
      {
        transcript: params.transcript,
        language: cfg.language,
        targets,
        timeoutMs: cfg.decision.timeoutMs
      },
      cfg.decision,
      params.providerOverride
    );

    const targetObj = decision.targetId
      ? targets.find((t) => t.id === decision.targetId) ?? null
      : null;

    let haMs = 0;
    let executed = false;
    let errorMessage = decision.errorMessage;
    let feedback: ImmediateFeedbackPayload;
    let spoken = "";

    if (decision.status === "ok" && targetObj) {
      if (decision.intentType === "control") {
        if (!dryRun) {
          try {
            const isExtra =
              (decision.targetId?.startsWith("ir.") || decision.targetId?.startsWith("ir_cmd.")) &&
              Boolean(this.opts.executeExtraDecision);
            const execRes = isExtra
              ? this.opts.executeExtraDecision!(decision)
              : await this.opts.ha.executeDecision(decision);
            haMs = execRes.latencyMs;
            executed = execRes.executed;
          } catch (err) {
            errorMessage = err instanceof Error ? err.message : String(err);
          }
        }
        if (errorMessage) {
          const fail = formatFailureResponse("error", cfg.language, errorMessage);
          spoken = fail.spoken;
          feedback = {
            state: "error",
            title: fail.title,
            subtitle: fail.subtitle,
            latencyMs: sttMs + decision.rawLatencyMs + haMs,
            chime: "error"
          };
        } else {
          const msg = formatControlResponse(
            targetObj.name,
            decision.action,
            decision.level,
            cfg.language
          );
          spoken = msg.spoken;
          feedback = {
            state: "success",
            title: msg.title,
            subtitle: msg.subtitle,
            latencyMs: sttMs + decision.rawLatencyMs + haMs,
            chime: "success"
          };
        }
      } else if (decision.intentType === "status_query") {
        const msg =
          (targetObj.kind === "group" || targetObj.kind === "area") &&
          this.opts.ha.getGroupMemberStates
            ? formatGroupStatusResponse(
                targetObj,
                this.opts.ha.getGroupMemberStates(targetObj.id),
                cfg.language
              )
            : formatStatusResponse(
                targetObj,
                this.opts.ha.getEntityState(targetObj.id),
                cfg.language
              );
        spoken = msg.spoken;
        feedback = {
          state: "success",
          title: msg.title,
          subtitle: msg.subtitle,
          latencyMs: sttMs + decision.rawLatencyMs,
          chime: "success"
        };
      } else {
        const fail = formatFailureResponse("rejected_non_command", cfg.language);
        spoken = fail.spoken;
        feedback = {
          state: "idle",
          title: fail.title,
          subtitle: fail.subtitle,
          latencyMs: sttMs + decision.rawLatencyMs,
          chime: "none"
        };
      }
    } else {
      const fail = formatFailureResponse(decision.status, cfg.language, errorMessage);
      spoken = fail.spoken;
      feedback = {
        state: decision.status === "rejected_non_command" ? "idle" : "error",
        title: fail.title,
        subtitle: fail.subtitle,
        latencyMs: sttMs + decision.rawLatencyMs,
        chime: decision.status === "rejected_non_command" ? "none" : "error"
      };
    }

    const actionTotalMs = Math.round(sttMs + (performance.now() - overallStart));

    // Emit immediate visual/chime feedback BEFORE TTS synthesis runs
    params.onImmediateFeedback?.({
      ...feedback,
      latencyMs: actionTotalMs
    });

    // Run TTS synthesis (non-fatal if TTS fails)
    let ttsMs = 0;
    const ttsProviderId = cfg.tts.activeProvider;
    const ttsProvider = this.ttsMap.get(ttsProviderId);
    if (!dryRun && spoken && ttsProvider && ttsProviderId !== "none" && params.onTtsAudio) {
      const ttsStart = performance.now();
      try {
        const synth = await ttsProvider.synthesize(spoken, cfg.language, cfg.tts);
        ttsMs = synth.latencyMs || Math.round(performance.now() - ttsStart);
        if (synth.pcm16k.length > 0) {
          params.onTtsAudio(synth.pcm16k, spoken);
        }
      } catch (err) {
        ttsMs = Math.round(performance.now() - ttsStart);
        this.opts.onWarn?.(
          `TTS synthesis failed (${ttsProviderId}): ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    const totalMs = Math.round(sttMs + (performance.now() - overallStart));

    const trace: PipelineTrace = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      source: params.source,
      satelliteId: params.satelliteId,
      satelliteName: params.satelliteName,
      dryRun,
      transcript: params.transcript,
      sttProvider: params.sttProvider,
      decisionProvider: decision.providerId,
      ttsProvider: ttsProviderId,
      decisionStatus: errorMessage ? "error" : decision.status,
      intentType: decision.intentType,
      targetId: decision.targetId,
      targetName: targetObj?.name ?? null,
      action: decision.action,
      level: decision.level,
      confidence: decision.confidence,
      isCommandProbability: decision.isCommandProbability,
      executed,
      responseText: spoken || `${feedback.title}: ${feedback.subtitle}`,
      errorMessage,
      latency: {
        sttMs,
        decisionMs: decision.rawLatencyMs,
        haMs,
        ttsMs,
        actionTotalMs,
        totalMs
      }
    };

    this.traces.unshift(trace);
    if (this.traces.length > this.maxTraces) {
      this.traces.length = this.maxTraces;
    }
    this.opts.onTrace?.(trace);

    return trace;
  }
}
