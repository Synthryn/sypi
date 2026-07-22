/**
 * jardopi-slop — scan a repo/diff for AI-"slop" tells and report them.
 *
 * Surface (L2: exactly one tool, one command):
 *   - tool `slop` (op:scan) — returns to the agent BOTH the flagged items
 *     (file:line + ruleId) AND the applicable rules with fix guidance, including
 *     the `engine:'agent'` model-judgment rules. Report-only: no op edits code,
 *     writes rules, or mutates config — the agent fixes via its normal tools.
 *   - command `/slop` — a Convention-A anchored board (`overlay:false`) listing
 *     the flagged items; a text readout in non-UI/subagent contexts.
 *
 * Transcript rendering is an omp-style bordered card: the header line
 * carries the scan summary plus the call duration; collapsed, the body shows
 * at most two flagged-item lines and the footer border hints `ctrl+o`, which
 * expands to the full report inside the borders. The content returned to the
 * model is unchanged.
 *
 * The ruleset is seeded, hand-editable JSON under `~/.pi/agent/jardopi/slop/`
 * (L10 clause 5): tuning a trope is a file edit, never a code change. The ~30
 * CSS/frontend tropes (`scope:'frontend'`) fire only on frontend files/repos, so
 * a backend TS repo trips none of them.
 */
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Type } from "typebox";
import type { Static } from "typebox";
import type {
  AgentToolResult,
  ExtensionAPI,
  ExtensionCommandContext,
  Theme,
  ThemeColor,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type { Component, SelectItem } from "@earendil-works/pi-tui";
import { boundTheme, frameCard, linesComponent, mountBoard, pickValue } from "../../core/index.ts";
import type { BoardItem, SlopBoard, SlopBoardResult } from "./board.ts";
import { createSlopBoard, renderSlopText } from "./board.ts";
import { detectRepoFrontend, frontendGateOpen } from "./frontend.ts";
import type { RuleDiagnostic } from "./rules.ts";
import { bundledRulesDir, loadRules, userRulesDir } from "./rules.ts";
import { scan, shouldSkipPath } from "./scan.ts";

const GIT_TIMEOUT_MS = 5000;

/** Injected seams so the extension is testable without the host. */
export interface SlopDeps {
  /** Enumerate candidate files (absolute paths): whole repo, or diff vs HEAD. */
  listFiles(cwd: string, diff: boolean): Promise<string[]>;
  /** Enumerate tracked files (absolute paths) under `dir`, same gitignore
   * convention as `listFiles` — used to expand a directory `paths` entry. */
  listDir(cwd: string, dir: string): Promise<string[]>;
  /** Read a file's text, or undefined when it can't be read (binary/missing). */
  readFile(path: string): string | undefined;
  /** True when `path` is a directory (used to expand `paths` entries). */
  isDirectory(path: string): boolean;
}

/** One regex/heuristic hit, resolved to its rule for reporting. */
export interface FlaggedItem {
  file: string;
  line: number;
  col: number;
  ruleId: string;
  ruleName: string;
  snippet: string;
}

/** Fix guidance for a flagged rule. */
export interface RuleFix {
  id: string;
  name: string;
  fix: string;
}

/** An applicable `engine:'agent'` rule, surfaced as model-judgment guidance. */
export interface AgentGuidance {
  id: string;
  name: string;
  detect: string;
  fix: string;
}

export interface ScanReport {
  scanned: number;
  flagged: FlaggedItem[];
  rules: RuleFix[];
  agentGuidance: AgentGuidance[];
  diagnostics: RuleDiagnostic[];
}

interface SlopDetails {
  op: "scan";
  scanned: number;
  flagged: FlaggedItem[];
  rules: RuleFix[];
  agentGuidance: AgentGuidance[];
  diagnostics: RuleDiagnostic[];
}

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("scan", {
        description: "scan files/repo for AI-slop tropes; report flagged items + fix guidance",
      }),
    ],
    { description: "which slop operation to run" },
  ),
  paths: Type.Optional(
    Type.Array(Type.String(), {
      description:
        "specific files or directories to scan (cwd-relative or absolute); a directory " +
        "expands to its tracked files; default: whole repo",
    }),
  ),
  diff: Type.Optional(
    Type.Boolean({ description: "scan only files changed vs HEAD (git diff), not the whole repo" }),
  ),
});

