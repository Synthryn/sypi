import { boolSetting, textSetting, withEditor, type SettingDefinition } from "../registry.ts";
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

export const MODELS_CATALOG_SETTINGS: readonly SettingDefinition[] = [
  ...Object.values(CATALOG_TEXT),
  modelsSources,
  modelsCatalogHintDismissed,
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
};

export const modelsCatalogConfig = (
  get: <T>(definition: SettingDefinition<T>) => T,
): ModelsCatalogConfig => ({
  ...textValues(CATALOG_TEXT, get),
  sources: modelSources(get(modelsSources)),
  catalogHintDismissed: get(modelsCatalogHintDismissed),
});
