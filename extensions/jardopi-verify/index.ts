/**
 * jardopi-verify — outcome-grounded verification.
 *
 * Five deterministic, no-LLM mechanisms wired onto two hook seams — a
 * `tool_result` middleware and a `turn_end` listener — plus the session ledger
 * they share:
 *
 *   1. Green-lie tripwire: the model asserts success while the last
 *      verification command exited nonzero → block the turn (force a corrective
 *      turn). Needs only the last exit code.
 *   2. Verification receipt: on a done-claim, emit a compact
 *      commands+exit-codes+files-changed receipt assembled from the ledger —
 *      proof, not prose.
 *   3. Outcome-grounded done-gate: a done-claim that FOLLOWS unverified
 *      edits re-runs the discovered gate (core `discoverGate`) synchronously and
 *      blocks on failure — but never re-runs on a claim with nothing pending.
 *   4. Diagnostics-on-edit: after an edit applies, run diagnostics on the
 *      touched file and append only the NEW errors, rendered with the enclosing
 *      function and the bad line marked. A baseline seeded when the file is opened
 *      via `read` filters out pre-existing errors, so the first edit reports only
 *      what it introduced; a file edited with no prior read reports all findings.
 *      Fail-closed with no diagnostics source; profile-gated (off by default;
 *      TS/JS files only).
 *   5. Test-on-nonzero: after edits with no claim, run the discovered
 *      gate synchronously+bounded and inject output ONLY on failure — the fired
 *      command is explicit, so the agent never polls a process.
 *   6. Citation-validity: once edits have landed, scan the model's own
 *      message for `file:line` citations and flag the ones that no longer point
 *      at a real line (file missing, or line past EOF). Zero-LLM, bounded, a soft
 *      nudge — never a block.
 *
 * On a red gate (mechanisms 3 and 5) the failure carries a compact incident
 * brief (see `brief.ts`): the failing output, a `git diff --stat` summary
 * of what changed since the last green, and pointers to those files — never the
 * raw diff, and hard-clamped to a char budget.
 *
 * All injections are rate-limited and honor a night "don't-nag" window (soft
 * nudges only — the tripwire and done-gate guard correctness and still fire).
 * L1: imports only jardopi-core. L2: registers no model-facing tool. L3: no
 * state outside `~/.pi`; the ledger is in-memory, per session.
 */
import { readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Finding, type GateDescriptor } from "../../core/index.ts";
import { discoverGate, parseGateOutput } from "../../core/gate.ts";
import { buildIncidentBrief } from "./brief.ts";
import {
  buildCitationNudge,
  checkCitations,
  extractCitations,
  type FileProbe,
  probeFileOnDisk,
} from "./citations.ts";
import { assertsSuccess, assistantText } from "./claims.ts";
import { type VerifyConfig, readVerifyConfig } from "./config.ts";
import { pickNewFindings, renderFinding } from "./diagnostics.ts";
import { type CommandKind, commandKind, VerifyLedger } from "./ledger.ts";
import { isNight, RateLimiter } from "./nag.ts";
import { buildReceipt } from "./receipt.ts";

/** Session-entry customTypes (L1 contract — stable, namespaced). */
const TRIPWIRE_TYPE = "jardopi.verify.tripwire";
const DONE_GATE_TYPE = "jardopi.verify.donegate";
const TEST_TYPE = "jardopi.verify.test";
const RECEIPT_TYPE = "jardopi.verify.receipt";
const CITATION_TYPE = "jardopi.verify.citation";
const TOOLING_TYPE = "jardopi.verify.tooling";

/** Runs a command bounded by a timeout, returning its exit code and combined output. */
export type CommandRunner = (
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
) => Promise<{ exitCode: number; output: string }>;

/** Produces diagnostics for one file, or `undefined` when none can be obtained (fail-closed). */
export type DiagnosticsProvider = (file: string, cwd: string) => Promise<Finding[] | undefined>;

/** A compact `git diff --stat` churn summary for `files`, or `""` when git is unavailable. */
export type GitStatProvider = (files: readonly string[], cwd: string) => Promise<string>;

/** Injection seams so the extension is driven deterministically in tests. */
export interface VerifyDeps {
  discover?: (cwd: string) => GateDescriptor;
  runCommand?: CommandRunner;
  diagnostics?: DiagnosticsProvider;
  gitStat?: GitStatProvider;
  /** Probe a file's existence + line count for citation validity. */
  probeFile?: FileProbe;
  readConfig?: (cwd: string) => VerifyConfig;
  /** Current time in ms (rate limiter + night window). */
  now?: () => number;
}