type Params = Static<typeof parameters>;

const DESCRIPTION =
  "Scan the repo (or changed files with diff:true, or an explicit paths list) for " +
  "recognizable AI-'slop' tells — hollow marketing prose, placeholder/stub comments, " +
  "boilerplate CSS, over-commenting, defensive noise, formulaic commit messages. " +
  "op:scan returns the flagged items (file:line + ruleId) AND the applicable rules with " +
  "fix guidance, including model-judgment rules to apply by inspection. Report-only — " +
  "you apply the fixes with your normal edit tools.";

/** Absurd-expansion guard: a single directory entry expands to at most this
 * many files (repo-wide scan already has no such cap — only explicit `paths`
 * directory expansion does, since a huge tree handed in by mistake shouldn't
 * silently balloon the scan). */
const MAX_DIR_EXPANSION_FILES = 2000;

/**
 * Expand a directory `paths` entry to the tracked files under it (`listDir`),
 * capped against an absurd tree. A path outside the git tree (or no git repo)
 * expands to nothing, matching the existing whole-repo-scan convention.
 */
async function expandDirectory(deps: SlopDeps, cwd: string, dir: string): Promise<string[]> {
  const files = await deps.listDir(cwd, dir);
  return files.slice(0, MAX_DIR_EXPANSION_FILES);
}

/** Resolve the target file list: explicit paths (cwd-relative → absolute,
 * directories expanded to their files) or git. */
async function resolveFiles(deps: SlopDeps, cwd: string, params: Params): Promise<string[]> {
  if (params.paths !== undefined && params.paths.length > 0) {
    const files: string[] = [];
    for (const path of params.paths) {
      const absolute = isAbsolute(path) ? path : join(cwd, path);
      if (deps.isDirectory(absolute)) {
        files.push(...(await expandDirectory(deps, cwd, absolute)));
      } else {
        files.push(absolute);
      }
    }
    return files;
  }
  return deps.listFiles(cwd, params.diff === true);
}

/** Core scan orchestration (host layer: fs + git via deps; scan.ts stays pure). */
export async function runScan(deps: SlopDeps, cwd: string, params: Params): Promise<ScanReport> {
  const loaded = loadRules(cwd);
  const active = loaded.rules.filter((rule) => rule.enabled !== false);
  const byId = new Map(active.map((rule) => [rule.id, rule]));
  const repoFrontend = detectRepoFrontend(cwd);

  const files = await resolveFiles(deps, cwd, params);
  const flagged: FlaggedItem[] = [];
  let scanned = 0;
  for (const file of files) {
    if (shouldSkipPath(file)) continue;
    const text = deps.readFile(file);
    if (text === undefined) continue;
    scanned++;
    const gateOpen = frontendGateOpen(file, repoFrontend);
    const applicable = active.filter((rule) => rule.scope === "any" || gateOpen);
    for (const hit of scan(text, applicable)) {
      const rule = byId.get(hit.ruleId);
      flagged.push({
        file,
        line: hit.line,
        col: hit.col,
        ruleId: hit.ruleId,
        ruleName: rule?.name ?? hit.ruleId,
        snippet: hit.snippet,
      });
    }
  }

  const flaggedRuleIds = new Set(flagged.map((item) => item.ruleId));
  const rules: RuleFix[] = [...flaggedRuleIds].map((id) => {
    const rule = byId.get(id);
    return { id, name: rule?.name ?? id, fix: rule?.fix ?? "" };
  });

  const agentGuidance: AgentGuidance[] = active
    .filter((rule) => rule.engine === "agent" && (rule.scope === "any" || repoFrontend))
    .map((rule) => ({ id: rule.id, name: rule.name, detect: rule.detect, fix: rule.fix }));

  return { scanned, flagged, rules, agentGuidance, diagnostics: loaded.diagnostics };
}

