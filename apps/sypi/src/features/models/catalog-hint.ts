import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ModelEntry } from "../../runtime/models.ts";

/** Labels of the providers whose list holds only a default model they did not list themselves. */
export function defaultOnlyProviders(models: readonly ModelEntry[]): string[] {
  const counts = new Map<string, { label: string; all: number; unlisted: number }>();
  for (const entry of models) {
    const own = counts.get(entry.provider) ?? { label: entry.providerLabel, all: 0, unlisted: 0 };
    own.all++;
    if (entry.unlisted === true) own.unlisted++;
    counts.set(entry.provider, own);
  }
  return [...counts.values()]
    .filter((own) => own.all === 1 && own.unlisted === 1)
    .map((own) => own.label);
}

/** Whether the catalog hint shows: the catalogs are all off and it was not dismissed. */
export const catalogHintShown = (config: ModelsConfig): boolean =>
  !config.catalogHintDismissed && config.sources.every((source) => source === "provider");
