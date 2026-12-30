import { buildCatalog, type ResolvedAction } from "../../actions/catalog.ts";
import type { ActionOverrides } from "../../actions/overrides.ts";
import type { ActionSpec } from "../../actions/registry.ts";
import type { CheatsheetConfig } from "../../config/domains/cheatsheet.ts";
import { rank } from "../palette/scopes.ts";
import { tableArea, tablePosition } from "./order.ts";
import { formatChord } from "../../actions/chord-text.ts";

export const AREAS = ["global", "composer", "transcript", "approvals", "panes", "plugins"] as const;
export type AreaId = (typeof AREAS)[number];

export const CHEATSHEET_OPEN = "cheatsheet.open";

/** The area an action is listed under. */
export function areaOfAction(action: ResolvedAction): AreaId {
  const { id } = action;
  if (action.owner !== "core") return "plugins";
  const listed = tableArea(id);
  if (listed !== undefined) return listed;
  if (id.startsWith("approval.")) return "approvals";
  if (action.keyScope === "composer" || id.startsWith("composer.")) return "composer";
  if (/^(transcript|tool|todos)\./u.test(id)) return "transcript";
  if (/^(pane|panes|split|agents|jobs)\./u.test(id)) return "panes";
  return "global";
}

interface Entry {
  readonly id: string;
  readonly title: string;
  /** Chords as drawn (`Ctrl+N`), current rebinding applied. */
  readonly keys: readonly string[];
  /** Slash names with the prefix (`/new`). */
  readonly slash: readonly string[];
  /** The action's icon id, when it names one. */
  readonly icon: string | undefined;
}

export interface Section {
  readonly area: AreaId;
  readonly title: string;
  readonly entries: readonly Entry[];
}

/**
 * The shortcut sheet's content from the live actions: every action with a key, and the
 * commands the table names (all of them with `listUnbound`), under its area, filtered by `query`. Empty areas are left out.
 */
export function sections(
  actions: readonly ActionSpec[],
  overrides: ActionOverrides,
  config: { readonly sheet: CheatsheetConfig; readonly slashPrefix: string },
  query: string,
): readonly Section[] {
  const { sheet, slashPrefix } = config;
  const resolved = buildCatalog(actions, overrides).actions.filter(
    (action) =>
      !action.hidden &&
      (action.keys.length > 0 ||
        // A command without a key is listed when the sheet's table names it, or the setting lists them all.
        ((sheet.listUnbound || (action.owner === "core" && tableArea(action.id) !== undefined)) &&
          (action.palette || action.slash.length > 0))),
  );
  const entries = resolved.map((action) => ({
    area: areaOfAction(action),
    entry: {
      id: action.id,
      title: action.title,
      keys: [
        ...action.keys.slice(0, sheet.maxKeys).map(formatChord),
        ...(action.id === CHEATSHEET_OPEN && sheet.questionMark && sheet.listQuestionMark
          ? ["?"]
          : []),
      ],
      slash: action.slash.map((name) => `${slashPrefix}${name}`),
      icon: action.icon,
    },
  }));
  return AREAS.flatMap((area) => {
    const own = entries
      .filter((e) => e.area === area)
      .map((e) => e.entry)
      .toSorted((a, b) => tablePosition(a.id) - tablePosition(b.id));
    const kept = rank(
      own.map((entry) => ({
        ...entry,
        label: entry.title,
        keywords: [...entry.keys, ...entry.slash, entry.id].join(" "),
      })),
      query,
    );
    return kept.length === 0 ? [] : [{ area, title: sheet[area], entries: kept }];
  });
}
