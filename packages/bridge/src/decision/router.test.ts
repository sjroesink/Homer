import { describe, expect, it } from "vitest";
import { ExposedTarget, HomerConfigSchema } from "@homer/shared";
import { DecisionProviderError, DecisionRouter } from "./router.js";
import { DecisionProvider, buildDecisionQuestions } from "./types.js";

const SAMPLE_TARGETS: ExposedTarget[] = [
  {
    id: "light.woonkamer_staande_lamp",
    kind: "entity",
    domain: "light",
    name: "Staande lamp",
    areaName: "Woonkamer",
    aliases: ["schemerlamp"],
    description: "Staande lamp in Woonkamer [light]"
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

describe("DecisionRouter", () => {
  it("builds a single-round-trip question bundle capped at <=255 target options", () => {
    const q = buildDecisionQuestions({
      transcript: "Dim de staande lamp",
      language: "nl",
      targets: SAMPLE_TARGETS,
      timeoutMs: 2000
    });
    expect(q.targetCriteria.none).toBeTruthy();
    expect(q.targetCriteria["light.woonkamer_staande_lamp"]).toContain("Staande lamp");
    expect(Object.keys(q.actionCriteria)).toContain("set_level");
    expect(q.levelScale.length).toBe(10);
  });

  it("returns ok for high-confidence control and status queries", async () => {
    const mockProvider: DecisionProvider = {
      id: "jev",
      async evaluate() {
        return {
          model: "jev-latest",
          isCommandProbability: 0.97,
          intentType: "control",
          targetId: "light.woonkamer_staande_lamp",
          action: "set_level",
          level: 3,
          confidence: 0.94
        };
      }
    };

    const router = new DecisionRouter([mockProvider]);
    const cfg = HomerConfigSchema.parse({}).decision;

    const res = await router.evaluate(
      {
        transcript: "Dim de staande lamp een beetje",
        language: "nl",
        targets: SAMPLE_TARGETS,
        timeoutMs: 2000
      },
      cfg
    );

    expect(res.status).toBe("ok");
    expect(res.targetId).toBe("light.woonkamer_staande_lamp");
    expect(res.action).toBe("set_level");
    expect(res.level).toBe(3);
  });

  it("rejects background chatter below minCommandProbability", async () => {
    const mockProvider: DecisionProvider = {
      id: "jev",
      async evaluate() {
        return {
          isCommandProbability: 0.22,
          intentType: "control",
          targetId: "light.woonkamer_staande_lamp",
          action: "turn_off",
          level: null,
          confidence: 0.88
        };
      }
    };

    const router = new DecisionRouter([mockProvider]);
    const cfg = HomerConfigSchema.parse({}).decision;

    const res = await router.evaluate(
      {
        transcript: "En toen zei hij over die lamp",
        language: "nl",
        targets: SAMPLE_TARGETS,
        timeoutMs: 2000
      },
      cfg
    );

    expect(res.status).toBe("rejected_non_command");
    expect(res.intentType).toBe("none");
    expect(res.action).toBe("none");
  });

  it("marks ambiguous targets below minTargetConfidence as low_confidence", async () => {
    const mockProvider: DecisionProvider = {
      id: "jev",
      async evaluate() {
        return {
          isCommandProbability: 0.95,
          intentType: "control",
          targetId: "light.woonkamer_staande_lamp",
          action: "turn_off",
          level: null,
          confidence: 0.45
        };
      }
    };

    const router = new DecisionRouter([mockProvider]);
    const cfg = HomerConfigSchema.parse({}).decision;

    const res = await router.evaluate(
      {
        transcript: "Zet dat ding uit",
        language: "nl",
        targets: SAMPLE_TARGETS,
        timeoutMs: 2000
      },
      cfg
    );

    expect(res.status).toBe("low_confidence");
  });

  it("enforces timeout and surfaces structured provider errors", async () => {
    const slowProvider: DecisionProvider = {
      id: "jev",
      async evaluate(_req, _q, _cfg, signal) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
    };

    const authFailProvider: DecisionProvider = {
      id: "openai-decisions",
      async evaluate() {
        throw new DecisionProviderError("AUTH_ERROR", "Invalid API key");
      }
    };

    const router = new DecisionRouter([slowProvider, authFailProvider]);
    const cfg = HomerConfigSchema.parse({}).decision;

    const timeoutRes = await router.evaluate(
      {
        transcript: "Lamp aan",
        language: "nl",
        targets: SAMPLE_TARGETS,
        timeoutMs: 100
      },
      cfg
    );
    expect(timeoutRes.status).toBe("error");
    expect(timeoutRes.errorCode).toBe("TIMEOUT");

    const authRes = await router.evaluate(
      {
        transcript: "Lamp aan",
        language: "nl",
        targets: SAMPLE_TARGETS,
        timeoutMs: 1000
      },
      cfg,
      "openai-decisions"
    );
    expect(authRes.status).toBe("error");
    expect(authRes.errorCode).toBe("AUTH_ERROR");
  });
});
