/**
 * test/bench/harnesses — the pluggable set of agent CLIs under benchmark.
 *
 * Every harness is driven through the SAME pty rig (`./harness/driver.ts` —
 * binary-agnostic: spawn any command at a fixed geometry, drive keystrokes,
 * read the grid, time events). A harness only has to
 * say (a) whether it is available on this machine (a `which` + env gate — most
 * are absent in CI and skip gracefully), (b) how to stand up its fixture and
 * spawn its session, and (c) three screen predicates the runner times against:
 * `ready` (booted, prompt accepting input), `firstResponse` (model began
 * replying), `done` (task complete). The runner (`runner.ts`) owns all timing;
 * harnesses own only setup + predicates.
 *
 * Two tiers:
 *   - `jardopi-mock` (mode "mock") — the self-vs-self baseline. Reuses the
 *     bench-owned `harness/fixtures.ts` glue: a throwaway agent dir, jardopi
 *     seeded, model pointed at the local mock server (`harness/mock-model.ts`).
 *     No network, no key, deterministic. This is what runs in the gate.
 *   - live harnesses (mode "live") — real Pi (via OpenRouter), opencode, Claude
 *     Code. Each gated by a binary `which`-check and/or an env key; skipped with
 *     a reason when absent. Their ready/done predicates are provisional until run
 *     against the real binary (documented in README) — they exist so the matrix
 *     is ready to extend, not a claim they are calibrated. The `pi` harness's
 *     model is parameterized via `BENCH_MODEL` (default: real OpenRouter
 *     DeepSeek v4 Flash), so the live run exercises a fixed, known model rather
 *     than whatever profile happens to be active on the machine.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TerminalSession } from "./harness/driver.ts";
import { TerminalSession as Session } from "./harness/driver.ts";
import { startMockModel } from "./harness/mock-model.ts";
import { mockModels, seedAgentDir, startPiSession, type AgentEnv } from "./harness/fixtures.ts";
import { type BenchTask, FIXTURE_CONTENT, FIXTURE_FILE } from "./tasks.ts";

export type Predicate = (screen: string) => boolean;

/** Cost/token figures scraped from a harness's own UI, when it surfaces them. */
export interface BenchMetrics {
  readonly tokens?: number;
  readonly cost?: number;
}

/** A prepared, not-yet-spawned run: the runner times `spawn()` then polls. */
export interface PreparedRun {
  /** Spawn the child in the pty; the runner times this call (→ time-to-first-byte). */
  spawn(): Promise<TerminalSession>;
  /** Session has booted and is accepting input. */
  readonly ready: Predicate;
  /** Deliver the task prompt (typically type + Enter). */
  submit(session: TerminalSession, prompt: string): void;
  /** The model has begun replying (first paint of a response). */
  readonly firstResponse: Predicate;
  /** The task is complete (the done sentinel is on screen). */
  readonly done: Predicate;
  /** Scrape tokens/cost off the settled screen, if the UI shows them. */
  extract(screen: string): BenchMetrics;
  /** Tear down the fixture (mock server, temp dirs). */
  cleanup(): Promise<void>;
}

export type HarnessMode = "mock" | "live";

export interface BenchHarness {
  readonly name: string;
  readonly mode: HarnessMode;
  /** Availability on this machine: a `which`-check + env gate. */
  available(): { readonly ok: boolean; readonly reason?: string };
  prepare(task: BenchTask): Promise<PreparedRun>;
}

/** True when `binary` resolves on PATH (the graceful skip-if-absent gate). */
function hasBinary(binary: string): boolean {
  const probe = spawnSync("which", [binary], { stdio: "ignore" });
  return probe.status === 0;
}

/**
 * Best-effort scrape of a `$1.234` cost token and a `12.3k`/`1234 tokens` count
 * from the settled screen. Returns `undefined` fields when the harness does not
 * surface them — honest absence, never a fabricated zero.
 */
function scrapeMetrics(screen: string): BenchMetrics {
  const out: { tokens?: number; cost?: number } = {};
  const cost = screen.match(/\$(\d+(?:\.\d+)?)/u);
  if (cost?.[1] !== undefined) out.cost = Number(cost[1]);
  const ktok = screen.match(/(\d+(?:\.\d+)?)k\s*(?:tok|token)/iu);
  const ntok = screen.match(/(\d+)\s*(?:tok|token)/iu);
  if (ktok?.[1] !== undefined) out.tokens = Math.round(Number(ktok[1]) * 1000);
  else if (ntok?.[1] !== undefined) out.tokens = Number(ntok[1]);
  return out;
}

// ---------------------------------------------------------------------------
// jardopi-mock — the deterministic self-vs-self baseline (runs in the gate).
// ---------------------------------------------------------------------------

