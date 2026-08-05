/**
 * sypi-ext/picker-support — the picker's pure helpers.
 *
 * Token-fact measurement over the live tool registry, the requirement
 * disclosure text, the layout constants the board renders with, and the
 * small TUI helpers the picker draws with. These live apart from the
 * component so no module exceeds the package boundary's 600-line oversize
 * gate; `keyValue`, `padTo`, `spinnerFrame`, and the square frame glyphs
 * come from the extension API.
 */
import { estimateTokens } from "@synthryn/sypi-ai/compat";
import {
  FRAME_GLYPHS,
  modalBodyRows,
  padTo,
  rowBudget,
  spinnerFrame,
  type ThemeColor,
  type ToolInfo,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { RenderContext } from "@synthryn/sypi-tui";
import { resolve } from "node:path";
import type { ExtensionRequirement, IndexEntry } from "./catalog.ts";
import { isRemoteSource } from "./catalog.ts";

/** Standard column layout for anchored boards and pickers (board.ts BOARD_LAYOUT). */
export const BOARD_LAYOUT = { minPrimaryColumnWidth: 12, maxPrimaryColumnWidth: 48 };
export const BOARD_MAX_VISIBLE = rowBudget();
export const WIDE_MIN_COLUMNS = 56;
export const SIDEBAR_FRACTION = 0.3;
export const SIDEBAR_MIN = 18;
export const SIDEBAR_MAX = 30;
export const HEADER_ROWS = 2;
export const TOOL_NAMES_SHOWN = 6;
export const INSTALL_TICK_MS = 120;

/** Compact legend glyph per key id; unlisted ids (ctrl+o, alt+x) show verbatim. */
const KEY_GLYPHS: Readonly<Record<string, string>> = {
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  escape: "esc",
  pageUp: "pgup",
  pageDown: "pgdn",
};

/** Legend hint for a binding's keys: the first bound key, or the fallback when unbound. */
export function keyHint(keys: readonly string[], fallback: string): string {
  const first = keys[0];
  return first === undefined ? fallback : (KEY_GLYPHS[first] ?? first);
}

/** Colouring function handed to the board (theme-bound or an identity test double). */
export type Fg = (color: ThemeColor, text: string) => string;

/** The divider glyphs the two-pane layout draws (the square frame glyph set). */
export const SQ = FRAME_GLYPHS.square;

/** One measured row: a catalog entry plus whether it is installed today. */
export interface PickerRow {
  readonly entry: IndexEntry;
  readonly source: string;
  readonly installed: boolean;
}

/** Measured model-context cost of one installed source; undefined when unmeasurable. */
export interface TokenFact {
  readonly tokens: number | undefined;
  readonly tools: readonly string[];
}

/**
 * The requirement disclosure shown at install time. Kept here, not as a
 * separate dialog, so the picker's inline confirm can render it while the
 * dependencies and integrity stay visible next to the allow action.
 */
export function requirementDisclosure(
  source: string,
  requirements: readonly ExtensionRequirement[] | undefined,
): string {
  if (requirements === undefined) {
    return `No catalog metadata is available for ${source}, so its external requirements are unknown. It will run with your user privileges.`;
  }
  const declared =
    requirements.length === 0
      ? "none declared"
      : requirements.map(({ kind, name }) => `${kind}: ${name}`).join(", ");
  return `Declared external requirements: ${declared}. It will run with your user privileges.`;
}

/**
 * The provider-wire shape one extension tool rides in the tools block:
 * `{name, description, input_schema}` with the legacy `{type, properties,
 * required}` schema. Measured with the same estimator the agent uses.
 */
export function toolWireTokens(
  tool: Pick<ToolInfo, "name" | "description" | "parameters">,
): number {
  const schema = tool.parameters as { properties?: unknown; required?: unknown };
  const wire = {
    name: tool.name,
    description: tool.description,
    input_schema: {
      type: "object",
      properties: schema.properties ?? {},
      required: schema.required ?? [],
    },
  };
  return estimateTokens(JSON.stringify(wire));
}

function normalizeSlashes(path: string): string {
  return path.replaceAll("\\", "/");
}

/** The `/node_modules/<name>/` fragment an installed package's tool paths carry. */
function packagePathFragment(name: string): string {
  return `/node_modules/${name}/`;
}

/** The bare package name of an `npm:` source spec, or undefined. */
function npmPackageName(source: string): string | undefined {
  if (!source.startsWith("npm:")) return undefined;
  const name = source.slice("npm:".length);
  const at = name.lastIndexOf("@");
  return at > 0 ? name.slice(0, at) : name;
}

/**
 * Path predicates that attribute a registered tool to an installed source:
 * the indexed package name (and the npm source's own name, when different)
 * via their node_modules fragments, plus the resolved directory for a local
 * source. A predicate list is never empty for an indexed row.
 */
function toolPathPredicates(row: PickerRow): Array<(path: string) => boolean> {
  const predicates: Array<(path: string) => boolean> = [];
  const indexed = packagePathFragment(row.entry.extension);
  predicates.push((path) => normalizeSlashes(path).includes(indexed));
  const npm = npmPackageName(row.source);
  if (npm !== undefined && npm !== row.entry.extension) {
    const fragment = packagePathFragment(npm);
    predicates.push((path) => normalizeSlashes(path).includes(fragment));
  }
  if (!isRemoteSource(row.source)) {
    const dir = normalizeSlashes(resolve(row.source));
    predicates.push((path) => normalizeSlashes(path).startsWith(dir));
  }
  return predicates;
}

/**
 * Measure each installed row's model-context cost from the live tool
 * registry. Rows without installed code get no fact (the pane shows "—");
 * an installed source with no attributable tools costs zero.
 */
export function measureTokenFacts(
  rows: readonly PickerRow[],
  tools: readonly ToolInfo[],
): ReadonlyMap<string, TokenFact> {
  const facts = new Map<string, TokenFact>();
  for (const row of rows) {
    if (!row.installed) continue;
    const owned = tools.filter((tool) =>
      toolPathPredicates(row).some((matches) => matches(tool.sourceInfo.path)),
    );
    facts.set(row.source, {
      tokens: owned.reduce((sum, tool) => sum + toolWireTokens(tool), 0),
      tools: owned.map((tool) => tool.name),
    });
  }
  return facts;
}

/** The requirements field of the info pane; the confirm step has the full disclosure. */
export function requirementsText(
  requirements: readonly ExtensionRequirement[] | undefined,
): string {
  if (requirements === undefined) return "unknown - disclosed at install";
  if (requirements.length === 0) return "none declared";
  return requirements.map(({ kind, name }) => `${kind}: ${name}`).join(", ");
}

/**
 * Rows the picker may fill inside the centered card. The overlay caps the
 * card below the viewport and the frame adds chrome rows, so sizing to the
 * raw viewport pushes the bottom border and legend off screen.
 */
export function boardBodyRows(): number {
  return Math.max(8, modalBodyRows());
}

/** Pass regions through only for rows below `limit` (context-local rows). */
export function clipRows(context: RenderContext, limit: number): RenderContext {
  return {
    publish: (region): void => {
      if (region.row + region.height <= limit) context.publish(region);
    },
    offset: (rows, columns) => clipRows(context.offset(rows, columns), limit - rows),
  };
}

/** The barrel's `padTo` and `spinnerFrame`, re-exported for the picker. */
export { padTo, spinnerFrame };
