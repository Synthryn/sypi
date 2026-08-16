/**
 * sypi-ext/picker-support — the picker's pure helpers.
 *
 * Token-fact measurement over the live tool registry, the requirement
 * disclosure text, the layout constants the board renders with, and the
 * small TUI helpers the picker draws with. These live apart from the
 * component so no module exceeds the package boundary's 600-line oversize
 * gate; `keyValue`, `spinnerFrame`, and the square frame glyphs come from
 * the extension API.
 */
import { estimateTokens } from "@synthryn/sypi-ai/compat";
import * as ExtensionApi from "@synthryn/sypi-coding-agent/extension-api";
import { truncateToWidth, wrapTextWithAnsi } from "@synthryn/sypi-tui";
import { resolve } from "node:path";
import {
  installSourceForEntry,
  type ExtensionRequirement,
  type IndexEntry,
  isRemoteSource,
  searchIndex,
} from "./catalog.ts";

const { FRAME_GLYPHS, keyValue, span, spinnerFrame } = ExtensionApi;
type ThemeColor = ExtensionApi.ThemeColor;
type ToolInfo = ExtensionApi.ToolInfo;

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
export type ConfirmAction = 0 | 1 | 2 | 3;
export type InstallMethod = "npm" | "git" | "local";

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
  readonly localSource?: string;
  readonly gitSource?: string;
  readonly installed: boolean;
}

export interface InstallTarget {
  readonly row: PickerRow;
  readonly source: string;
}

/** The result the board resolves with; undefined means dismissed. */
export interface PickerResult {
  readonly source: string;
  readonly message: string;
  readonly ok: boolean;
  readonly results?: readonly PickerInstallResult[];
}

export interface PickerInstallResult {
  readonly name: string;
  readonly source: string;
  readonly message: string;
  readonly ok: boolean;
}

export interface PickerCatalogSnapshot {
  readonly rows: readonly PickerRow[];
  readonly tokenFacts: ReadonlyMap<string, TokenFact>;
  readonly catalogNote: string;
  readonly debugInstallAll: boolean;
}

export type LoadPickerCatalog = (signal: AbortSignal) => Promise<PickerCatalogSnapshot>;

/** Install runs with staged progress reported through this seam. */
export type PerformInstall = (
  row: PickerRow,
  onStage: (stage: InstallStage) => void,
) => Promise<{ readonly message: string; readonly ok: boolean }>;

/** Removal is synchronous; the message becomes the board's receipt. */
export type PerformRemove = (row: PickerRow) => { readonly message: string; readonly ok: boolean };

