import type { ModelsConfig } from "../../config/domains/models.ts";
import type { PaletteItem, PaletteSource } from "../palette/results.ts";

/** Zen sets a model's deprecated and favourite tags at the end of its row, as the mock does, not among its facts. */
export function zenTags(
  zen: boolean,
  config: ModelsConfig,
  sources: PaletteSource[],
): PaletteSource[] {
  if (!zen) return sources;
  const tags = [config.deprecatedBadge, config.favouriteBadge].filter((tag) => tag !== "");
  const move = (item: PaletteItem): PaletteItem => {
    if (item.description === undefined) return item;
    const parts = item.description.split(config.badgeSeparator);
    const own = parts.filter((part) => tags.includes(part));
    if (own.length === 0) return item;
    const rest = parts.filter((part) => !tags.includes(part));
    return {
      ...item,
      description: rest.length > 0 ? rest.join(config.badgeSeparator) : config.noCapabilities,
      shortcut: own.join(" "),
    };
  };
  return sources.map((source) => {
    const { items } = source;
    return {
      ...source,
      items:
        typeof items === "function" ? (query: string) => items(query).map(move) : items.map(move),
    };
  });
}
