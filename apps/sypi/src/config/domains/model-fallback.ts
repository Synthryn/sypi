import { MODEL_ROLES } from "../../../../../packages/protocol/src/model-controls.ts";
import { isRecord } from "../files.ts";
import {
  choiceSetting,
  intSetting,
  objectSetting,
  sensitive,
  type SettingDefinition,
} from "../registry.ts";

/** One model a role may fall back to, by the runtime's references. */
export interface FallbackModel {
  readonly credential: string;
  readonly model: string;
}

const chainOf = (value: unknown): { value: readonly FallbackModel[] } | { error: string } => {
  if (!Array.isArray(value) || value.length > 8)
    return { error: "must be a list of at most 8 models" };
  const models: FallbackModel[] = [];
  for (const step of value) {
    const credential = isRecord(step) ? step["credential"] : undefined;
    const model = isRecord(step) ? step["model"] : undefined;
    if (
      typeof credential !== "string" ||
      credential === "" ||
      typeof model !== "string" ||
      model === ""
    )
      return { error: "each model needs a credential and a model" };
    models.push({ credential, model });
  }
  return { value: models };
};

const FALLBACKS = { tab: "Models", group: "Fallback" } as const;

/** Models are named by the runtime's credential and model references, so a chain reaches credentials. */
const fallbackChain = sensitive(
  objectSetting<readonly FallbackModel[]>({
    id: "models.fallbackChain",
    default: [],
    description:
      'Models a turn moves to, in order, when its own model fails before replying: rate limited, out of quota, a server error, unreachable or not available. The message is then sent again on the next model, and the notice says which answered. A turn that already got a reply is never sent again. Each step is { credential, model } runtime references; empty turns this off. After a fallback answered, "Return to chosen model" decides whether the next message tries the chosen model again (next-turn) or stays on the fallback (stay).',
    ui: { ...FALLBACKS, label: "Fallback chain" },
    parse: (value) => chainOf(value),
  }),
);
const fallbackChains = sensitive(
  objectSetting<Readonly<Record<string, readonly FallbackModel[]>>>({
    id: "models.fallbackChains",
    default: {},
    description:
      'Chains used instead of the fallback chain. A role key (fast, slow, plan, vision, task, memory, commit) covers a side question, handoff summary or background call on that role\'s model; a role without an entry uses the fallback chain (memory and commit use their own model, else the fast one, but never the fast role\'s chain). A key like "codex/gpt-5" or "codex/*" (provider family and model, or every model of the family) covers a main-session turn whose chosen model is that one: the exact model wins over the wildcard, and a model with neither uses the fallback chain. Value: a list of { credential, model } runtime references.',
    ui: { ...FALLBACKS, label: "Role and model fallbacks" },
    parse(value) {
      if (!isRecord(value))
        return { error: "must be a table of role or model to a list of models" };
      const chains: Record<string, readonly FallbackModel[]> = {};
      for (const [key, chain] of Object.entries(value)) {
        if (!(MODEL_ROLES as readonly string[]).includes(key) && !/^[^/\s]+\/[^\s]+$/u.test(key))
          return {
            error: `unknown key ${key}; use a role (${MODEL_ROLES.join(", ")}), family/model or family/*`,
          };
        const parsed = chainOf(chain);
        if ("error" in parsed) return { error: `${key}: ${parsed.error}` };
        chains[key] = parsed.value;
      }
      return { value: chains };
    },
  }),
);
/** Which model answers, and so which account is billed, after a failure: a project file must not decide it. */
const fallbackRevert = sensitive(
  choiceSetting({
    id: "models.fallbackRevert",
    default: "next-turn",
    options: ["next-turn", "stay"],
    description:
      "After a fallback model answered: next-turn tries your chosen model again with the next message; stay keeps the fallback until you switch models or the chain changes.",
    ui: { ...FALLBACKS, label: "Return to chosen model" },
  }),
);
const fallbackOn = sensitive(
  choiceSetting({
    id: "models.fallbackOn",
    default: "all",
    options: ["all", "rate-limit", "unavailable"],
    description:
      "Which failures move to the next model: rate-limit is a rate limit or exhausted quota; unavailable is a server error, an unreachable provider or a model that is not available; all is both.",
    ui: { ...FALLBACKS, label: "Fall back on" },
  }),
);

/** One account's place in account routing, by the runtime's credential reference. */
export interface AccountPolicy {
  readonly credential: string;
  readonly priority: number;
  /** Percent of the usage window kept back on this account; the global reserve when absent. */
  readonly reserve?: number;
  readonly disabled: boolean;
}