export interface ExtensionPickerOptions {
  readonly rows: readonly PickerRow[];
  readonly tokenFacts: ReadonlyMap<string, TokenFact>;
  readonly fg: Fg;
  readonly bold?: (text: string) => string;
  readonly requestRender: () => void;
  readonly done: (result: PickerResult | undefined) => void;
  readonly performInstall: PerformInstall;
  readonly performRemove: PerformRemove;
  /** Catalog count note kept separate from loaded-session counts. */
  readonly catalogNote?: string;
  /** Show the local-checkout-only bulk install affordance for development. */
  readonly debugInstallAll?: boolean;
  /** Re-read extension discovery inputs for the shared refresh action. */
  readonly loadCatalog?: LoadPickerCatalog;
  /** Injectable clock so tests render a stable spinner frame. */
  readonly now?: () => number;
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

/** The visible ownership group a row lists under; doubles as the group header text. */
export type PresentGroup = "core" | "optional (official)" | "third-party";

/** Which ownership group a row lists under. */
export function presentGroup(row: PickerRow): PresentGroup {
  if (row.entry.core === true) return "core";
  return row.entry.official === true ? "optional (official)" : "third-party";
}

/**
 * Stable scan order: core, official optional, then third-party; installed rows
 * lead within each group, then alphabetical by name.
 */
export function comparePickerRows(a: PickerRow, b: PickerRow): number {
  const groupOrder: Readonly<Record<PresentGroup, number>> = {
    core: 0,
    "optional (official)": 1,
    "third-party": 2,
  };
  const aGroup = groupOrder[presentGroup(a)];
  const bGroup = groupOrder[presentGroup(b)];
  if (aGroup !== bGroup) return aGroup - bGroup;
  const aPresence = isPresentRow(a) ? 0 : 1;
  const bPresence = isPresentRow(b) ? 0 : 1;
  if (aPresence !== bPresence) return aPresence - bPresence;
  if (a.entry.name < b.entry.name) return -1;
  if (a.entry.name > b.entry.name) return 1;
  return 0;
}

export function pickerItems(
  rows: readonly PickerRow[],
  selectedNames: ReadonlySet<string>,
): readonly ExtensionApi.PickerItem<string>[] {
  return rows.map((row) => ({
    value: row.entry.name,
    label: `${row.entry.name}${selectedNames.has(row.entry.name) ? " *" : ""} [${
      isPresentRow(row) ? "installed" : "available"
    }] · ${presentGroup(row)}`,
  }));
}

export function pickerItemMatchesQuery(
  rows: readonly PickerRow[],
  item: ExtensionApi.PickerItem<string>,
  query: string,
): boolean {
  const row = rows.find((candidate) => candidate.entry.name === item.value);
  if (row === undefined) return false;
  return searchIndex({ version: 2, extensions: [row.entry] }, query).some(
    (entry) => entry.name === row.entry.name,
  );
}

/** Fullscreen board row fallback. */
export function pickerViewportRows(): number {
  const rows = process.stdout.rows;
  return typeof rows === "number" && Number.isFinite(rows) && rows > 0
    ? Math.max(8, Math.floor(rows))
    : 40;
}

/** The board's headline: the surface name and the current selection. */
export function pickerHeader(
  fg: Fg,
  searchQuery: string,
  selectedName: string,
  width: number,
  catalogNote?: string,
): string[] {
  const headline = searchQuery === "" ? selectedName : `search: ${searchQuery}`;
  const note = catalogNote === undefined ? "" : ` · ${catalogNote}`;
  return [
    `${fg("accent", "extensions")}${fg(
      "muted",
      truncateToWidth(`${note} · ${headline}`, Math.max(1, width - 19), ""),
    )}`,
    "",
  ];
}

/** What enter does on a row. Core code is already here: there is nothing to fetch. */
export type RowAction = "install" | "remove" | "none";

export function rowAction(row: PickerRow): RowAction {
  if (row.installed) return "remove";
  return isCoreRow(row) ? "none" : "install";
}

/** Resolve one explicit install channel without silently substituting another. */
export function installSourceForRow(row: PickerRow, method: InstallMethod): string | undefined {
  if (method === "local") return row.localSource;
  if (method === "git") return row.gitSource ?? installSourceForEntry(row.entry, method);
  return installSourceForEntry(row.entry, method);
}

/** Prefer the checked-out package for batch actions, then the indexed npm source. */
export function batchInstallSourceForRow(row: PickerRow): string {
  return row.localSource ?? installSourceForRow(row, "npm") ?? row.source;
}

/** The pane's action row: the affordance, or why a shipped row has none. */
export function pickerActionLine(fg: Fg, row: PickerRow): string {
  const action = rowAction(row);
  if (action === "none") return fg("dim", "action  ships in product - nothing to install");
  return fg("dim", `action  enter/click to ${action}`);
}

/** The install method chooser, including the indexed trust and integrity facts. */
export function installConfirmLines(
  fg: Fg,
  row: PickerRow,
  width: number,
  selectedAction: ConfirmAction,
): string[] {
  const author = authorText(row.entry);
  const license = licenseText(row.entry);
  const selectedMethod: InstallMethod =
    selectedAction === 1 ? "git" : selectedAction === 2 ? "local" : "npm";
  const selectedSource = installSourceForRow(row, selectedMethod);
  const localCheckout = selectedMethod === "local" && selectedSource !== undefined;
  const requirements =
    selectedMethod === "git" && !localCheckout && row.entry.requirements !== undefined
      ? row.entry.requirements.some(
          (requirement) =>
            requirement.kind === "system-tool" && requirement.name.toLowerCase().includes("git"),
        )
        ? row.entry.requirements
        : [...row.entry.requirements, { kind: "system-tool" as const, name: "git on PATH" }]
      : row.entry.requirements;
  const lines = [fg("accent", truncateToWidth(`install ${row.entry.name}`, width, ""))];
  lines.push("");
  lines.push(
    fg(
      "dim",
      selectedMethod === "local"
        ? localCheckout
          ? "local checkout selected - uncommitted extension changes will be loaded after reload."
          : "local checkout unavailable - run sypi from its repository checkout to use this channel."
        : selectedMethod === "git"
          ? "repository source selected from indexed metadata - the git ref is not catalog-integrity checked."
          : trustDisclosure(row.entry),
    ),
  );
  lines.push(
    ...keyValue(
      [
        ...(author === undefined
          ? []
          : [{ label: span("dim", "author"), value: span("dim", author) }]),
        ...(license === undefined
          ? []
          : [{ label: span("dim", "license"), value: span("dim", license) }]),
        {
          label: span("dim", "requirements"),
          value: span("dim", requirementDisclosure(selectedSource ?? row.source, requirements)),
        },
        ...(selectedSource === undefined
          ? []
          : [{ label: span("dim", "source"), value: span("dim", selectedSource) }]),
      ],
      fg,
      { gap: 2 },
    )(width),
  );
  const integrity =
    selectedMethod === "npm" && row.entry.source.kind === "remote"
      ? row.entry.source.integrity
      : undefined;
  if (integrity !== undefined) lines.push(fg("dim", `integrity: ${integrity}`));
  lines.push("");
  const confirmLine = (label: string, action: ConfirmAction): string =>
    selectedAction === action ? fg("accent", `› ${label}`) : fg("dim", `  ${label}`);
  lines.push(confirmLine("npm install", 0));
  lines.push(confirmLine("script install", 1));
  lines.push(
    confirmLine(
      row.localSource === undefined ? "local checkout (unavailable)" : "local checkout",
      2,
    ),
  );
  lines.push(confirmLine("cancel", 3));
  return lines;
}

/** Measured model-context cost of one installed source. A source with no attributable tools measures zero — an absent fact, not a zero one, is the unmeasurable case. */
export interface TokenFact {
  readonly tokens: number;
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
    return `no catalog metadata is available for ${source}, so its external requirements are unknown. it will run with your user privileges.`;
  }
  const declared =
    requirements.length === 0
      ? "none declared"
      : requirements.map(({ kind, name }) => `${kind}: ${name}`).join(", ");
  return `declared external requirements: ${declared}. it will run with your user privileges.`;
}

