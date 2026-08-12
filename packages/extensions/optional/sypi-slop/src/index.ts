/**
 * sypi-slop: scan a repository or diff for AI-"slop" tells and report them.
 *
 * Tool `slop` (op:scan) returns flagged items (file:line + ruleId) plus fix
 * guidance, including `engine:'agent'` model-judgment rules; report-only, the
 * agent fixes via its normal tools. Command `/slop` boards the flagged items,
 * or prints a text readout without a UI. The ruleset is seeded, hand-editable
 * JSON under `~/.sypi/slop/`. Tuning a trope is a file edit,
 * never a code change. ~30 CSS/frontend tropes fire only on frontend files/repos.
 */
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Type, type Static } from "typebox";

import {
  getSelectListTheme,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { Component } from "@synthryn/sypi-tui";
import {
  type BoardItem,
  type SlopBoard,
  type SlopBoardResult,
  createSlopBoard,
  renderSlopText,
} from "./board.ts";

import { detectRepoFrontend, frontendGateOpen } from "./frontend.ts";
import { type RuleDiagnostic, bundledRulesDir, loadRules, userRulesDir } from "./rules.ts";

import { scan, shouldSkipPath } from "./scan.ts";
import { DEFAULT_SLOP_CONFIG, readSlopConfig, type SlopConfig } from "./config.ts";

/** Injected seams so the extension is testable without the host. */
export interface SlopDeps {
  /** Enumerate candidate files (absolute paths): whole repo, or diff vs HEAD. */
  listFiles(cwd: string, diff: boolean, config: SlopConfig): Promise<string[]>;
  /** Enumerate tracked files (absolute paths) under `dir`, same gitignore
   * convention as `listFiles` — used to expand a directory `paths` entry. */
  listDir(cwd: string, dir: string, config: SlopConfig): Promise<string[]>;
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

/**
 * Expand a directory `paths` entry to the tracked files under it (`listDir`),
 * capped against an absurd tree (`slop.maxDirExpansionFiles`). A path outside
 * the git tree (or no git repo) expands to nothing, matching the existing
 * whole-repo-scan convention.
 */
async function expandDirectory(
  deps: SlopDeps,
  cwd: string,
  dir: string,
  config: SlopConfig,
): Promise<string[]> {
  const files = await deps.listDir(cwd, dir, config);
  return files.slice(0, config.maxDirExpansionFiles);
}

/** Resolve the target file list: explicit paths (cwd-relative → absolute,
 * directories expanded to their files) or git. */
async function resolveFiles(
  deps: SlopDeps,
  cwd: string,
  params: Params,
  config: SlopConfig,
): Promise<string[]> {
  if (params.paths !== undefined && params.paths.length > 0) {
    const files: string[] = [];
    for (const path of params.paths) {
      const absolute = isAbsolute(path) ? path : join(cwd, path);
      if (deps.isDirectory(absolute)) {
        files.push(...(await expandDirectory(deps, cwd, absolute, config)));
      } else {
        files.push(absolute);
      }
    }
    return files;
  }
  return deps.listFiles(cwd, params.diff === true, config);
}

/** Core scan orchestration (host layer: fs + git via deps; scan.ts stays pure). */
export async function runScan(
  deps: SlopDeps,
  cwd: string,
  params: Params,
  projectTrusted = false,
  config: SlopConfig = DEFAULT_SLOP_CONFIG,
): Promise<ScanReport> {
  const loaded = loadRules(cwd, projectTrusted);
  const active = loaded.rules.filter((rule) => rule.enabled !== false);
  const byId = new Map(active.map((rule) => [rule.id, rule]));
  const repoFrontend = detectRepoFrontend(cwd);

  const files = await resolveFiles(deps, cwd, params, config);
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

function numericSettingChoices(current: number, defaults: readonly number[]): string[] {
  return [...new Set([...defaults, current].map((value) => String(value)))];
}

function registerSlopSettings(api: ExtensionAPI): void {
  if (typeof api.registerSettingsRow !== "function") return;
  const settings = (): SlopConfig =>
    readSlopConfig({
      readScopedSettings: (name) => api.readRegistrationScopedSettings(name),
      ui: { notify: () => undefined },
    });
  api.registerSettingsRow({
    id: "extension-slop-git-timeout",
    tab: "diagnostics",
    group: "slop scanning",
    label: "slop git timeout",
    description: "maximum time for one git file enumeration during a slop scan",
    currentValue: () => String(settings().gitTimeoutMs),
    values: numericSettingChoices(settings().gitTimeoutMs, [1000, 5000, 10000, 30000]),
    change: (value, ctx): void => {
      const gitTimeoutMs = Number(value);
      if (!Number.isInteger(gitTimeoutMs) || gitTimeoutMs <= 0) return;
      ctx.updateScopedSettings("slop", (current) => ({ ...current, gitTimeoutMs }));
    },
  });
  api.registerSettingsRow({
    id: "extension-slop-directory-limit",
    tab: "diagnostics",
    group: "slop scanning",
    label: "slop directory expansion",
    description: "maximum tracked files expanded from one explicit directory path",
    currentValue: () => String(settings().maxDirExpansionFiles),
    values: numericSettingChoices(settings().maxDirExpansionFiles, [500, 1000, 2000, 5000, 10000]),
    change: (value, ctx): void => {
      const maxDirExpansionFiles = Number(value);
      if (!Number.isInteger(maxDirExpansionFiles) || maxDirExpansionFiles <= 0) return;
      ctx.updateScopedSettings("slop", (current) => ({ ...current, maxDirExpansionFiles }));
    },
  });
}

/**
 * Copy each bundled `rules/*.json` into the user dir only when absent —
 * idempotent, never overwriting a hand-edited file. Returns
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
export function buildSlop(deps: SlopDeps): (api: ExtensionAPI) => void {
  return function registerSlop(api: ExtensionAPI): void {
    registerSlopSettings(api);
    api.on("session_start", (_event, ctx): void => {
      for (const notice of seedRules()) ctx.ui.notify(notice, "warning");
      for (const diagnostic of loadRules(ctx.cwd, ctx.isProjectTrusted()).diagnostics) {
        ctx.ui.notify(
          `slop: skipped malformed rule file ${diagnostic.file} — ${diagnostic.reason}`,
          "warning",
        );
      }
    });

    api.registerTool({
      name: "slop",
      label: "Slop",
      description: DESCRIPTION,
      parameters,
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        try {
          const report = await runScan(
            deps,
            ctx.cwd,
            params,
            ctx.isProjectTrusted(),
            readSlopConfig(ctx),
          );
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

    api.registerCommand("slop", {
      description: "Slop scan board: flagged AI-slop items (space select · enter fix/detail)",
      handler: async (args, ctx): Promise<void> => {
        let report: ScanReport;
        try {
          report = await runScan(
            deps,
            ctx.cwd,
            parseCommandArgs(args),
            ctx.isProjectTrusted(),
            readSlopConfig(ctx),
          );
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
        const result = await mountSlopBoard<SlopBoardResult>(
          ctx,
          (done) => {
            board = createSlopBoard(items, getSelectListTheme(), done, true);
            return board;
          },
          {
            title: "slop",
            legend: () => [board?.currentHint() ?? ""],
            cancelValue: (): undefined => undefined,
          },
        );
        if (result !== undefined && result.items.length > 0) {
          await dispatchFix(api, ctx, result.items);
        }
      },
    });
  };
}

async function mountSlopBoard<T>(
  ctx: ExtensionContext,
  build: (done: (value: T) => void) => Component,
  options: {
    readonly title: string;
    readonly legend: (width: number) => string[];
    readonly cancelValue: () => T;
  },
): Promise<T> {
  if (typeof ctx.ui.runBoard === "function") {
    const result = await ctx.ui.runBoard({
      factory: (_tui, _theme, _keybindings, done) => build(done),
      frame: options,
      dialog: async (): Promise<T> => options.cancelValue(),
      headless: options.cancelValue,
    });
    return result.value;
  }
  return ctx.ui.custom((_tui, _theme, _keybindings, done) => build(done), { overlay: true });
}

/**
 * Ask where to fix the selected findings — this session or a background
 * subagent — then hand the agent an actionable task. The board never edits
 * directly; fixing is always dispatched.
 */
async function dispatchFix(
  api: ExtensionAPI,
  ctx: ExtensionCommandContext,
  items: readonly BoardItem[],
): Promise<void> {
  const choice = await ctx.ui.select("slop: fix with", ["This session", "Background subagent"]);
  if (choice === undefined) return;
  const viaSubagent = choice === "Background subagent";
  api.sendUserMessage(buildFixTask(items, viaSubagent));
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
async function gitTopLevel(
  api: ExtensionAPI,
  cwd: string,
  config: SlopConfig,
): Promise<string | undefined> {
  try {
    const result = await api.exec("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
      timeout: config.gitTimeoutMs,
    });
    if (result.code !== 0) return undefined;
    const top = result.stdout.trim();
    return top === "" ? undefined : top;
  } catch {
    return undefined;
  }
}

/** Default file enumerator: tracked repo files, or changed files vs HEAD. */
async function gitListFiles(
  api: ExtensionAPI,
  cwd: string,
  diff: boolean,
  config: SlopConfig,
): Promise<string[]> {
  const root = await gitTopLevel(api, cwd, config);
  if (root === undefined) return [];
  const args = diff
    ? ["-C", cwd, "diff", "--name-only", "--diff-filter=ACMR", "HEAD"]
    : ["-C", cwd, "ls-files", "--full-name"];
  try {
    const result = await api.exec("git", args, {
      timeout: config.gitTimeoutMs,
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

/** Tracked files (absolute paths) under `dir` — a directory `paths` entry
 * scoped as a git pathspec, so gitignore/tracking is resolved by git itself
 * rather than by string-matching against a separately-resolved root (`dir`
 * may traverse a symlink `cwd` doesn't, e.g. macOS's `/tmp`). */
async function gitListDir(
  api: ExtensionAPI,
  cwd: string,
  dir: string,
  config: SlopConfig,
): Promise<string[]> {
  const root = await gitTopLevel(api, cwd, config);
  if (root === undefined) return [];
  try {
    const result = await api.exec("git", ["-C", cwd, "ls-files", "--full-name", "--", dir], {
      timeout: config.gitTimeoutMs,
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
export default function sypiSlop(api: ExtensionAPI): void {
  const deps: SlopDeps = {
    listFiles: (cwd, diff, config) => gitListFiles(api, cwd, diff, config),
    listDir: (cwd, dir, config) => gitListDir(api, cwd, dir, config),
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
  buildSlop(deps)(api);
}
