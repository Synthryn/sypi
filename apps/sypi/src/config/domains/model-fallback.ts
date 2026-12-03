import {
  MODEL_ROLES,
  type ModelRole,
} from "../../../../../packages/protocol/src/model-controls.ts";
import { isRecord } from "../files.ts";
import { choiceSetting, objectSetting, sensitive, type SettingDefinition } from "../registry.ts";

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
  objectSetting<Readonly<Partial<Record<ModelRole, readonly FallbackModel[]>>>>({
    id: "models.fallbackChains",
    default: {},
    description:
      "A chain per model role (fast, slow, plan, vision, task, memory, commit), used instead of the fallback chain when a side question, handoff summary or background call on that role's model fails; a role without an entry uses the fallback chain (memory and commit use their own model, else the fast one, but never the fast role's chain). Key: role; value: a list of { credential, model } runtime references.",
    ui: { ...FALLBACKS, label: "Role fallback chains" },
    parse(value) {
      if (!isRecord(value)) return { error: "must be a table of role to a list of models" };
      const chains: Partial<Record<ModelRole, readonly FallbackModel[]>> = {};
      for (const [role, chain] of Object.entries(value)) {
        if (!(MODEL_ROLES as readonly string[]).includes(role))
          return { error: `unknown role ${role}; use ${MODEL_ROLES.join(", ")}` };
        const parsed = chainOf(chain);
        if ("error" in parsed) return { error: `${role}: ${parsed.error}` };
        chains[role as ModelRole] = parsed.value;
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

export const MODEL_FALLBACK_SETTINGS: readonly SettingDefinition[] = [
  fallbackChain,
  fallbackChains,
  fallbackRevert,
  fallbackOn,
] as readonly SettingDefinition[];

export interface ModelFallbackConfig {
  readonly fallbackChain: readonly FallbackModel[];
  readonly fallbackChains: Readonly<Partial<Record<ModelRole, readonly FallbackModel[]>>>;
  readonly fallbackRevert: "next-turn" | "stay";
  readonly fallbackOn: "all" | "rate-limit" | "unavailable";
}

export const modelFallbackConfig = (
  get: <T>(definition: SettingDefinition<T>) => T,
): ModelFallbackConfig => ({
  fallbackChain: get(fallbackChain),
  fallbackChains: get(fallbackChains),
  fallbackRevert: get(fallbackRevert),
  fallbackOn: get(fallbackOn),
});
