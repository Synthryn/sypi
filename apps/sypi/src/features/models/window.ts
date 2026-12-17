import type { PaletteItem, PaletteSource } from "../palette/results.ts";
import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ModelEntry } from "../../runtime/models.ts";
import { fill } from "../../text/template.ts";
import { searchItems } from "./search.ts";
import { usdText } from "./model.ts";

/** A whole token count with thousands separators, never rounded: 1,000,000. */
const exact = (tokens: number): string => String(tokens).replace(/\B(?=(\d{3})+(?!\d))/gu, ",");

/** The window an option stands for in `models.contextWindows`: the standard one is not stored. */
export const windowToSave = (entry: ModelEntry, tokens: number): number | undefined =>
  entry.contextWindowOptions?.find((option) => option.tokens === tokens)?.standard === true
    ? undefined
    : tokens;

/**
 * The windows `entry` offers, one row each, for the model in use; absent when it offers none.
 * `saved` is what `models.contextWindows` holds for it: no entry means the standard window.
 */
export function windowSource(
  entry: ModelEntry,
  saved: number | undefined,
  config: ModelsConfig,
): PaletteSource | undefined {
  const options = entry.contextWindowOptions;
  if (options === undefined || options.length === 0) return undefined;
  const standard = options.find((option) => option.standard)?.tokens;
  const inUse = options.some((option) => option.tokens === saved) ? saved : standard;
  const keywords = `context window tokens ${entry.model}`;
  const warning = (id: string, text: string): PaletteItem => ({
    id,
    icon: "warning",
    label: text,
    isDisabled: true,
    keywords,
  });
  const items: PaletteItem[] = [
    ...options.flatMap((option): PaletteItem[] => [
      {
        id: String(option.tokens),
        icon: "bolt",
        label: fill(config.windowOptionLabel, {
          tokens: exact(option.tokens),
          chosen: option.tokens === inUse ? config.windowChosen : "",
        }).trim(),
        description: [
          option.standard ? config.windowStandard : "",
          option.inputPricePerMTok === null || option.outputPricePerMTok === null
            ? config.windowPriceNone
            : fill(config.windowPrice, {
                input: usdText(option.inputPricePerMTok),
                output: usdText(option.outputPricePerMTok),
              }),
          option.note,
        ]
          .filter((part) => part !== "")
          .join(config.badgeSeparator),
        keywords,
      },
      ...(option.warning === undefined
        ? []
        : [warning(`warning:${option.tokens}`, option.warning)]),
    ]),
    ...(entry.contextWindowWarning === undefined
      ? []
      : [warning("warning", entry.contextWindowWarning)]),
  ];

  return {
    id: "modelwindow",
    rowPrefix: "model-window",
    title: fill(config.windowTitle, { model: entry.name }),
    items: (query: string) => searchItems(items, query),
  };
}
