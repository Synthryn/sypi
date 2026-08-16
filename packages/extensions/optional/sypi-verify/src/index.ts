/**
 * sypi-verify: outcome-grounded verification. Two hook seams (`tool_result`,
 * `turn_end`) plus a shared session ledger drive deterministic, no-LLM checks:
 * green-lie tripwire, verification receipt, gate re-run on done-claims,
 * diagnostics-on-edit, test-on-nonzero, and citation-validity. Red gates carry
 * a compact incident brief (`brief.ts`), never the raw diff; injections are
 * rate-limited and night-gated.
 */
import { dirname, relative } from "node:path";
import {
  discoverGate,
  type ExtensionAPI,
  type ExtensionContext,
  findGateRoot,
  type GateDescriptor,
  parseGateOutput,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  BASELINE_ENTRY,
  BaselineStore,
  failureSignature,
  hydrateBaseline,
  shortCause,
} from "./baseline.ts";
import { buildIncidentBrief } from "./brief.ts";
import {
  buildCitationNudge,
  checkCitations,
  extractCitations,
  type FileProbe,
  probeFileOnDisk,
} from "./citations.ts";
import { assertsSuccess, assistantText } from "./claims.ts";
import { DEFAULT_CONFIG, type VerifyConfig, readVerifyConfig } from "./config.ts";
import {
  readSurveyToolchain,
  suggestFormatter,
  type SurveyToolchainProvider,
} from "./formatter.ts";
import {
  failureDetail,
  diagnoseChanged,
  recordGate,
  runGate,
  seedBaseline,
  toolingNote,
  type CommandRunner,
  type DiagnosticsProvider,
  type GateRun,
} from "./gates.ts";
import { VerifyLedger } from "./ledger.ts";
import { isNight, RateLimiter } from "./nag.ts";
import { buildReceipt } from "./receipt.ts";
import { buildRemedyHint } from "./remedy.ts";
import {
  absPath,
  bashExitCode,
  changedFiles,
  distinctGateRoots,
  fileInRoot,
  type GateRootFinder,
  parsePorcelainPaths,
  whereLabel,
} from "./runtime-helpers.ts";
import { registerVerifySettings } from "./settings.ts";

const TRIPWIRE_TYPE = "sypi.verify.tripwire";
const DONE_GATE_TYPE = "sypi.verify.donegate";
const TEST_TYPE = "sypi.verify.test";
const RECEIPT_TYPE = "sypi.verify.receipt";
const CITATION_TYPE = "sypi.verify.citation";
const TOOLING_TYPE = "sypi.verify.tooling";
const HARNESS_TYPE = "sypi.verify.harness";

export type { CommandRunner } from "./gates.ts";

/** Produces diagnostics for one file, or `undefined` when none can be obtained (fail-closed). */
export type { DiagnosticsProvider } from "./gates.ts";

/** A compact `git diff --stat` churn summary for `files`, or `""` when git is unavailable. */
export type GitStatProvider = (files: readonly string[], cwd: string) => Promise<string>;

/** Files already dirty (relative to `root`) before this session began; `[]` if git is unavailable. */
export type DirtySnapshotProvider = (root: string) => Promise<string[]>;

/**
 * Resolve an edited file's gate root: the nearest enclosing repo (walking up
 * from `fileDir` to `ceiling`), or `undefined` to fall back to the ceiling.
 */
export type { GateRootFinder } from "./runtime-helpers.ts";

/** Injection seams so the extension is driven deterministically in tests. */
export interface VerifyDeps {
  discover?: (cwd: string) => GateDescriptor;
  findRoot?: GateRootFinder;
  runCommand?: CommandRunner;
  diagnostics?: DiagnosticsProvider;
  gitStat?: GitStatProvider;
  dirtySnapshot?: DirtySnapshotProvider;
  probeFile?: FileProbe;
  readConfig?: (cwd: string, projectTrusted: boolean) => VerifyConfig;
  now?: () => number;
  /** sypi-survey's detected repo toolchains, for the formatter suggestion. */
  surveyToolchain?: SurveyToolchainProvider;
}

/** Wall-clock ceiling for the read-only `git diff --stat` behind an incident brief. */
const GIT_STAT_TIMEOUT_MS = 10_000;

const TS_LIKE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/**
 * Read persisted session entries as `{ customType, data }`, defensively: a host
 * without a `sessionManager.getEntries` or a non-array result yields `[]`.
 */
