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
import { visibleWidth } from "@synthryn/sypi-tui";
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

/** One install-flow stage; each maps to a progress percent and a label. */
export type InstallStage = "check" | "write" | "fetch" | "enable" | "done";

const STAGE_LABEL: Readonly<Record<InstallStage, string>> = {
  check: "checking source",
  write: "writing install list",
  fetch: "fetching package",
  enable: "enabling in profile",
  done: "done",
};

const STAGE_PERCENT: Readonly<Record<InstallStage, number>> = {
  check: 5,
  write: 25,
  fetch: 60,
  enable: 85,
  done: 100,
};

/** The install pane's progress row: meter, percent, spinner frame, stage label. */
export function installStatusLine(
  stage: InstallStage,
  elapsedMs: number,
  width: number,
  meter: (fraction: number, cells: number) => string,
): string {
  const percent = STAGE_PERCENT[stage];
  const bar = meter(percent / 100, Math.max(8, Math.min(24, width - 14)));
  const frame = spinnerFrame(Math.floor(elapsedMs / INSTALL_TICK_MS));
  return `${bar} ${String(percent).padStart(3, " ")}% ${frame} ${STAGE_LABEL[stage]}`;
}

/** The divider glyphs the two-pane layout draws (the square frame glyph set). */
export const SQ = FRAME_GLYPHS.square;

/** One measured row: a catalog entry plus whether the install list names it. */
export interface PickerRow {
  readonly entry: IndexEntry;
  readonly source: string;
  readonly installed: boolean;
}

/**
 * Does this row's code ship in the product? The catalog's own `core` flag
 * annotates the bundled tier, so the board reads the same fact the bundler
 * and /doctor read rather than deciding for itself what is shipped.
 */
export function isCoreRow(row: PickerRow): boolean {
  return row.entry.core === true;
}

/**
 * Is this row's code loaded in this session? The bundled tier ships with the
 * product whether or not the install list names it, so it is as installed as
 * anything the user fetched.
 */
export function isPresentRow(row: PickerRow): boolean {
  return row.installed || isCoreRow(row);
}

/** What enter does on a row. Core code is already here: there is nothing to fetch. */
export type RowAction = "install" | "remove" | "none";