const contextPromotion = sensitive(
  choiceSetting({
    id: "models.contextPromotion",
    default: "off",
    options: ["off", "on"],
    description:
      "on: when the provider refuses a request because the context is too large, the turn is sent again on the larger-context model named in Context promotion targets instead of compacting the conversation, and the notice names both models. Only a turn that got no reply yet is moved, and never twice. A target that is not signed in or admitted, or whose window is not larger, is skipped and the conversation is compacted as before. The request goes to the target's own account and is billed there. off: the conversation is compacted.",
    ui: { ...FALLBACKS, label: "Context promotion" },
  }),
);
const contextPromotionTargets = sensitive(
  objectSetting<Readonly<Record<string, FallbackModel>>>({
    id: "models.contextPromotionTargets",
    default: {},
    description:
      'The model each chosen model is promoted to on a context overflow, with Context promotion on. A key like "codex/gpt-5" or "codex/*" (provider family and model, or every model of the family): the exact model wins over the wildcard. Value: one { credential, model } runtime reference, the same form as the fallback chain; the request uses that credential.',
    ui: { ...FALLBACKS, label: "Context promotion targets" },
    parse(value) {
      if (!isRecord(value)) return { error: "must be a table of model to a target model" };
      const targets: Record<string, FallbackModel> = {};
      for (const [key, target] of Object.entries(value)) {
        if (!/^[^/\s]+\/[^\s]+$/u.test(key))
          return { error: `unknown key ${key}; use family/model or family/*` };
        const parsed = chainOf([target]);
        if ("error" in parsed) return { error: `${key}: ${parsed.error}` };
        targets[key] = parsed.value[0] as FallbackModel;
      }
      return { value: targets };
    },
  }),
);
const accountRouting = sensitive(
  choiceSetting({
    id: "models.accountRouting",
    default: "off",
    options: ["off", "on"],
    description:
      "on: when a model fails on one account, the same model on your other signed-in accounts is tried first (best priority first), skipping disabled accounts and accounts whose subscription usage is within the reserve of its limit, then the fallback chain follows the same skipping. off: only the fallback chain is used.",
    ui: { ...FALLBACKS, label: "Account routing" },
  }),
);
const accountSelection = sensitive(
  choiceSetting({
    id: "models.accountSelection",
    default: "pinned",
    options: ["pinned", "headroom"],
    description:
      "pinned: each profile's turns run on the account it is bound to. headroom: each turn runs on the best signed-in account serving the same model (cool short usage window first, then your account priority, measured usage before unmeasured, then the lowest weekly usage), skipping disabled accounts and accounts within the reserve. A conversation stays on its account while that account is healthy. Also applies the same skipping when a turn fails and other accounts are tried.",
    ui: { ...FALLBACKS, label: "Account selection" },
  }),
);
const accountReserve = sensitive(
  intSetting({
    id: "models.accountReservePct",
    default: 10,
    min: 0,
    max: 99,
    description:
      "With account routing on, an account whose subscription usage window is this percent or less from its limit (and not yet reset) is skipped as a fallback; 0 skips only an exhausted window.",
    ui: { ...FALLBACKS, label: "Account reserve (%)" },
  }),
);
const accountPolicies = sensitive(
  objectSetting<readonly AccountPolicy[]>({
    id: "models.accountPolicies",
    default: [],
    description:
      "Per-account routing rules, used with account routing on: a list of { credential, priority (lower first, default 0), reserve (percent, optional), disabled (default false) }. A disabled account is never used as a fallback.",
    ui: { ...FALLBACKS, label: "Account policies" },
    parse(value) {
      if (!Array.isArray(value) || value.length > 32)
        return { error: "must be a list of at most 32 accounts" };
      const accounts: AccountPolicy[] = [];
      for (const item of value) {
        if (!isRecord(item) || typeof item["credential"] !== "string" || item["credential"] === "")
          return { error: "each account needs a credential" };
        const { priority = 0, reserve, disabled = false } = item;
        if (typeof priority !== "number" || !Number.isInteger(priority))
          return { error: "priority must be a whole number" };
        if (
          reserve !== undefined &&
          !(typeof reserve === "number" && reserve >= 0 && reserve <= 99)
        )
          return { error: "reserve must be from 0 to 99" };
        if (typeof disabled !== "boolean") return { error: "disabled must be true or false" };
        accounts.push({
          credential: item["credential"],
          priority,
          disabled,
          ...(reserve === undefined ? {} : { reserve }),
        });
      }
      return { value: accounts };
    },
  }),
);

export const MODEL_FALLBACK_SETTINGS: readonly SettingDefinition[] = [
  accountRouting,
  accountSelection,
  accountReserve,
  accountPolicies,
  contextPromotion,
  contextPromotionTargets,
  fallbackChain,
  fallbackChains,
  fallbackRevert,
  fallbackOn,
] as readonly SettingDefinition[];

export interface ModelFallbackConfig {
  readonly fallbackChain: readonly FallbackModel[];
  readonly fallbackChains: Readonly<Record<string, readonly FallbackModel[]>>;
  readonly fallbackRevert: "next-turn" | "stay";
  readonly fallbackOn: "all" | "rate-limit" | "unavailable";
  readonly accountRouting: "off" | "on";
  readonly accountSelection: "pinned" | "headroom";
  readonly accountReservePct: number;
  readonly accountPolicies: readonly AccountPolicy[];
  readonly contextPromotion: "off" | "on";
  readonly contextPromotionTargets: Readonly<Record<string, FallbackModel>>;
}

export const modelFallbackConfig = (
  get: <T>(definition: SettingDefinition<T>) => T,
): ModelFallbackConfig => ({
  fallbackChain: get(fallbackChain),
  fallbackChains: get(fallbackChains),
  fallbackRevert: get(fallbackRevert),
  fallbackOn: get(fallbackOn),
  accountRouting: get(accountRouting),
  accountSelection: get(accountSelection),
  accountReservePct: get(accountReserve),
  accountPolicies: get(accountPolicies),
  contextPromotion: get(contextPromotion),
  contextPromotionTargets: get(contextPromotionTargets),
});