/** Wall-clock ceiling for the read-only `git diff --stat` behind an incident brief. */
const GIT_STAT_TIMEOUT_MS = 10_000;

/** Result of running the discovered gate once. */
interface GateRun {
  commands: Array<{ label: string; exitCode: number; kind: CommandKind }>;
  exitCode: number;
  findings: Finding[];
  output: string;
  /** A gate command could not be spawned (exit 127) — tooling absent, never a red gate. */
  toolingAbsent: boolean;
}

const TS_LIKE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** Resolve a possibly-relative tool path against cwd. */
function absPath(file: string, cwd: string): string {
  return isAbsolute(file) ? file : join(cwd, file);
}

/** Read a bash tool-result's exit code, or `null` when unavailable. */
function bashExitCode(details: unknown): number | null {
  if (typeof details !== "object" || details === null) return null;
  const code = (details as { exitCode?: unknown }).exitCode;
  return typeof code === "number" ? code : null;
}

/** Which files a mutating tool-result touched (edit/write/ast_edit/apply_patch). */
function changedFiles(
  toolName: string,
  input: Record<string, unknown>,
  details: unknown,
): string[] {
  if (toolName === "edit" || toolName === "write") {
    const path = input["path"];
    return typeof path === "string" ? [path] : [];
  }
  if (toolName === "ast_edit") {
    if (input["op"] !== "apply") return [];
    const paths = input["paths"];
    return Array.isArray(paths) ? paths.filter((p): p is string => typeof p === "string") : [];
  }
  if (toolName === "apply_patch") {
    const changes = (details as { changes?: unknown } | undefined)?.changes;
    if (!Array.isArray(changes)) return [];
    return changes
      .map((c) =>
        typeof c === "object" && c !== null && typeof (c as { path?: unknown }).path === "string"
          ? (c as { path: string }).path
          : "",
      )
      .filter((p) => p !== "");
  }
  return [];
}

/** Trim `output` to a tail of at most `max` chars, prefixing an ellipsis when cut. */
function tail(output: string, max: number): string {
  const trimmed = output.trim();
  return trimmed.length <= max ? trimmed : `…\n${trimmed.slice(trimmed.length - max)}`;
}

/** Soft note for a gate command that could not be spawned — never a block. */
function toolingNote(run: GateRun): string {
  const label = run.commands.at(-1)?.label ?? "the gate command";
  return `verify: \`${label}\` could not be spawned (exit 127) — tooling absent, gate skipped. Not a gate failure; install the tool (or fix PATH) to re-enable verification.`;
}

/** Render a gate failure as findings (preferred) or an output tail. */
function failureDetail(run: GateRun): string {
  if (run.findings.length > 0) {
    return run.findings
      .slice(0, 8)
      .map((f) =>
        `  ${f.file ?? "?"}:${f.line ?? "?"}  ${f.severity} ${f.ruleId ?? ""} ${f.message}`.replace(
          /\s+$/,
          "",
        ),
      )
      .join("\n");
  }
  return tail(run.output, 1200);
}

/**
 * Wire verification onto `pi`. Every external dependency (gate discovery, the
 * command runner, the diagnostics source, config, and the clock) is injectable;
 * the defaults are the real implementations.
 */
