import { DecisionProvider } from "../types.js";
import { FetchLike, JevDecisionProvider } from "./jev.js";
import { MicrosoftDecisionProvider } from "./microsoft-decision.js";
import { OpenAiCompatibleDecisionProvider } from "./openai-compatible.js";
import { OpenAiDecisionsProvider } from "./openai-decisions.js";

export function createDefaultDecisionProviders(fetchFn: FetchLike = fetch): DecisionProvider[] {
  return [
    new JevDecisionProvider(fetchFn),
    new OpenAiDecisionsProvider(fetchFn),
    new MicrosoftDecisionProvider(fetchFn),
    new OpenAiCompatibleDecisionProvider(fetchFn)
  ];
}

export {
  JevDecisionProvider,
  OpenAiDecisionsProvider,
  MicrosoftDecisionProvider,
  OpenAiCompatibleDecisionProvider
};