function reportDetails(report: ScanReport): SlopDetails {
  return {
    op: "scan",
    scanned: report.scanned,
    flagged: report.flagged,
    rules: report.rules,
    agentGuidance: report.agentGuidance,
    diagnostics: report.diagnostics,
  };
}

/** Human-readable summary of a scan for the agent's transcript. */
export function renderReportText(report: ScanReport): string {
  const lines: string[] = [];
  if (report.flagged.length === 0) {
    lines.push(`No machine-detectable slop across ${report.scanned} file(s).`);
  } else {
    lines.push(`${report.flagged.length} slop hit(s) across ${report.scanned} file(s):`);
    for (const item of report.flagged) {
      lines.push(`  ${item.file}:${item.line} [${item.ruleId}] ${item.snippet}`);
    }
    lines.push("");
    lines.push("Fix guidance:");
    for (const rule of report.rules) {
      lines.push(`  ${rule.id} — ${rule.fix}`);
    }
  }
  if (report.agentGuidance.length > 0) {
    lines.push("");
    lines.push("Model-judgment rules to review by inspection (not machine-matched):");
    for (const rule of report.agentGuidance) {
      lines.push(`  ${rule.id}: ${rule.detect}`);
      lines.push(`    fix: ${rule.fix}`);
    }
  }
  return lines.join("\n");
}

// ── bordered transcript card ─────────────────────────────────────────
//
// Chat display only — the tool's returned content (what the model reads) is
// untouched. Header: summary + duration; collapsed body: at most two
// flagged-item lines; `ctrl+o` expands to the full report text inside the
// borders. The card frame comes from core's shared `frameCard` (the tui layer);
// the duration helpers stay local. Glyphs are the same Nerd Font set the repo
// already uses.

const GUTTER = "┊";
const GLYPH_SCAN = ""; // nf-fa-search
const MARK_CLEAN = ""; // nf-fa-check
const MARK_HITS = ""; // nf-fa-exclamation-triangle
const MARK_FAIL = ""; // nf-fa-times
const MARK_RUNNING = ""; // nf-fa-circle-o
const MAX_COLLAPSED_ITEMS = 2;

/** Footer hint shown while collapsed with the full report behind `ctrl+o`. */
const HINT = "ctrl+o for full report";

/** A theme colouring function — `theme.fg`, or a test double. */
export type Fg = (color: ThemeColor, text: string) => string;

/** The render-context fields the renderer reads (structural — the full
 * ToolRenderContext is not root-exported). `state` is Pi's shared per-row
 * renderer state, used for the duration stamp. */
type RenderCtx = {
  isError: boolean;
  isPartial: boolean;
  executionStarted: boolean;
  state: unknown;
};

/** `0.3s` under a minute; `1m04s` beyond. */
function formatDuration(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.floor((ms % 60_000) / 1000);
  return `${mins}m${String(secs).padStart(2, "0")}s`;
}

/** The duration slots this renderer stamps on Pi's shared per-row `ctx.state`. */
interface DurationState {
  startedAt?: number;
  durationMs?: number;
}

function asDurationState(state: unknown): DurationState | undefined {
  return typeof state === "object" && state !== null ? (state as DurationState) : undefined;
}

/** Stamp the execution start on the shared renderer state — first call wins. */
function stampStart(state: unknown, now: number = Date.now()): void {
  const slot = asDurationState(state);
  if (slot !== undefined && slot.startedAt === undefined) slot.startedAt = now;
}

/** Freeze and read the call duration once settled; undefined if never stamped. */
function readDurationMs(state: unknown, now: number = Date.now()): number | undefined {
  const slot = asDurationState(state);
  if (slot === undefined) return undefined;
  if (slot.durationMs === undefined && slot.startedAt !== undefined) {
    slot.durationMs = Math.max(0, now - slot.startedAt);
  }
  return slot.durationMs;
}

/** First text block of a tool result, or "". */
function firstText(result: AgentToolResult<unknown>): string {
  for (const block of result.content) {
    if (block.type === "text") return block.text;
  }
  return "";
}

/** The flagged-item fields the collapsed card shows. */
interface FlaggedLine {
  file: string;
  line: number;
  ruleId: string;
}