export function rowAction(row: PickerRow): RowAction {
  if (row.installed) return "remove";
  return isCoreRow(row) ? "none" : "install";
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
 * What removal actually does, said before it happens. Removal edits the
 * install list and the profile gate; nothing is deleted from disk, so the
 * disclosure promises only what the operation performs.
 */
export function removalDisclosure(source: string): string {
  return `Drops ${source} from your extension settings and forgets it in this profile. Its tools and commands stop loading after the reload.`;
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

/**
 * The `/bundled-extensions/<dir>/` fragment a shipped core package's tool
 * paths carry. The bundled tier stages each package under its unscoped
 * directory name, so the scope is dropped before matching.
 */
function bundledPathFragment(name: string): string {
  return `/bundled-extensions/${name.slice(name.lastIndexOf("/") + 1)}/`;
}

/** The bare package name of an `npm:` source spec, or undefined. */
function npmPackageName(source: string): string | undefined {
  if (!source.startsWith("npm:")) return undefined;
  const name = source.slice("npm:".length);
  const at = name.lastIndexOf("@");
  return at > 0 ? name.slice(0, at) : name;
}

/**
 * Path predicates that attribute a registered tool to a present source: the
 * indexed package name (and the npm source's own name, when different) via
 * their node_modules fragments, the bundled tier directory a core package
 * loads from, plus the resolved directory for a local source. A predicate
 * list is never empty for an indexed row.
 */
function toolPathPredicates(row: PickerRow): Array<(path: string) => boolean> {
  const predicates: Array<(path: string) => boolean> = [];
  const indexed = packagePathFragment(row.entry.extension);
  predicates.push((path) => normalizeSlashes(path).includes(indexed));
  const bundled = bundledPathFragment(row.entry.extension);
  predicates.push((path) => normalizeSlashes(path).includes(bundled));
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
 * Measure each present row's model-context cost from the live tool registry.
 * Rows without loaded code get no fact (the pane shows "—"); a present source
 * with no attributable tools costs zero.
 */
export function measureTokenFacts(
  rows: readonly PickerRow[],
  tools: readonly ToolInfo[],
): ReadonlyMap<string, TokenFact> {
  const facts = new Map<string, TokenFact>();
  for (const row of rows) {
    if (!isPresentRow(row)) continue;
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

/** The info pane's context-cost field: a live measurement, else a catalog listing. */
export function costText(fact: TokenFact | undefined, entry: IndexEntry): string {
  if (fact !== undefined && fact.tokens !== undefined) return `~${fact.tokens} tok/request`;
  if (fact === undefined && entry.tokenCost !== undefined) {
    return `~${entry.tokenCost} tok/request (listing)`;
  }
  return "—";
}

/** Where the cost number came from, so a listing estimate never reads as measured. */
export function costNote(fact: TokenFact | undefined, entry: IndexEntry): string {
  if (fact === undefined) {
    return entry.tokenCost === undefined
      ? "not installed - no code to measure"
      : "catalog estimate from registered tool schemas; live cost measured when installed";
  }
  if (fact.tokens === undefined) return "installed but unmeasurable - no attributable tools";
  if (fact.tools.length === 0) return "no tools registered - commands cost nothing";
  return "always-on tool cost per request; cacheable";
}

/** The info pane's tools field, capped at {@link TOOL_NAMES_SHOWN} names. */
export function toolsText(fact: TokenFact | undefined): string {
  if (fact === undefined) return "—";
  if (fact.tools.length === 0) return "(none)";
  const shown = fact.tools.slice(0, TOOL_NAMES_SHOWN).join(", ");
  const extra = fact.tools.length - TOOL_NAMES_SHOWN;
  return extra > 0 ? `${shown} +${extra}` : shown;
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

/** The board state one legend describes. */
export interface LegendState {
  readonly mode: "browse" | "confirm" | "installing";
  readonly focus: "list" | "pane";
  readonly searching: boolean;
  /** What enter does on the selected row; "none" leaves enter unadvertised. */
  readonly action: RowAction;
}

/** The keys a legend names, resolved through the table the input goes through. */
export interface LegendKeys {
  readonly move: string;
  readonly confirm: string;
  readonly cancel: string;
}

function actionSegment(keys: LegendKeys, action: RowAction): string[] {
  if (action === "none") return [];
  return [`${keys.confirm} ${action === "remove" ? "removes" : "installs"}`];
}

/**
 * The board's single legend, as separator-joined segments. Every segment names
 * a key that is bound in the state it is shown in — a core row binds enter to
 * nothing, so enter goes unadvertised there rather than promising an install
 * the product already ships.
 */
export function legendSegments(state: LegendState, keys: LegendKeys): string[] {
  if (state.mode === "installing") return [`installing - ${keys.cancel} cannot cancel`];
  if (state.mode === "confirm") {
    return [`${keys.move} choose`, `${keys.confirm} confirms`, `${keys.cancel} back`];
  }
  if (state.focus === "pane") {
    return [
      ...actionSegment(keys, state.action),
      "tab or left returns to the list",
      `q/${keys.cancel} back to the list`,
    ];
  }
  if (state.searching) {
    return ["type to refine", "backspace edits", `${keys.cancel} clears search`];
  }
  return [
    `${keys.move} move`,
    "type to search",
    ...actionSegment(keys, state.action),
    "tab opens the pane",
    `q/${keys.cancel} close`,
  ];
}

const LEGEND_SEPARATOR = " · ";

/**
 * Pack legend segments into lines that fit `width`. The legend wraps rather
 * than truncating: a clipped legend hides the very keys it exists to teach,
 * and the modal caps its own width well below the terminal's.
 */
export function wrapLegend(segments: readonly string[], width: number): string[] {
  const limit = Math.max(1, width);
  const lines: string[] = [];
  let current = "";
  for (const segment of segments) {
    if (current === "") {
      current = segment;
      continue;
    }
    const candidate = `${current}${LEGEND_SEPARATOR}${segment}`;
    if (visibleWidth(candidate) > limit) {
      lines.push(current);
      current = segment;
    } else current = candidate;
  }
  if (current !== "") lines.push(current);
  return lines;
}

/** The barrel's `padTo` and `spinnerFrame`, re-exported for the picker. */
export { padTo, spinnerFrame };