export const jardopiMockHarness: BenchHarness = {
  name: "jardopi-mock",
  mode: "mock",
  available() {
    // Uses the repo's bundled pi via node — always available in-repo.
    return { ok: true };
  },
  async prepare(task: BenchTask): Promise<PreparedRun> {
    // The mock returns a canned reply whose last line is the task's done marker,
    // so the same on-screen predicate the real model satisfies is satisfied here.
    const mock = await startMockModel(() => ({
      text: `bench reply\n${task.doneMarker}`,
      stopReason: "end_turn",
    }));
    const env: AgentEnv = seedAgentDir({
      extensions: ["jardopi-effort"],
      models: mockModels(mock.url),
      profile: { name: "personal", model: "mock/mock-model" },
    });
    // Seed the shared repo fixture into the project cwd (for the read-file task).
    writeFileSync(join(env.projectDir, FIXTURE_FILE), FIXTURE_CONTENT);

    return {
      spawn: () => startPiSession(env, { model: "mock/mock-model", offline: true }),
      ready: (screen) => screen.includes("mock-model"),
      submit: (session, prompt) => session.run(prompt),
      // The mock streams its whole reply in one burst, so first-response and done
      // coincide (there is no model think-time to measure) — honest for a baseline.
      firstResponse: (screen) => screen.includes(task.doneMarker),
      done: (screen) => screen.includes(task.doneMarker),
      extract: scrapeMetrics,
      cleanup: async () => {
        await mock.close();
        env.cleanup();
      },
    };
  },
};

// ---------------------------------------------------------------------------
// Live harnesses — real binaries, gated + skipped when absent. Predicates are
// PROVISIONAL until calibrated against the running binary (see README).
// ---------------------------------------------------------------------------

interface ExternalCliConfig {
  readonly name: string;
  readonly binary: string;
  readonly args?: readonly string[];
  /** Env var required for the binary to reach a model (skip if unset). */
  readonly requiresEnv?: string;
  /** Env var whose value, if set, is passed to the binary as `--model <value>` (T-370). */
  readonly modelEnv?: string;
  /** Model ref used when `modelEnv` is set but empty in the environment. */
  readonly defaultModel?: string;
  /** Provisional: text proving the TUI has booted and is accepting input. */
  readonly readyText?: string;
  readonly cols?: number;
  readonly rows?: number;
}

/** A live harness for any external agent CLI driven interactively in a temp repo. */
function externalCliHarness(config: ExternalCliConfig): BenchHarness {
  return {
    name: config.name,
    mode: "live",
    available() {
      if (!hasBinary(config.binary)) {
        return { ok: false, reason: `binary '${config.binary}' not on PATH` };
      }
      if (config.requiresEnv !== undefined) {
        const v = process.env[config.requiresEnv];
        if (v === undefined || v.length === 0) {
          return { ok: false, reason: `env ${config.requiresEnv} not set` };
        }
      }
      return { ok: true };
    },
    async prepare(task: BenchTask): Promise<PreparedRun> {
      const repo = mkdtempSync(join(tmpdir(), `bench-${config.name}-`));
      writeFileSync(join(repo, FIXTURE_FILE), FIXTURE_CONTENT);
      const env: Record<string, string> = {};
      for (const [k, val] of Object.entries(process.env)) {
        if (typeof val === "string") env[k] = val;
      }
      env["TERM"] = "xterm-256color";

      // Model is parameterized via `modelEnv` (falling back to `defaultModel`)
      // so a live run exercises a fixed, known model rather than whatever
      // profile happens to be active on the machine (T-370).
      const modelArgs: string[] = [];
      if (config.modelEnv !== undefined) {
        const model = process.env[config.modelEnv] ?? config.defaultModel;
        if (model !== undefined) modelArgs.push("--model", model);
      }

      return {
        spawn: () =>
          Session.start({
            command: config.binary,
            args: [...(config.args ?? []), ...modelArgs],
            cwd: repo,
            env,
            ...(config.cols !== undefined ? { cols: config.cols } : {}),
            ...(config.rows !== undefined ? { rows: config.rows } : {}),
            spawnTimeoutMs: 30_000,
          }),
        // Provisional ready: a named banner if given, else any first paint.
        ready: (screen) =>
          config.readyText !== undefined
            ? screen.includes(config.readyText)
            : screen.trim().length > 0,
        submit: (session, prompt) => session.run(prompt),
        firstResponse: (screen) => screen.includes(task.doneMarker),
        done: (screen) => screen.includes(task.doneMarker),
        extract: scrapeMetrics,
        cleanup: async () => {
          rmSync(repo, { recursive: true, force: true });
          await Promise.resolve();
        },
      };
    },
  };
}

/**
 * Real Pi through OpenRouter — same rig, real model. Gated on the key. Model is
 * `BENCH_MODEL` (default: OpenRouter DeepSeek v4 Flash, the same
 * `provider/vendor/model` ref jardopi-subagents' work preset routes to).
 */
export const piLiveHarness: BenchHarness = externalCliHarness({
  name: "pi",
  binary: "pi",
  modelEnv: "BENCH_MODEL",
  defaultModel: "openrouter/deepseek/deepseek-v4-flash",
  requiresEnv: "OPENROUTER_API_KEY",
});

export const opencodeHarness: BenchHarness = externalCliHarness({
  name: "opencode",
  binary: "opencode",
});

export const claudeHarness: BenchHarness = externalCliHarness({
  name: "claude",
  binary: "claude",
});

/** The full roster. The runner filters by mode + availability. */
export const HARNESSES: readonly BenchHarness[] = [
  jardopiMockHarness,
  piLiveHarness,
  opencodeHarness,
  claudeHarness,
];
