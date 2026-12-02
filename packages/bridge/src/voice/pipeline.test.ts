import { describe, expect, it } from "vitest";
import { ExposedTarget, HomerConfigSchema, PipelineTrace } from "@homer/shared";
import { DecisionRouter } from "../decision/router.js";
import { DecisionProvider } from "../decision/types.js";
import { HaEntityState } from "../ha/catalog.js";
import { VoicePipeline } from "./pipeline.js";
import { TtsProvider } from "./types.js";

const TARGETS: ExposedTarget[] = [
  {
    id: "light.woonkamer",
    kind: "entity",
    domain: "light",
    name: "Woonkamer",
    aliases: [],
    description: "Woonkamer [light]"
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

describe("VoicePipeline", () => {
  it("executes HA service and fires immediate UI feedback BEFORE slow TTS completes", async () => {
    const events: string[] = [];
    const traces: PipelineTrace[] = [];

    const mockDecision: DecisionProvider = {
      id: "jev",
      async evaluate() {
        return {
          isCommandProbability: 0.99,
          intentType: "control",
          targetId: "light.woonkamer",
          action: "turn_off",
          level: null,
          confidence: 0.96
        };
      }
    };

    const slowTts: TtsProvider = {
      id: "wyoming-piper",
      async synthesize() {
        await new Promise((r) => setTimeout(r, 40));
        events.push("tts_done");
        return { pcm16k: Buffer.alloc(640), latencyMs: 40, cached: false };
      }
    };

    const cfg = HomerConfigSchema.parse({});
    const pipeline = new VoicePipeline({
      getConfig: () => cfg,
      ha: {
        getExposedTargets: () => TARGETS,
        getEntityState: () => undefined,
        async executeDecision() {
          events.push("ha_executed");
          return {
            executed: true,
            domain: "light",
            service: "turn_off",
            serviceData: {},
            target: { entity_id: "light.woonkamer" },
            latencyMs: 5
          };
        }
      },
      decisionRouter: new DecisionRouter([mockDecision]),
      sttProviders: [],
      ttsProviders: [slowTts],
      onTrace: (t) => traces.push(t)
    });

    const trace = await pipeline.processTextCommand({
      transcript: "Zet woonkamer uit",
      source: "satellite",
      satelliteId: "box3-1",
      onImmediateFeedback: (fb) => {
        events.push(`ui:${fb.state}:${fb.subtitle}`);
      },
      onTtsAudio: () => {
        events.push("tts_sent");
      }
    });

    expect(events).toEqual(["ha_executed", "ui:success:Uit", "tts_done", "tts_sent"]);
    expect(trace.executed).toBe(true);
    expect(trace.responseText).toBe("Woonkamer staat uit");
    expect(traces).toHaveLength(1);
    expect(pipeline.getRecentTraces()).toHaveLength(1);
  });

  it("answers status queries deterministically from cached HA state without calling HA service", async () => {
    let haServiceCalled = false;
    const mockDecision: DecisionProvider = {
      id: "jev",
      async evaluate() {
        return {
          isCommandProbability: 0.97,
          intentType: "status_query",
          targetId: "binary_sensor.achterdeur",
          action: "query_state",
          level: null,
          confidence: 0.95
        };
      }
    };

    const cachedStates = new Map<string, HaEntityState>([
      [
        "binary_sensor.achterdeur",
        {
          entity_id: "binary_sensor.achterdeur",
          state: "off",
          attributes: { device_class: "door", friendly_name: "Achterdeur" }
        }
      ]
    ]);

    const cfg = HomerConfigSchema.parse({});
    const pipeline = new VoicePipeline({
      getConfig: () => cfg,
      ha: {
        getExposedTargets: () => TARGETS,
        getEntityState: (id) => cachedStates.get(id),
        async executeDecision() {
          haServiceCalled = true;
          throw new Error("Should not call service for status_query");
        }
      },
      decisionRouter: new DecisionRouter([mockDecision]),
      sttProviders: [],
      ttsProviders: []
    });

    const trace = await pipeline.processTextCommand({
      transcript: "Staat de achterdeur open?",
      source: "test-console",
      dryRun: false
    });

    expect(haServiceCalled).toBe(false);
    expect(trace.intentType).toBe("status_query");
    expect(trace.responseText).toBe("Achterdeur is dicht");
  });

  it("keeps HA action executed and UI confirmed when TTS provider fails", async () => {
    const warnings: string[] = [];
    let uiConfirmed = false;

    const mockDecision: DecisionProvider = {
      id: "jev",
      async evaluate() {
        return {
          isCommandProbability: 0.98,
          intentType: "control",
          targetId: "light.woonkamer",
          action: "turn_on",
          level: null,
          confidence: 0.95
        };
      }
    };

    const brokenTts: TtsProvider = {
      id: "wyoming-piper",
      async synthesize() {
        throw new Error("Piper unreachable");
      }
    };

    const cfg = HomerConfigSchema.parse({});
    const pipeline = new VoicePipeline({
      getConfig: () => cfg,
      ha: {
        getExposedTargets: () => TARGETS,
        getEntityState: () => undefined,
        async executeDecision() {
          return {
            executed: true,
            domain: "light",
            service: "turn_on",
            serviceData: {},
            target: { entity_id: "light.woonkamer" },
            latencyMs: 8
          };
        }
      },
      decisionRouter: new DecisionRouter([mockDecision]),
      sttProviders: [],
      ttsProviders: [brokenTts],
      onWarn: (m) => warnings.push(m)
    });

    const trace = await pipeline.processTextCommand({
      transcript: "Woonkamer aan",
      source: "satellite",
      onImmediateFeedback: (fb) => {
        if (fb.state === "success") uiConfirmed = true;
      },
      onTtsAudio: () => {}
    });

    expect(trace.executed).toBe(true);
    expect(uiConfirmed).toBe(true);
    expect(warnings.some((w) => w.includes("Piper unreachable"))).toBe(true);
  });

  it("answers aggregate group status queries cleanly in Dutch when lights are on or all off", async () => {
    const groupTargets: ExposedTarget[] = [
      ...TARGETS,
      {
        id: "all:light",
        kind: "group",
        domain: "group",
        name: "Alle verlichting",
        aliases: ["all lights"],
        description: "Alle verlichting / All lights [group] (3 devices)"
      }
    ];

    const mockDecision: DecisionProvider = {
      id: "jev",
      async evaluate() {
        return {
          isCommandProbability: 0.96,
          intentType: "status_query",
          targetId: "all:light",
          action: "query_state",
          level: null,
          confidence: 0.94
        };
      }
    };

    let memberStates = [
      { id: "light.hal", name: "Hal", domain: "light", state: "on" },
      { id: "light.kantoor", name: "Kantoor", domain: "light", state: "on" },
      { id: "light.woonkamer", name: "Woonkamer", domain: "light", state: "off" }
    ];

    const cfg = HomerConfigSchema.parse({ language: "nl" });
    const pipeline = new VoicePipeline({
      getConfig: () => cfg,
      ha: {
        getExposedTargets: () => groupTargets,
        getEntityState: () => undefined,
        getGroupMemberStates: () => memberStates,
        async executeDecision() {
          throw new Error("Should not call HA service for group status_query");
        }
      },
      decisionRouter: new DecisionRouter([mockDecision]),
      sttProviders: [],
      ttsProviders: []
    });

    const feedbackList: string[] = [];
    const traceOn = await pipeline.processTextCommand({
      transcript: "Staan er nog lampen aan?",
      source: "test-console",
      onImmediateFeedback: (fb) => feedbackList.push(`${fb.title}|${fb.subtitle}`)
    });

    expect(traceOn.responseText).toBe("Er staan 2 lampen aan: Hal en Kantoor");
    expect(feedbackList[0]).toBe("Alle verlichting|2/3 aan");

    memberStates = memberStates.map((m) => ({ ...m, state: "off" }));
    const traceOff = await pipeline.processTextCommand({
      transcript: "Staan er nog lampen aan?",
      source: "test-console",
      onImmediateFeedback: (fb) => feedbackList.push(`${fb.title}|${fb.subtitle}`)
    });

    expect(traceOff.responseText).toBe("Alle verlichting staat uit");
    expect(feedbackList[1]).toBe("Alle verlichting|Uit");
  });
});
