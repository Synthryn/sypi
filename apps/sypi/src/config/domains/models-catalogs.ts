import {
  boolSetting,
  objectSetting,
  textSetting,
  withEditor,
  type SettingDefinition,
} from "../registry.ts";
import { isRecord } from "../files.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";
import {
  DEFAULT_MODEL_SOURCES,
  MODEL_SOURCES,
  type ModelSource,
} from "../../../../../packages/runtime/src/providers/_catalogs/types.ts";

const CATALOG_TEXT = textTable(
  "models",
  { group: "Models" },
  {
    deprecatedBadge: [
      "deprecated",
      "Deprecated tag",
      "Shown in the row of a model its source marks deprecated.",
    ],
    catalogHint: [
      "For more accurate model details and choices, turn on the public catalogs (models.dev, pi.dev, OpenRouter). Only public model lists are fetched; no keys or chat content are sent.",
      "Catalog hint",
      "Shown at the foot of the model picker while the public model catalogs are off.",
    ],
    catalogHintKeys: [
      "alt+l Turn on catalogs  alt+q Hide",
      "Catalog hint keys",
      "Key hints under the catalog hint: the first word of each is the key; Turn on enables every catalog, Hide dismisses the hint for good.",
    ],
    defaultOnlyHint: [
      "{providers} does not list its models, so only its default is shown.",
      "Default-only explanation",
      "Shown in the model picker, even after the catalog hint is hidden, when a provider has no live model list and shows one model; {providers} names them.",
    ],
    effortLabel: [
      "Reasoning effort",
      "Effort row title",
      "Title of the picker row that sets the effort a model starts with.",
    ],
    effortHint: [
      "Applies to models that reason",
      "Effort row hint",
      "Words under the effort row's title in the model picker.",
    ],
    effortRowLabel: [
      "Effort",
      "Effort row name",
      "Name of the effort row under the effort title in Zen's model picker; its value shows at the end, between arrows.",
    ],
    effortValue: [
      "\u2039 {value} \u203a",
      "Effort row value",
      "The value at the end of the effort row in Zen's model picker; {value} is the effort.",
    ],
    toolsBadge: ["tools", "Tools badge", "Marks a model that can call tools."],
    intelligenceBadge: [
      "",
      "Intelligence badge",
      'Said of a model that reasons, e.g. "intelligence {level}"; {level} is the highest reasoning level it takes, or the thinking text when it only switches thinking. Empty leaves it out.',
    ],
    intelligenceThinking: [
      "thinking",
      "Thinking intelligence level",
      "The {level} of the intelligence badge for a model that only switches thinking on and off.",
    ],
    capabilitySeparator: [
      ", ",
      "Capability separator",
      "Text between the vision, reasoning, intelligence and tools badges, which are said together.",
    ],
    costBands: [
      "$,$$,$$$",
      "Price bands",
      "Symbols for the cheap, middling and dear price bands; {band} in the Cost badge is one of them.",
    ],
    costLimits: [
      "1,10",
      "Price band limits",
      "Input prices in US dollars per million tokens where the next band starts: below the first is the first band, from the last on is the last.",
    ],
    catalogsOn: [
      "Public model catalogs are on.",
      "Catalogs on notice",
      "Said after the picker's Turn on catalogs key.",
    ],
  },
);

export const modelsSources = withEditor(
  textSetting({
    id: "models.sources",
    default: DEFAULT_MODEL_SOURCES.join(","),
    empty: true,
    pattern: new RegExp(
      `^(?:(?:${MODEL_SOURCES.map((id) => id.replace(".", "\\.")).join("|")})(?:, *|$))*$`,
      "u",
    ),
    expect: `sources (${MODEL_SOURCES.join(", ")}) separated by commas`,
    description:
      "Where model details come from, in order of trust: the provider's own list is always first. For more accurate model details and choices, turn on the public catalogs (models.dev, pi.dev, OpenRouter); we recommend all three. They are off by default. Only public model lists are fetched; no keys or chat content are sent. Offline mode requests nothing.",
    ui: { tab: "Models", group: "Providers", label: "Model sources" },
  }),
  { kind: "ordered", options: MODEL_SOURCES },
);
export const modelsCatalogHintDismissed = boolSetting({
  id: "models.catalogHintDismissed",
  default: false,
  description:
    "The model picker's hint about the public catalogs is hidden. The note about a provider that lists only its default model stays.",
  ui: { tab: "Models", group: "Providers", label: "Catalog hint dismissed" },
});

/** The short provider names the picker shows in place of the catalogue's long ones. */
export const modelsProviderNames = objectSetting<Readonly<Record<string, string>>>({
  id: "models.providerNames",
  default: {
    responses: "OpenAI",
    "generate-content": "Google",
    messages: "Anthropic",
    ollama: "Ollama",
  },
  description:
    "Provider id to the short name the model picker shows for it (responses: OpenAI). A provider not listed shows its full name.",
  ui: { tab: "Models", group: "Providers", label: "Provider names" },
  parse(value) {
    if (!isRecord(value)) return { error: "must be a table of provider id to name" };
    const names: Record<string, string> = {};
    for (const [id, name] of Object.entries(value)) {
      if (typeof name !== "string" || name.trim() === "") return { error: `${id} must be a name` };
      names[id] = name;
    }
    return { value: names };
  },
});

export const MODELS_CATALOG_SETTINGS: readonly SettingDefinition[] = [
  ...Object.values(CATALOG_TEXT),
  modelsSources,
  modelsCatalogHintDismissed,
  modelsProviderNames,
] as readonly SettingDefinition[];

/** The written sources with `provider` forced first and repeats dropped. */
export const modelSources = (value: string): ModelSource[] => [
  "provider",
  ...new Set(
    value
      .split(",")
      .map((part) => part.trim())
      .filter((id): id is ModelSource => id !== "" && id !== "provider"),
  ),
];

export type ModelsCatalogConfig = TextValues<typeof CATALOG_TEXT> & {
  /** Model sources in cascade order; `provider` is always first. */
  readonly sources: readonly ModelSource[];
  readonly catalogHintDismissed: boolean;
  readonly providerNames: Readonly<Record<string, string>>;
};

export const modelsCatalogConfig = (
  get: <T>(definition: SettingDefinition<T>) => T,
): ModelsCatalogConfig => ({
  ...textValues(CATALOG_TEXT, get),
  sources: modelSources(get(modelsSources)),
  catalogHintDismissed: get(modelsCatalogHintDismissed),
  providerNames: get(modelsProviderNames),
});