export function registerVerify(pi: ExtensionAPI, deps: VerifyDeps = {}): void {
  const discover = deps.discover ?? discoverGate;
  const readConfig = deps.readConfig ?? readVerifyConfig;
  const probeFile = deps.probeFile ?? probeFileOnDisk;
  const now = deps.now ?? ((): number => Date.now());
  const runCommand: CommandRunner =
    deps.runCommand ??
    (async (command, args, cwd, timeoutMs) => {
      try {
        const result = await pi.exec(command, args, { cwd, timeout: timeoutMs });
        return { exitCode: result.code, output: `${result.stdout}\n${result.stderr}`.trim() };
      } catch (error) {
        // pi.exec rejects when the binary can't be spawned — surface as 127.
        return { exitCode: 127, output: error instanceof Error ? error.message : String(error) };
      }
    });

  // Default diagnostics: run the discovered typecheck gate on a TS/JS file and
  // keep the findings for that file. Returns undefined (fail-closed) for non-TS
  // files or a repo with no typecheck gate — the "no LSP" case.
  const diagnostics: DiagnosticsProvider =
    deps.diagnostics ??
    (async (file, cwd) => {
      if (!TS_LIKE.test(file)) return undefined;
      const gate = discover(cwd);
      const typecheck = gate.commands.find((c) => /typecheck|tsc|check/i.test(c.label));
      if (!gate.found || typecheck === undefined) return undefined;
      const timeoutMs = readConfig(cwd).gateTimeoutMs;
      const { output } = await runCommand(typecheck.command, typecheck.args, cwd, timeoutMs);
      const abs = absPath(file, cwd);
      const rel = relative(cwd, abs);
      return parseGateOutput(output, { cwd }).findings.filter(
        (f) => f.file === rel || f.file === abs,
      );
    });

  // Default churn summary: a READ-ONLY `git diff --stat` scoped to the changed
  // files (vs HEAD). `--stat` only ever emits per-file churn counts, never the
  // raw diff. Any failure — not a repo, no HEAD, git absent — yields "" and the
  // brief falls back to bare file pointers. Never mutates the project repo (L3).
  const gitStat: GitStatProvider =
    deps.gitStat ??
    (async (files, cwd) => {
      const base = ["-C", cwd, "diff", "--stat", "HEAD"];
      const args = files.length > 0 ? [...base, "--", ...files] : base;
      try {
        const result = await pi.exec("git", args, { cwd, timeout: GIT_STAT_TIMEOUT_MS });
        return result.code === 0 ? result.stdout : "";
      } catch {
        return "";
      }
    });

  const ledger = new VerifyLedger();
  const knownByFile = new Map<string, Set<string>>();
  // Rate limiter is (re)built lazily so a live config change to rateLimitMs takes effect.
  let limiterWindow = readConfig("").rateLimitMs;
  let limiter = new RateLimiter(limiterWindow);
  const limiterFor = (windowMs: number): RateLimiter => {
    if (windowMs !== limiterWindow) {
      limiter = new RateLimiter(windowMs);
      limiterWindow = windowMs;
    }
    return limiter;
  };

  /** Emit a session message (proof or correction); `force` triggers a fresh turn. */
  const inject = (customType: string, content: string, force: boolean): void => {
    pi.sendMessage(
      { customType, content, display: true, details: undefined },
      force ? { triggerTurn: true } : undefined,
    );
  };

  /** Run every discovered gate command in order, stopping at the first failure. */
  const runGate = async (
    gate: GateDescriptor,
    cwd: string,
    timeoutMs: number,
  ): Promise<GateRun> => {
    const commands: GateRun["commands"] = [];
    const outputs: string[] = [];
    let exitCode = 0;
    let toolingAbsent = false;
    for (const cmd of gate.commands) {
      const result = await runCommand(cmd.command, cmd.args, cwd, timeoutMs);
      commands.push({
        label: cmd.label,
        exitCode: result.exitCode,
        kind: commandKind(cmd.label) ?? "check",
      });
      outputs.push(result.output);
      if (result.exitCode !== 0) {
        exitCode = result.exitCode;
        toolingAbsent = result.exitCode === 127;
        break;
      }
    }
    const output = outputs.join("\n");
    return {
      commands,
      exitCode,
      output,
      toolingAbsent,
      findings: parseGateOutput(output, { cwd, exitCode }).findings,
    };
  };

  const recordGate = (run: GateRun): void => {
    // A spawn-failed run never enters the ledger: tooling-absent is not a red
    // gate, and recording exit 127 would arm the green-lie tripwire on a
    // missing binary instead of a real failure.
    if (run.toolingAbsent) return;
    for (const c of run.commands) ledger.recordGateRun(c.label, c.exitCode, c.kind);
  };

  /**
   * Assemble the compact incident brief for a red gate run: the failing
   * output, a `git diff --stat` churn summary of what changed since the last
   * green, and pointers to those files. Bounded by construction — the raw diff
   * is never fetched, only the `--stat` summary. Called only on the red path.
   */
  const redBrief = async (run: GateRun, cwd: string): Promise<string> => {
    const files = ledger.filesSinceGreen();
    const statSummary = await gitStat(files, cwd);
    return buildIncidentBrief({
      exitCode: run.exitCode,
      failure: failureDetail(run),
      filesSinceGreen: files,
      statSummary,
    });
  };

  // --- tool_result: feed the ledger + diagnostics-on-edit -----------
  pi.on("tool_result", async (event, ctx) => {
    const config = readConfig(ctx.cwd);

    if (event.toolName === "bash") {
      const command = typeof event.input["command"] === "string" ? event.input["command"] : "";
      if (command !== "") ledger.recordCommand(command, bashExitCode(event.details));
      return undefined;
    }

    if (event.isError) return undefined; // a failed edit changed nothing

    // Diagnostics baseline: the first time a file is opened via `read`,
    // capture its CURRENT diagnostics as "known", so a later edit reports only the
    // errors it introduced — not pre-existing ones the edit merely fired the hook
    // atop. Seeded once per file (a re-read is a no-op; a file first touched by an
    // edit keeps report-all). Only runs when diagnostics-on-edit is enabled.
    if (event.toolName === "read") {
      const path = typeof event.input["path"] === "string" ? event.input["path"] : "";
      if (config.diagnosticsOnEdit && path !== "" && !knownByFile.has(absPath(path, ctx.cwd))) {
        await seedBaseline(path, ctx.cwd, diagnostics, knownByFile);
      }
      return undefined;
    }

    const files = changedFiles(event.toolName, event.input, event.details);
    const isMutation =
      files.length > 0 || (event.toolName === "ast_edit" && event.input["op"] === "apply");
    if (!isMutation) return undefined;

    if (files.length > 0) ledger.recordChange(files);
    else ledger.markDirty();

    if (!config.diagnosticsOnEdit || files.length === 0) return undefined;

    const appended = await diagnoseChanged(files, ctx.cwd, diagnostics, knownByFile);
    if (appended === undefined) return undefined;
    return { content: [...event.content, { type: "text" as const, text: appended }] };
  });

  // --- turn_end: green-lie / done-gate / test-on-nonzero / receipt ---
  pi.on("turn_end", async (event, ctx) => {
    const config = readConfig(ctx.cwd);
    const nowMs = now();
    const night = isNight(new Date(nowMs), config.night);
    const rate = limiterFor(config.rateLimitMs);
    const text = assistantText(event.message);
    const claim = assertsSuccess(text);
    const dirty = ledger.isDirty();

    // Citation-validity check: once edits have landed (line numbers may
    // have shifted), flag any `file:line` the model cited in this message that no
    // longer points at a real line. A soft nudge — deterministic, night-gated,
    // rate-limited, never a block; it runs before the claim cascade so it fires
    // whenever the tree is dirty, independent of whether a done-claim was made.
    if (config.citations && dirty && !night) {
      const problems = checkCitations(extractCitations(text), ctx.cwd, probeFile);
      if (problems.length > 0 && rate.allow("citation", nowMs)) {
        inject(CITATION_TYPE, buildCitationNudge(problems), false);
      }
    }

    if (claim && dirty && config.doneGate) {
      const gate = discover(ctx.cwd);
      if (gate.found) {
        const run = await runGate(gate, ctx.cwd, config.gateTimeoutMs);
        recordGate(run);
        if (run.toolingAbsent) {
          // Spawn failure is tooling-absent, never a red gate: soft note, no
          // block, and fall through to the receipt like a claim with no gate.
          if (!night && rate.allow("tooling", nowMs)) {
            inject(TOOLING_TYPE, toolingNote(run), false);
          }
        } else if (run.exitCode !== 0) {
          if (rate.allow("donegate", nowMs)) {
            inject(
              DONE_GATE_TYPE,
              `done-gate: your done-claim followed unverified edits — the gate was re-run and FAILED. Fix before claiming done.\n${await redBrief(run, ctx.cwd)}`,
              true,
            );
          }
          return; // blocked — no clean receipt on a red gate
        }
        // passed (or tooling-absent) → fall through to the receipt
      } else if (config.greenLie && ledger.lastGateFailed()) {
        // No gate to re-run, but a prior run failed — fall back to the cheap tripwire.
        fireTripwire(rate, nowMs);
        return;
      }
    } else if (claim && config.greenLie && ledger.lastGateFailed()) {
      fireTripwire(rate, nowMs);
      return;
    } else if (
      !claim &&
      dirty &&
      config.testOnNonzero &&
      config.testOnNonzeroMode === "every-dirty-turn" &&
      !night
    ) {
      // Mode "done-claim" skips this branch entirely — the gate then runs only
      // via the done-gate, never mid-work.
      // Rate-limit the RUN (not just the injection): the gate fires at most once
      // per window while the agent edits, so it never runs on every turn.
      if (!rate.allow("test-run", nowMs)) return;
      const gate = discover(ctx.cwd);
      if (gate.found) {
        const run = await runGate(gate, ctx.cwd, config.gateTimeoutMs);
        recordGate(run);
        if (run.toolingAbsent) {
          // Missing binary, not a failing gate — report tooling-absent softly.
          if (rate.allow("tooling", nowMs)) inject(TOOLING_TYPE, toolingNote(run), false);
        } else if (run.exitCode !== 0) {
          inject(
            TEST_TYPE,
            `verification: the gate failed after your changes — re-run and fix.\n${await redBrief(run, ctx.cwd)}`,
            false,
          );
        }
      }
      return;
    }

    if (claim && config.receipt && !night) {
      const snapshot = ledger.snapshot();
      // A no-change done-claim (empty ledger: nothing ran, nothing changed)
      // gets no receipt — silence, not a content-free proof line.
      const empty = snapshot.commands.length === 0 && snapshot.filesChanged.length === 0;
      if (!empty && rate.allow("receipt", nowMs)) {
        inject(RECEIPT_TYPE, buildReceipt(snapshot), false);
      }
    }
  });

  function fireTripwire(rate: RateLimiter, nowMs: number): void {
    if (!rate.allow("greenlie", nowMs)) return;
    const label = ledger.lastGateLabel() ?? "the last verification command";
    inject(
      TRIPWIRE_TYPE,
      `verification tripwire: you asserted success, but \`${label}\` exited nonzero and has not been re-run green. Re-run it and fix the failure before claiming done — do not report success on a red gate.`,
      true,
    );
  }
}

