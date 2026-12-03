import { isRecord } from "../files.ts";
import { choiceSetting, objectSetting, sensitive, type SettingDefinition } from "../registry.ts";

/** One model a role may fall back to, by the runtime's references. */
export interface FallbackModel {
  readonly credential: string;
  readonly model: string;
}

const FALLBACKS = { tab: "Models", group: "Fallback" } as const;

/** Models are named by the runtime's credential and model references, so a chain reaches credentials. */
const fallbackChain = sensitive(
  objectSetting<readonly FallbackModel[]>({
    id: "models.fallbackChain",
    default: [],
    description:
      "Models a turn moves to, in order, when its own model fails before replying: rate limited, out of quota, a server error, unreachable or not available. The message is then sent again on the next model, and the notice says which answered. A turn that already got a reply is never sent again. Each step is { credential, model } runtime references; empty turns this off.",
    ui: { ...FALLBACKS, label: "Fallback chain" },
    parse(value) {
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
  fallbackRevert,
  fallbackOn,
] as readonly SettingDefinition[];

export interface ModelFallbackConfig {
  readonly fallbackChain: readonly FallbackModel[];
  readonly fallbackRevert: "next-turn" | "stay";
  readonly fallbackOn: "all" | "rate-limit" | "unavailable";
}

export const modelFallbackConfig = (
  get: <T>(definition: SettingDefinition<T>) => T,
): ModelFallbackConfig => ({
  fallbackChain: get(fallbackChain),
  fallbackRevert: get(fallbackRevert),
  fallbackOn: get(fallbackOn),
});
