// Provider families register here; each lives in its own `providers/<id>/` folder.
// Shared wire dialects are in `_dialects/`, provider-neutral plumbing in `_shared/`.
import { anthropicSubscription } from "./anthropic/subscription.ts";
import { openaiSubscription } from "./openai/subscription.ts";

/** Subscription (OAuth plan) descriptors keyed by the stored credential provider id. */
export const SUBSCRIPTIONS = {
  anthropic: anthropicSubscription,
  "openai-codex": openaiSubscription,
} as const;