/**
 * Run diagnostics on each changed file, keep only findings new since the last
 * run of that file, and render them with enclosing-function context. Returns a
 * single appended block, or undefined when there is nothing new / no source.
 */
async function diagnoseChanged(
  files: string[],
  cwd: string,
  diagnostics: DiagnosticsProvider,
  knownByFile: Map<string, Set<string>>,
): Promise<string | undefined> {
  const blocks: string[] = [];
  for (const file of files) {
    const findings = await diagnostics(file, cwd);
    if (findings === undefined || findings.length === 0) continue;
    // A baseline seeded at read-time (seedBaseline) holds the file's
    // pre-existing findings, so on the first edit only edit-introduced errors are
    // fresh. With no prior read there is no baseline and every finding surfaces
    // (report-all) — correct for a `write` of a brand-new file, where all findings
    // are new. Subsequent edits report only newly-changed findings (fingerprint
    // dedup below). Keyed absolute so a read and an edit of the same file align.
    const key = absPath(file, cwd);
    const known = knownByFile.get(key) ?? new Set<string>();
    const fresh = pickNewFindings(findings, known);
    knownByFile.set(key, known);
    if (fresh.length === 0) continue;
    let source = "";
    try {
      source = readFileSync(absPath(file, cwd), "utf8");
    } catch {
      // File unreadable (deleted, permissions): render header-only.
    }
    for (const finding of fresh) blocks.push(renderFinding(source, finding));
  }
  if (blocks.length === 0) return undefined;
  return `diagnostics after your edit (${blocks.length} new):\n${blocks.join("\n\n")}`;
}

/**
 * Seed the diagnostics baseline for `file`: record the fingerprints of
 * its findings at read-time as the "known" set, so a later edit's `pickNewFindings`
 * surfaces only the errors that edit introduces. A file with no diagnostics source
 * (non-TS, or no typecheck gate) seeds nothing — the edit path then falls back to
 * report-all. Keyed absolute to match `diagnoseChanged`.
 */
async function seedBaseline(
  file: string,
  cwd: string,
  diagnostics: DiagnosticsProvider,
  knownByFile: Map<string, Set<string>>,
): Promise<void> {
  const findings = await diagnostics(file, cwd);
  if (findings === undefined) return;
  knownByFile.set(absPath(file, cwd), new Set(findings.map((f) => f.fingerprint)));
}

export default function (pi: ExtensionAPI): void {
  registerVerify(pi);
}
