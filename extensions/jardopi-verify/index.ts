/**
 * jardopi-verify: outcome-grounded verification.
 *
 * Five deterministic, no-LLM mechanisms wired onto two hook seams (a
 * `tool_result` middleware and a `turn_end` listener) plus the session ledger
 * they share:
 *
 *   1. Green-lie tripwire: the model asserts success while the last
 *      verification command exited nonzero → block the turn (force a corrective
 *      turn). Needs only the last exit code.
 *   2. Verification receipt: on a done-claim, emit a compact
 *      commands+exit-codes+files-changed receipt assembled from the ledger,
 *      proof, not prose.
 *   3. Outcome-grounded done-gate: a done-claim that FOLLOWS unverified
 *      edits re-runs the discovered gate (core `discoverGate`) synchronously and
 *      blocks on failure, but never re-runs on a claim with nothing pending.
 *   4. Diagnostics-on-edit: after an edit applies, run diagnostics on the
 *      touched file and append only the NEW errors, rendered with the enclosing
 *      function and the bad line marked. A baseline seeded when the file is opened
 *      via `read` filters out pre-existing errors, so the first edit reports only
 *      what it introduced; a file edited with no prior read reports all findings.
 *      Fail-closed with no diagnostics source; profile-gated (off by default;
 *      TS/JS files only).
 *   5. Test-on-nonzero: after edits with no claim, run the discovered
 *      gate synchronously+bounded and inject output ONLY on failure; the fired
 *      command is explicit, so the agent never polls a process.
 *   6. Citation-validity: once edits have landed, scan the model's own
 *      message for `file:line` citations and flag the ones that no longer point
 *      at a real line (file missing, or line past EOF). Zero-LLM, bounded, a soft
 *      nudge, never a block.
 *
 * On a red gate (mechanisms 3 and 5) the failure carries a compact incident
 * brief (see `brief.ts`): the failing output, a `git diff --stat` summary
 * of what changed since the last green, and pointers to those files, never the
 * raw diff, and hard-clamped to a char budget.
 *
 * All injections are rate-limited and honor a night "don't-nag" window (soft
 * nudges only; the tripwire and done-gate guard correctness and still fire).
 * It imports only jardopi-core, registers no model-facing tool, and keeps no
 * state outside `~/.pi`; the ledger is in-memory, per session.
 */
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Finding, type GateDescriptor } from "../../core/index.ts";
import { discoverGate, findGateRoot, parseGateOutput } from "../../core/gate.ts";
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

const TRIPWIRE_TYPE = "jardopi.verify.tripwire";
const DONE_GATE_TYPE = "jardopi.verify.donegate";
const TEST_TYPE = "jardopi.verify.test";
const RECEIPT_TYPE = "jardopi.verify.receipt";
const CITATION_TYPE = "jardopi.verify.citation";
const TOOLING_TYPE = "jardopi.verify.tooling";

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

/**
 * Resolve an edited file's gate root: the nearest enclosing repo (walking up
 * from `fileDir` to `ceiling`), or `undefined` to fall back to the ceiling.
 */
export type GateRootFinder = (fileDir: string, ceiling: string) => string | undefined;

/** Injection seams so the extension is driven deterministically in tests. */
export interface VerifyDeps {
  discover?: (cwd: string) => GateDescriptor;
  findRoot?: GateRootFinder;
  runCommand?: CommandRunner;
  diagnostics?: DiagnosticsProvider;
  gitStat?: GitStatProvider;
  probeFile?: FileProbe;
  readConfig?: (cwd: string) => VerifyConfig;
  now?: () => number;
}

/** Wall-clock ceiling for the read-only `git diff --stat` behind an incident brief. */
const GIT_STAT_TIMEOUT_MS = 10_000;

interface GateRun {
  commands: Array<{ label: string; exitCode: number; kind: CommandKind }>;
  exitCode: number;
  findings: Finding[];
  output: string;
  /** A gate command could not be spawned (exit 127): tooling absent, never a red gate. */
  toolingAbsent: boolean;
}

const TS_LIKE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

function absPath(file: string, cwd: string): string {
  return isAbsolute(file) ? file : join(cwd, file);
}

/** A ` in <relpath>` qualifier naming a failing sub-repo, or `""` when it is the session cwd. */
function whereLabel(root: string, cwd: string): string {
  return root === cwd ? "" : ` in ${relative(cwd, root) || root}`;
}