/**
 * What removal actually does, said before it happens. Removal edits the
 * install list and the profile gate; nothing is deleted from disk, so the
 * disclosure promises only what the operation performs.
 */
export function removalDisclosure(source: string): string {
  return `drops ${source} from your extension settings and forgets it in this profile. its tools and commands stop loading after the reload.`;
}

/** The one-line trust statement the info pane shows under the key-value fields. */
export function trustLine(entry: IndexEntry): string {
  return entry.core === true || entry.official === true
    ? "official entry - source pinned and integrity-checked at install"
    : "third-party - not reviewed or verified by sypi";
}

/** The full trust disclosure the install confirm carries. */
export function trustDisclosure(entry: IndexEntry): string {
  return entry.core === true || entry.official === true
    ? "indexed and pinned by sypi - the recorded integrity is verified at install. it will run with your user privileges."
    : "third-party code not reviewed or verified by sypi. it will run with your user privileges.";
}

/** The entry's author, when the catalog recorded one. */
export function authorText(entry: IndexEntry): string | undefined {
  return entry.author;
}

/** The entry's license, when the catalog recorded one. */
export function licenseText(entry: IndexEntry): string | undefined {
  return entry.license;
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

/** The `host/path` of a `git:` source spec, or undefined for a non-git source. */
function gitSourcePath(source: string): string | undefined {
  if (!source.startsWith("git:")) return undefined;
  const spec = source.slice("git:".length).split("#", 1)[0] ?? "";
  const at = spec.lastIndexOf("@");
  const path = at > 0 && !spec.slice(at + 1).includes("/") ? spec.slice(0, at) : spec;
  const slash = path.indexOf("/");
  if (slash <= 0) return undefined;
  return `${path.slice(0, slash)}/${path.slice(slash + 1)}`;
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
  const git = gitSourcePath(row.source);
  if (git !== undefined) {
    const fragment = normalizeSlashes(`/git/${git}`);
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
  if (fact !== undefined) return `~${fact.tokens} tok/request`;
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
 * The row's summary wrapped at the surface width, indented under the name.
 * Wrapping keeps the whole description readable at any terminal width —
 * the line is the payload, so it is never cut mid-word into a capped column.
 */
export function descriptionLines(row: PickerRow, width: number): string[] {
  const summary = row.entry.summary.trim();
  if (summary === "") return [];
  return wrapTextWithAnsi(summary, Math.max(1, width - 2)).map((line) => `  ${line}`);
}

/** The catalog's explicit primary capability, kept visible beside the prose. */
export function capabilityText(entry: Pick<IndexEntry, "summary">): string {
  const marker = "Primary capability:";
  const start = entry.summary.indexOf(marker);
  if (start < 0) return "see description";
  const capability = entry.summary.slice(start + marker.length).trim();
  return capability === "" ? "see description" : capability;
}

/** The barrel's `spinnerFrame`, re-exported for the picker. */
export { spinnerFrame };