function isFlaggedLine(value: unknown): value is FlaggedLine {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record["file"] === "string" &&
    typeof record["line"] === "number" &&
    typeof record["ruleId"] === "string"
  );
}

/** Narrow tool details back to the scan shape the card summarizes. */
function scanDetails(details: unknown): { flagged: FlaggedLine[]; scanned: number } | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  const record = details as Record<string, unknown>;
  const flagged = record["flagged"];
  if (!Array.isArray(flagged) || typeof record["scanned"] !== "number") return undefined;
  return { flagged: flagged.filter(isFlaggedLine), scanned: record["scanned"] };
}

export interface SlopCardInput {
  text: string;
  details: unknown;
  isError: boolean;
  expanded: boolean;
  durationMs: number | undefined;
}

/** The single dim in-flight line shown while a scan has no settled result. */
export function renderSlopRunningLine(fg: Fg): string {
  return `${fg("dim", GUTTER)} ${fg("dim", MARK_RUNNING)} ${fg("warning", `${GLYPH_SCAN} slop`)} ${fg("dim", "→ …")}`;
}

/** The bordered transcript card for one settled `slop` result. */
export function renderSlopCard(input: SlopCardInput, width: number, fg: Fg): string[] {
  const label = fg("warning", `${GLYPH_SCAN} slop`);
  const duration =
    input.durationMs === undefined ? "" : ` ${fg("dim", `· ${formatDuration(input.durationMs)}`)}`;
  const full =
    input.text.trim() === ""
      ? []
      : input.text
          .replace(/\s+$/, "")
          .split("\n")
          .map((line) => fg("toolOutput", line));
  if (input.isError) {
    const detail = input.text.split("\n")[0]?.trim() ?? "";
    const shown = detail === "" ? "error" : detail;
    const header = `${label} ${fg("error", MARK_FAIL)} ${fg("error", shown)}${duration}`;
    const hint = !input.expanded && full.length > 1 ? HINT : undefined;
    return frameCard(header, input.expanded ? full : [], hint, width, fg);
  }
  const scanInfo = scanDetails(input.details);
  const hits = scanInfo?.flagged.length ?? 0;
  const mark = hits > 0 ? fg("warning", MARK_HITS) : fg("success", MARK_CLEAN);
  const summary =
    scanInfo === undefined
      ? fg("success", input.text.split("\n")[0]?.trim() ?? "done")
      : hits > 0
        ? fg("warning", `${hits} slop hit(s) across ${scanInfo.scanned} file(s)`)
        : fg("success", `no slop across ${scanInfo.scanned} file(s)`);
  const header = `${label} ${mark} ${summary}${duration}`;
  const collapsed = (scanInfo?.flagged ?? [])
    .slice(0, MAX_COLLAPSED_ITEMS)
    .map((item) => fg("dim", `${item.file}:${item.line} [${item.ruleId}]`));
  const hint = !input.expanded && full.length > collapsed.length ? HINT : undefined;
  return frameCard(header, input.expanded ? full : collapsed, hint, width, fg);
}

// The width-clamped, cached line component is core's `linesComponent`.

/** Parse `/slop [--diff] [paths…]` into scan params. */
function parseCommandArgs(args: string): Params {
  const parts = args
    .trim()
    .split(/\s+/)
    .filter((part) => part !== "");
  const paths = parts.filter((part) => !part.startsWith("--"));
  const params: Params = { op: "scan" };
  if (parts.includes("--diff")) params.diff = true;
  if (paths.length > 0) params.paths = paths;
  return params;
}

/** The board's fix hint for a flagged rule (from the report's rule list). */
function fixFor(report: ScanReport, ruleId: string): string {
  return report.rules.find((rule) => rule.id === ruleId)?.fix ?? "";
}

/**
 * Copy each bundled `rules/*.json` into the user dir only when absent —
 * idempotent, never overwriting a hand-edited file (L3 / L10 clause 4). Returns
 * any per-file seed failure as a warning notice.
 */