/** True when `file` (relative to `cwd`, or absolute) resolves inside `root`. */
function fileInRoot(file: string, root: string, cwd: string): boolean {
  const rel = relative(root, absPath(file, cwd));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * The distinct gate roots touched by `files`: each file's nearest enclosing repo
 * (via `findRoot`, ceiling `cwd`), falling back to `cwd` when no marker is found.
 * Always yields at least `[cwd]`, so an untracked/no-file mutation still gates.
 */
function distinctGateRoots(
  files: readonly string[],
  cwd: string,
  findRoot: GateRootFinder,
): string[] {
  const roots = new Set<string>();
  for (const file of files) {
    roots.add(findRoot(dirname(absPath(file, cwd)), cwd) ?? cwd);
  }
  if (roots.size === 0) roots.add(cwd);
  return [...roots];
}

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

function tail(output: string, max: number): string {
  const trimmed = output.trim();
  return trimmed.length <= max ? trimmed : `…\n${trimmed.slice(trimmed.length - max)}`;
}

/** Soft note for a gate command that could not be spawned; never a block. */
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
  const findRoot = deps.findRoot ?? findGateRoot;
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
        // pi.exec rejects when the binary can't be spawned; surface as 127.
        return { exitCode: 127, output: error instanceof Error ? error.message : String(error) };
      }
    });

  // Default diagnostics: run the discovered typecheck gate on a TS/JS file and
  // keep the findings for that file. Returns undefined (fail-closed) for non-TS
  // files or a repo with no typecheck gate: the "no LSP" case.
  const diagnostics: DiagnosticsProvider =
    deps.diagnostics ??
    (async (file, cwd) => {
      if (!TS_LIKE.test(file)) return undefined;
      // Root the typecheck at the file's nearest repo, not the session cwd, so a
      // file inside a sub-repo is diagnosed by that repo's gate.
      const abs = absPath(file, cwd);
      const root = findRoot(dirname(abs), cwd) ?? cwd;
      const gate = discover(root);
      const typecheck = gate.commands.find((c) => /typecheck|tsc|check/i.test(c.label));
      if (!gate.found || typecheck === undefined) return undefined;
      const timeoutMs = readConfig(cwd).gateTimeoutMs;
      const { output } = await runCommand(typecheck.command, typecheck.args, root, timeoutMs);
      const rel = relative(root, abs);
      return parseGateOutput(output, { cwd: root }).findings.filter(
        (f) => f.file === rel || f.file === abs,
      );
    });

  // Default churn summary: a READ-ONLY `git diff --stat` scoped to the changed
  // files. Any failure (not a repo, no HEAD, git absent) yields "" and the
  // brief falls back to bare file pointers.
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

  const recordGate = (run: GateRun, root: string, sessionCwd: string): void => {
    // A spawn-failed run never enters the ledger: tooling-absent is not a red
    // gate, and recording exit 127 would arm the green-lie tripwire on a
    // missing binary instead of a real failure.
    if (run.toolingAbsent) return;
    // Tag the command with its sub-repo when the gate ran outside the session
    // cwd, so a multi-repo receipt distinguishes which repo each command ran in.
    const prefix = root === sessionCwd ? "" : `${relative(sessionCwd, root) || root}: `;
    for (const c of run.commands) ledger.recordGateRun(`${prefix}${c.label}`, c.exitCode, c.kind);
  };

  /**
   * Run the discovered gate for each distinct repo root touched this turn, in
   * its OWN directory, recording each. Roots with no gate are skipped; the
   * result preserves discovery order so the first red root is deterministic.
   */
  const runRootGates = async (
    roots: readonly string[],
    sessionCwd: string,
    timeoutMs: number,
  ): Promise<Array<{ root: string; run: GateRun }>> => {
    const results: Array<{ root: string; run: GateRun }> = [];
    for (const root of roots) {
      const gate = discover(root);
      if (!gate.found) continue;
      const run = await runGate(gate, root, timeoutMs);
      recordGate(run, root, sessionCwd);
      results.push({ root, run });
    }
    return results;
  };

  /**
   * Assemble the compact incident brief for a red gate run, scoped to the
   * failing repo `root`: the failing output, a `git diff --stat` churn summary
   * of that repo's changed files, and pointers to them. The raw diff is never
   * fetched, only the `--stat` summary.
   */
  const redBrief = async (run: GateRun, root: string, sessionCwd: string): Promise<string> => {
    const all = ledger.filesSinceGreen();
    const scoped = all.filter((f) => fileInRoot(f, root, sessionCwd));
    const files = scoped.length > 0 ? scoped : all;
    const statSummary = await gitStat(
      files.map((f) => absPath(f, sessionCwd)),
      root,
    );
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

    // Diagnostics baseline: the first time a file is opened via `read`, capture
    // its CURRENT diagnostics as "known", so a later edit reports only the
    // errors it introduced, not pre-existing ones. Seeded once per file.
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

    // Citation-validity check: flag any `file:line` the model cited that no
    // longer points at a real line. A soft nudge, never a block; runs before
    // the claim cascade so it fires independent of whether a claim was made.
    if (config.citations && dirty && !night) {
      const problems = checkCitations(extractCitations(text), ctx.cwd, probeFile);
      if (problems.length > 0 && rate.allow("citation", nowMs)) {
        inject(CITATION_TYPE, buildCitationNudge(problems), false);
      }
    }

    if (claim && dirty && config.doneGate) {
      // Root the gate at each touched sub-repo, not just the session cwd, and
      // run every distinct root's gate in its own directory (T-380).
      const roots = distinctGateRoots(ledger.filesSinceGreen(), ctx.cwd, findRoot);
      const results = await runRootGates(roots, ctx.cwd, config.gateTimeoutMs);
      if (results.length === 0) {
        // No gate found in any touched root; fall back to the cheap tripwire.
        if (config.greenLie && ledger.lastGateFailed()) {
          fireTripwire(rate, nowMs);
          return;
        }
      } else {
        const red = results.find((r) => !r.run.toolingAbsent && r.run.exitCode !== 0);
        if (red !== undefined) {
          if (rate.allow("donegate", nowMs)) {
            const where = whereLabel(red.root, ctx.cwd);
            inject(
              DONE_GATE_TYPE,
              `done-gate: your done-claim followed unverified edits — the gate${where} was re-run and FAILED. Fix before claiming done.\n${await redBrief(red.run, red.root, ctx.cwd)}`,
              true,
            );
          }
          return; // blocked: no clean receipt on a red gate
        }
        const toolless = results.find((r) => r.run.toolingAbsent);
        if (toolless !== undefined && !night && rate.allow("tooling", nowMs)) {
          // Spawn failure is tooling-absent, never a red gate: soft note, no
          // block, and fall through to the receipt like a claim with no gate.
          inject(TOOLING_TYPE, toolingNote(toolless.run), false);
        }
        // passed (or tooling-absent) → fall through to the receipt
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
      // Mode "done-claim" skips this branch entirely; the gate then runs only
      // via the done-gate, never mid-work.
      // Rate-limit the RUN (not just the injection): the gate fires at most once
      // per window while the agent edits, so it never runs on every turn.
      if (!rate.allow("test-run", nowMs)) return;
      const roots = distinctGateRoots(ledger.filesSinceGreen(), ctx.cwd, findRoot);
      const results = await runRootGates(roots, ctx.cwd, config.gateTimeoutMs);
      const red = results.find((r) => !r.run.toolingAbsent && r.run.exitCode !== 0);
      if (red !== undefined) {
        const where = whereLabel(red.root, ctx.cwd);
        inject(
          TEST_TYPE,
          `verification: the gate${where} failed after your changes — re-run and fix.\n${await redBrief(red.run, red.root, ctx.cwd)}`,
          false,
        );
      } else {
        const toolless = results.find((r) => r.run.toolingAbsent);
        // Missing binary, not a failing gate; report tooling-absent softly.
        if (toolless !== undefined && rate.allow("tooling", nowMs)) {
          inject(TOOLING_TYPE, toolingNote(toolless.run), false);
        }
      }
      return;
    }

    if (claim && config.receipt && !night) {
      const snapshot = ledger.snapshot();
      // A no-change done-claim (empty ledger: nothing ran, nothing changed)
      // gets no receipt: silence, not a content-free proof line.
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
    // A baseline seeded at read-time holds the file's pre-existing findings,
    // so on the first edit only edit-introduced errors are fresh. With no
    // prior read there is no baseline, so every finding surfaces (report-all).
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
 * Seed the diagnostics baseline for `file`: record the fingerprints of its
 * findings at read-time as the "known" set, so a later edit's `pickNewFindings`
 * surfaces only the errors that edit introduces.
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
