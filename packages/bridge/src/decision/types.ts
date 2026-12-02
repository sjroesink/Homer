import {
  DecisionAction,
  DecisionIntentType,
  DecisionProviderId,
  DecisionRequest,
  HomerConfig
} from "@homer/shared";

export interface DecisionQuestionSet {
  stateText: string;
  isCommandInstructions: string;
  intentInstructions: string;
  intentCriteria: Record<DecisionIntentType, string>;
  targetInstructions: string;
  targetCriteria: Record<string, string>;
  actionInstructions: string;
  actionCriteria: Record<DecisionAction, string>;
  levelInstructions: string;
  levelScale: string[];
}

export interface RawProviderDecision {
  model?: string;
  isCommandProbability: number;
  intentType: DecisionIntentType;
  targetId: string | null;
  action: DecisionAction;
  level: number | null;
  confidence: number;
}

export interface DecisionProvider {
  readonly id: DecisionProviderId;
  evaluate(
    req: DecisionRequest,
    questions: DecisionQuestionSet,
    config: HomerConfig["decision"],
    signal: AbortSignal
  ): Promise<RawProviderDecision>;
}

export const ACTION_CRITERIA: Record<DecisionAction, string> = {
  turn_on: "Turn a light, switch, fan, media player, area, floor, or group on",
  turn_off: "Turn a light, switch, fan, media player, area, floor, or group off",
  toggle: "Toggle the current on/off state",
  set_level: "Dim, brighten, or set brightness/position/volume/fan percentage",
  set_temperature: "Set thermostat or climate target temperature",
  open: "Open a cover, blind, curtain, or unlock a lock",
  close: "Close a cover, blind, curtain, or lock a lock",
  activate: "Activate a scene, run a script, or trigger a specific IR command",
  volume_up: "Increase volume on a TV, soundbar, receiver, or media player",
  volume_down: "Decrease volume on a TV, soundbar, receiver, or media player",
  mute: "Mute or unmute audio on a TV, soundbar, receiver, or media player",
  query_state: "Check or report the current state, temperature, or open/closed status",
  none: "No Home Assistant action requested"
};

export const LEVEL_SCALE: string[] = [
  "1 - Very low / 10%",
  "2 - Low / 20%",
  "3 - Dim / 30%",
  "4 - Medium-low / 40%",
  "5 - Half / 50%",
  "6 - Medium-high / 60%",
  "7 - Bright / 70%",
  "8 - High / 80%",
  "9 - Very high / 90%",
  "10 - Full / Maximum / 100%"
];

export function buildDecisionQuestions(req: DecisionRequest): DecisionQuestionSet {
  const targetCriteria: Record<string, string> = {
    none: "No matching device, sensor, area, floor, or group"
  };

  // Cap at 254 entities + "none" = 255 max options for System One choice limits
  for (const target of req.targets.slice(0, 254)) {
    targetCriteria[target.id] = target.description;
  }

  return {
    stateText: `Spoken smart-home command (${req.language}): "${req.transcript}"`,
    isCommandInstructions:
      "Is this utterance an intentional smart-home device control command or home status question (and not background chatter or noise)?",
    intentInstructions:
      "Classify whether the user wants to control a Home Assistant device, area, floor, or group, query the current status of an entity or group, or neither.",
    intentCriteria: {
      control: "User wants to change the state of a device, scene, script, area, floor, or group",
      status_query: "User is asking about the current state, temperature, or open/closed status of a device or group",
      none: "Not a smart-home command or status question"
    },
    targetInstructions:
      "Select the single Home Assistant entity, area, floor, or group (e.g. 'all:light' for all lights, 'floor_light:*' for lights on a floor, 'area_light:*' for lights in a room, 'label:*' for a label) the user is referring to, or 'none' if unclear.",
    targetCriteria,
    actionInstructions: "Select the exact smart-home action requested by the user.",
    actionCriteria: ACTION_CRITERIA,
    levelInstructions:
      "If the user specifies a brightness, dimming level, volume, position, or relative level (e.g. 'een beetje' = 3, 'half' = 5, 'voluit' = 10), rate it on the 0-10 scale.",
    levelScale: LEVEL_SCALE
  };
}