function readSessionEntries(ctx: ExtensionContext): Array<{ customType: string; data: unknown }> {
  const sm = (ctx as unknown as { sessionManager?: { getEntries?: () => unknown } }).sessionManager;
  const raw = sm?.getEntries?.();
  if (!Array.isArray(raw)) return [];
  const out: Array<{ customType: string; data: unknown }> = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const customType = (entry as { customType?: unknown }).customType;
    if (typeof customType === "string") {
      out.push({ customType, data: (entry as { data?: unknown }).data });
    }
  }
  return out;
}

/**
 * Wire verification onto SyPi. Every external dependency (gate discovery, the
 * command runner, the diagnostics source, config, and the clock) is injectable;
 * the defaults are the real implementations.
 */
export function registerVerify(api: ExtensionAPI, deps: VerifyDeps = {}): void {
  const discover = deps.discover ?? discoverGate;
  const findRoot = deps.findRoot ?? findGateRoot;
  let activeConfig = DEFAULT_CONFIG;
  const readConfig = (
    ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted" | "readScopedSettings"> | undefined,
  ): VerifyConfig => {
    activeConfig =
      deps.readConfig === undefined
        ? readVerifyConfig(ctx)
        : deps.readConfig(ctx?.cwd ?? "", ctx?.isProjectTrusted() ?? false);
    return activeConfig;
  };
  registerVerifySettings(api, deps);
  const probeFile = deps.probeFile ?? probeFileOnDisk;
  const now = deps.now ?? ((): number => Date.now());
  const surveyToolchain = deps.surveyToolchain ?? readSurveyToolchain;
  const runCommand: CommandRunner =
    deps.runCommand ??
    (async (command, args, cwd, timeoutMs) => {
      try {
        const result = await api.exec(command, args, { cwd, timeout: timeoutMs });
        return { exitCode: result.code, output: `${result.stdout}\n${result.stderr}`.trim() };
      } catch (error) {
        // Extension execution rejects when the binary can't be spawned; surface as 127.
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
      const timeoutMs = activeConfig.gateTimeoutMs;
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
        const result = await api.exec("git", args, { cwd, timeout: GIT_STAT_TIMEOUT_MS });
        return result.code === 0 ? result.stdout : "";
      } catch {
        return "";
      }
    });

  // Default dirty snapshot: a READ-ONLY `git status --porcelain` (tracked files
  // only) naming what was already modified before this session. Any failure
  // yields [], so a non-repo never falsely attributes changes to the agent.
  const dirtySnapshot: DirtySnapshotProvider =
    deps.dirtySnapshot ??
    (async (root) => {
      try {
        const result = await api.exec(
          "git",
          ["-C", root, "status", "--porcelain", "--untracked-files=no"],
          { cwd: root, timeout: GIT_STAT_TIMEOUT_MS },
        );
        return result.code === 0 ? parsePorcelainPaths(result.stdout) : [];
      } catch {
        return [];
      }
    });

  const ledger = new VerifyLedger();
  const baseline = new BaselineStore();
  let baselineHydrated = false;
  // Pre-existing dirty files per gate root, frozen at first need.
  const preExistingByRoot = new Map<string, string[]>();
  // Test-command harnesses already reported as broken/absent, so we report once.
  const reportedHarness = new Set<string>();
  // Wall-clock of the most recent edit, for the debounce quiet window.
  let lastEditMs = 0;
  const knownByFile = new Map<string, Set<string>>();
  // Raw bash commands run this session, so the formatter suggestion can tell
  // "already ran" from "never ran" (commandKind() has no "format" kind).
  const ranBashCommands = new Set<string>();
  // Rate limiter is (re)built lazily so a live config change to rateLimitMs takes effect.
  let limiterWindow = readConfig(undefined).rateLimitMs;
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
    api.sendMessage(
      { customType, content, display: true, details: undefined },
      force ? { triggerTurn: true } : undefined,
    );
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
      const run = await runGate(gate, root, timeoutMs, runCommand);
      recordGate(ledger, run, root, sessionCwd);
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
    // Scope the `--stat` to the agent's OWN files only; a repo-wide diff would
    // surface pre-existing dirty files as if the agent had changed them.
    const statSummary =
      files.length > 0
        ? await gitStat(
            files.map((f) => absPath(f, sessionCwd)),
            root,
          )
        : "";
    const preExisting = await preExistingDirtyFor(root, sessionCwd);
    const remedy = buildRemedyHint(run.findings, run.output, files);
    return buildIncidentBrief({
      exitCode: run.exitCode,
      failure: failureDetail(run),
      filesSinceGreen: files,
      statSummary,
      ...(preExisting.length > 0 ? { preExistingDirty: preExisting } : {}),
      ...(remedy !== undefined ? { remedy } : {}),
    });
  };

  /**
   * The message for a red gate run: the full incident brief for a NEW failure
   * signature, or a single line for one seen before. Persisted per gate root
   * so a resumed session dedups too.
   */
  const redMessage = async (run: GateRun, root: string, sessionCwd: string): Promise<string> => {
    const detail = failureDetail(run);
    const signature = failureSignature(detail);
    if (baseline.has(root, signature)) {
      const cause = baseline.cause(root, signature) ?? shortCause(detail);
      return `gate still red — pre-existing (${cause}), unchanged`;
    }
    const cause = shortCause(detail);
    baseline.record(root, signature, cause);
    api.appendEntry(BASELINE_ENTRY, { root, signature, cause });
    return redBrief(run, root, sessionCwd);
  };

  /**
   * Files already dirty under `root` before this session, computed once and
   * frozen: the current `git status` minus the agent's own attributed edits, so
   * a file the agent touched is never counted as pre-existing.
   */
  const preExistingDirtyFor = async (root: string, sessionCwd: string): Promise<string[]> => {
    const cached = preExistingByRoot.get(root);
    if (cached !== undefined) return cached;
    const dirty = await dirtySnapshot(root);
    const agentRel = new Set(
      ledger
        .filesSinceGreen()
        .filter((f) => fileInRoot(f, root, sessionCwd))
        .map((f) => relative(root, absPath(f, sessionCwd))),
    );
    const preExisting = dirty.filter((f) => !agentRel.has(f)).toSorted();
    preExistingByRoot.set(root, preExisting);
    return preExisting;
  };

  /** Emit a one-time startup diagnostic for each broken/absent test harness. */
  const noteBrokenHarness = (
    results: ReadonlyArray<{ root: string; run: GateRun }>,
    sessionCwd: string,
  ): void => {
    for (const { root, run } of results) {
      for (const broken of run.brokenTests) {
        const key = `${root}::${broken.label}`;
        if (reportedHarness.has(key)) continue;
        reportedHarness.add(key);
        const where = whereLabel(root, sessionCwd);
        const what =
          broken.classification === "no-tests"
            ? "found no tests to run"
            : "crashed in setup with 0 tests collected (broken harness)";
        inject(
          HARNESS_TYPE,
          `verify: \`${broken.label}\`${where} ${what} - excluded from the gate verdict; fix the harness to re-enable it, genuine test failures still gate`,
          false,
        );
      }
    }
  };

  // --- tool_result: feed the ledger + diagnostics-on-edit -----------
  api.on("tool_result", async (event, ctx) => {
    const config = readConfig(ctx);

    if (event.toolName === "bash") {
      const command = typeof event.input["command"] === "string" ? event.input["command"] : "";
      if (command !== "") {
        ledger.recordCommand(command, bashExitCode(event.details));
        ranBashCommands.add(command.trim());
      }
      return undefined;
    }

    if (event.isError) return undefined; // a failed edit changed nothing

    // Diagnostics baseline: the first time a file is opened via `read`, capture
    // its CURRENT diagnostics as "known", so a later edit reports only the
    // errors it introduced, not pre-existing ones. Seeded once per file.
    if (event.toolName === "read") {
      const path = typeof event.input["path"] === "string" ? event.input["path"] : "";
      if (config.diagnosticsOnEdit && path !== "" && !knownByFile.has(absPath(path, ctx.cwd))) {
        await seedBaseline(path, ctx.cwd, ctx.isProjectTrusted(), diagnostics, knownByFile);
      }
      return undefined;
    }

    const files = changedFiles(event.toolName, event.input, event.details);
    const isMutation =
      files.length > 0 || (event.toolName === "ast_edit" && event.input["op"] === "apply");
    if (!isMutation) return undefined;

    if (files.length > 0) ledger.recordChange(files);
    else ledger.markDirty();
    lastEditMs = now(); // stamp the edit for the mid-work debounce window

    if (!config.diagnosticsOnEdit || files.length === 0) return undefined;

    const appended = await diagnoseChanged(
      files,
      ctx.cwd,
      ctx.isProjectTrusted(),
      diagnostics,
      knownByFile,
    );
    if (appended === undefined) return undefined;
    return { content: [...event.content, { type: "text" as const, text: appended }] };
  });

  // --- turn_end: green-lie / done-gate / test-on-nonzero / receipt ---
  api.on("turn_end", async (event, ctx) => {
    const config = readConfig(ctx);
    const nowMs = now();
    const night = isNight(new Date(nowMs), config.night);
    const rate = limiterFor(config.rateLimitMs);
    const text = assistantText(event.message);
    const claim = assertsSuccess(text);
    const dirty = ledger.isDirty();

    // Rehydrate the pre-existing-failure baseline from persisted session entries
    // once, so a resumed session keeps its dedup memory.
    if (!baselineHydrated) {
      hydrateBaseline(baseline, readSessionEntries(ctx));
      baselineHydrated = true;
    }

    // Citation-validity check: flag any `file:line` the model cited that no
    // longer points at a real line. A soft nudge, never a block; runs before
    // the claim cascade so it fires independent of whether a claim was made.
    // Resolution tries the cwd, each known gate root, and a basename match in
    // the changed files, so a sub-repo file cited bare is not falsely missing.
    if (config.citations && dirty && !night) {
      const changed = ledger.filesSinceGreen();
      const roots = distinctGateRoots(changed, ctx.cwd, findRoot);
      const changedAbs = changed.map((f) => absPath(f, ctx.cwd));
      const problems = checkCitations(extractCitations(text), ctx.cwd, probeFile, {
        roots,
        changedFiles: changedAbs,
      });
      if (problems.length > 0 && rate.allow("citation", nowMs)) {
        inject(CITATION_TYPE, buildCitationNudge(problems), false);
      }
    }

    if (claim && dirty && config.doneGate) {
      // Root the gate at each touched sub-repo, not just the session cwd, and
      // run every distinct root's gate in its own directory.
      const roots = distinctGateRoots(ledger.filesSinceGreen(), ctx.cwd, findRoot);
      const results = await runRootGates(roots, ctx.cwd, config.gateTimeoutMs);
      noteBrokenHarness(results, ctx.cwd);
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
              `done-gate: your done-claim followed unverified edits — the gate${where} was re-run and FAILED. Fix before claiming done.\n${await redMessage(red.run, red.root, ctx.cwd)}`,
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
      // Debounce: while edits are still landing (quiet window not yet elapsed),
      // coalesce rather than gate mid-refactor on an intentional broken state.
      // A done-claim always forces a run via the done-gate above.
      if (config.debounceMs > 0 && nowMs - lastEditMs < config.debounceMs) return;
      // Rate-limit the RUN (not just the injection): the gate fires at most once
      // per window while the agent edits, so it never runs on every turn.
      if (!rate.allow("test-run", nowMs)) return;
      const roots = distinctGateRoots(ledger.filesSinceGreen(), ctx.cwd, findRoot);
      const results = await runRootGates(roots, ctx.cwd, config.gateTimeoutMs);
      noteBrokenHarness(results, ctx.cwd);
      const red = results.find((r) => !r.run.toolingAbsent && r.run.exitCode !== 0);
      if (red !== undefined) {
        const where = whereLabel(red.root, ctx.cwd);
        inject(
          TEST_TYPE,
          `verification: the gate${where} failed after your changes — re-run and fix.\n${await redMessage(red.run, red.root, ctx.cwd)}`,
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
        // Formatter suggestion: only when sypi-survey detected one for the
        // touched repo and it has not already run this session.
        const suggestion = suggestFormatter(
          snapshot.filesChanged,
          ctx.cwd,
          ranBashCommands,
          surveyToolchain,
        );
        const body =
          suggestion === undefined
            ? buildReceipt(snapshot)
            : `${buildReceipt(snapshot)}\n${suggestion}`;
        inject(RECEIPT_TYPE, body, false);
      }
    }
  });

  function fireTripwire(rate: RateLimiter, nowMs: number): void {
    // Don't accuse when the agent verifiably re-ran the equivalent command green
    // since the last edit; a later red from our own gate run must not fire.
    const kind = ledger.lastGateKind();
    if (kind !== undefined && ledger.agentReRanGreenSinceEdit(kind)) return;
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
export default function (api: ExtensionAPI): void {
  registerVerify(api);
}