function seedRules(): string[] {
  const notices: string[] = [];
  const source = bundledRulesDir();
  const dest = userRulesDir();
  let entries: string[];
  try {
    entries = readdirSync(source);
  } catch {
    return notices;
  }
  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue;
    const target = join(dest, entry);
    if (existsSync(target)) continue;
    try {
      copyFileSync(join(source, entry), target);
    } catch (error) {
      notices.push(
        `slop: could not seed ${entry} — ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return notices;
}

/** Wire the `slop` tool + `/slop` command against injected deps. */
export function buildSlop(deps: SlopDeps): (pi: ExtensionAPI) => void {
  return function registerSlop(pi: ExtensionAPI): void {
    pi.on("session_start", (_event, ctx): void => {
      for (const notice of seedRules()) ctx.ui.notify(notice, "warning");
      for (const diagnostic of loadRules(ctx.cwd).diagnostics) {
        ctx.ui.notify(
          `slop: skipped malformed rule file ${diagnostic.file} — ${diagnostic.reason}`,
          "warning",
        );
      }
    });

    pi.registerTool({
      name: "slop",
      label: "Slop",
      description: DESCRIPTION,
      parameters,
      renderShell: "self",
      // In-flight: one dim line. Settled: empty — the result card owns the row.
      renderCall(_args: Params, theme: Theme, context: RenderCtx): Component {
        const fg: Fg = boundTheme(theme).fg;
        // First execution render stamps the start time on the shared row state.
        if (context.isPartial && context.executionStarted) stampStart(context.state);
        if (!context.isPartial) return linesComponent(() => []);
        return linesComponent(() => [renderSlopRunningLine(fg)]);
      },
      renderResult(
        result: AgentToolResult<unknown>,
        options: ToolRenderResultOptions,
        theme: Theme,
        context: RenderCtx,
      ): Component {
        const fg: Fg = boundTheme(theme).fg;
        const input: SlopCardInput = {
          text: firstText(result),
          details: result.details,
          isError: context.isError,
          expanded: options.expanded,
          durationMs: readDurationMs(context.state),
        };
        return linesComponent((width) => renderSlopCard(input, width, fg));
      },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        try {
          const report = await runScan(deps, ctx.cwd, params);
          return {
            content: [{ type: "text", text: renderReportText(report) }],
            details: reportDetails(report),
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return {
            content: [{ type: "text", text: `slop: ${message}` }],
            details: { op: "scan" },
            isError: true,
          };
        }
      },
    });

    pi.registerCommand("slop", {
      description: "Slop scan board: flagged AI-slop items (space select · enter fix/detail)",
      handler: async (args, ctx): Promise<void> => {
        let report: ScanReport;
        try {
          report = await runScan(deps, ctx.cwd, parseCommandArgs(args));
        } catch (error) {
          ctx.ui.notify(`slop: ${error instanceof Error ? error.message : String(error)}`, "error");
          return;
        }
        const items: BoardItem[] = report.flagged.map((item) => ({
          file: item.file,
          line: item.line,
          ruleName: item.ruleName,
          fix: fixFor(report, item.ruleId),
          snippet: item.snippet,
        }));
        if (ctx.mode !== "tui" || !ctx.hasUI) {
          ctx.ui.notify(renderSlopText(items), "info");
          return;
        }
        if (items.length === 0) {
          ctx.ui.notify(`slop: no items flagged (${report.scanned} files scanned)`, "info");
          return;
        }
        // `board` is captured for the legend closure below: the frame can't
        // see the board's live selection count on its own, so the legend
        // reads it back off the mounted board.
        let board: SlopBoard | undefined;
        const result = await mountBoard<SlopBoardResult>(
          ctx,
          (done) => {
            board = createSlopBoard(items, getSelectListTheme(), done, true);
            return board;
          },
          { height: "centered", title: "slop", legend: () => [board?.currentHint() ?? ""] },
        );
        if (result !== undefined && result.items.length > 0) {
          await dispatchFix(pi, ctx, result.items);
        }
      },
    });
  };
}

/**
 * Ask where to fix the selected findings — this session or a background
 * subagent — then hand the agent an actionable task. The board never edits;
 * fixing is always dispatched (L1: /slop doesn't import jardopi-subagents — the
 * subagent path just asks the orchestrator to spawn one).
 */
async function dispatchFix(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  items: readonly BoardItem[],
): Promise<void> {
  const options: SelectItem[] = [
    { value: "This session", label: "This session" },
    { value: "Background subagent", label: "Background subagent" },
  ];
  const choice = await pickValue(ctx, options, undefined, "centered");
  if (choice === undefined) return;
  const viaSubagent = choice === "Background subagent";
  pi.sendUserMessage(buildFixTask(items, viaSubagent));
  ctx.ui.notify(
    `slop: dispatched ${items.length} finding(s) to ${viaSubagent ? "a background subagent" : "this session"}`,
    "info",
  );
}

/** Render the fix instruction the agent receives — findings + fix guidance. */
export function buildFixTask(items: readonly BoardItem[], viaSubagent: boolean): string {
  const findings = items.map((item) => {
    const parts = [`- ${item.file}:${item.line} — ${item.ruleName}`];
    const snippet = item.snippet.split("\n", 1)[0]?.trim() ?? "";
    if (snippet !== "") parts.push(`    flagged: ${snippet}`);
    const fix = item.fix.split("\n", 1)[0]?.trim() ?? "";
    if (fix !== "") parts.push(`    fix: ${fix}`);
    return parts.join("\n");
  });
  const header = viaSubagent
    ? `Spawn a background subagent (agent tool, op:spawn) to fix these ${items.length} AI-slop ` +
      "finding(s) flagged by /slop, then report back. Remove or rewrite each per its fix guidance:"
    : `Fix these ${items.length} AI-slop finding(s) flagged by /slop with your edit tools. ` +
      "Remove or rewrite each per its fix guidance:";
  return `${header}\n${findings.join("\n")}`;
}

/** Enumerate the git top-level directory for `cwd`, or undefined when not a repo. */
async function gitTopLevel(pi: ExtensionAPI, cwd: string): Promise<string | undefined> {
  try {
    const result = await pi.exec("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
      timeout: GIT_TIMEOUT_MS,
    });
    if (result.code !== 0) return undefined;
    const top = result.stdout.trim();
    return top === "" ? undefined : top;
  } catch {
    return undefined;
  }
}

/** Default file enumerator: tracked repo files, or changed files vs HEAD. */
async function gitListFiles(pi: ExtensionAPI, cwd: string, diff: boolean): Promise<string[]> {
  const root = await gitTopLevel(pi, cwd);
  if (root === undefined) return [];
  const args = diff
    ? ["-C", cwd, "diff", "--name-only", "--diff-filter=ACMR", "HEAD"]
    : ["-C", cwd, "ls-files", "--full-name"];
  try {
    const result = await pi.exec("git", args, { timeout: GIT_TIMEOUT_MS });
    if (result.code !== 0) return [];
    return result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .map((rel) => join(root, rel));
  } catch {
    return [];
  }
}

/** Tracked files (absolute paths) under `dir` — a directory `paths` entry
 * scoped as a git pathspec, so gitignore/tracking is resolved by git itself
 * rather than by string-matching against a separately-resolved root (`dir`
 * may traverse a symlink `cwd` doesn't, e.g. macOS's `/tmp`). */
async function gitListDir(pi: ExtensionAPI, cwd: string, dir: string): Promise<string[]> {
  const root = await gitTopLevel(pi, cwd);
  if (root === undefined) return [];
  try {
    const result = await pi.exec("git", ["-C", cwd, "ls-files", "--full-name", "--", dir], {
      timeout: GIT_TIMEOUT_MS,
    });
    if (result.code !== 0) return [];
    return result.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .map((rel) => join(root, rel));
  } catch {
    return [];
  }
}

/** Default export: the real extension, wiring git + fs through the host. */
export default function jardopiSlop(pi: ExtensionAPI): void {
  const deps: SlopDeps = {
    listFiles: (cwd, diff) => gitListFiles(pi, cwd, diff),
    listDir: (cwd, dir) => gitListDir(pi, cwd, dir),
    readFile: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    isDirectory: (path) => {
      try {
        return statSync(path).isDirectory();
      } catch {
        return false;
      }
    },
  };
  buildSlop(deps)(pi);
}
