/**
 * test/bench/harness/fixtures provides the project glue that stands a real SyPi
 * session up against the {@link TerminalSession} driver.
 *
 * This is the only file in the harness that knows sypi's on-disk layout, and
 * it knows the layout as plain paths and JSON. It imports NO project code, so the
 * driver/mock kit stays extraction-clean while the seeding stays here.
 *
 * A session runs entirely inside a throwaway `SYPI_CODING_AGENT_DIR`: the
 * repo's `node_modules/` and the requested extensions are symlinked in (so npm
 * deps resolve from the linked extension path), sypi state + profile are
 * pre-seeded (so first-run reconcile is silent), a `models.json` points the
 * model at the mock server, and the project cwd is a separate temp dir.
 * Teardown kills every spawned session (SIGKILL fallback) and removes both
 * temp trees.
 *
 * Trimmed to what the bench tier (`test/bench`) actually calls. It omits task
 * seeding, artifact dumping, and the real-model `models.json` builder. Live
 * bench harnesses drive the compiled binary directly (see `../harnesses.ts`),
 * they don't need a custom provider pointed at a seeded config.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TerminalSession } from "./driver.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..", "..");
const SYPI_CLI = join(REPO_ROOT, "packages", "coding-agent", "dist", "cli.js");
const EXTENSION_TIERS = ["core", "optional"] as const;

export interface ProfileSeed {
  readonly name: string;
  readonly model: string;
}

export interface SeedOptions {
  /** Bundled extension directory names to symlink into the agent dir. */
  readonly extensions: readonly string[];
  /** The `models.json` document (see {@link mockModels}). */
  readonly models: unknown;
  readonly profile: ProfileSeed;
  /**
   * Mark first-run setup complete so a seeded agent boots to the model prompt.
   * Defaults to true. Pristine first-run scenarios (onboarding entry, cancel
   * pending) pass false so the onboarding gate still shows setup.
   */
  readonly firstRunReceipt?: boolean;
}

export interface AgentEnv {
  readonly agentDir: string;
  readonly projectDir: string;
  cleanup(): void;
}

export interface SypiSessionOptions {
  readonly model: string;
  /** Set for the mock tier (blocks network + suppresses the update banner). */
  readonly offline?: boolean;
}

const liveSessions = new Set<TerminalSession>();

const INHERITED_ENVIRONMENT_KEYS = [
  "LANG",
  "LC_ALL",
  "PATH",
  "SystemRoot",
  "ComSpec",
  "TEMP",
  "TMP",
  "TMPDIR",
] as const;

/** Build child environment without exposing credentials from the test runner. */
export function sypiSessionEnvironment(
  agentDir: string,
  offline: boolean,
  environment: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const childEnv: Record<string, string> = {};
  for (const key of INHERITED_ENVIRONMENT_KEYS) {
    const value = environment[key];
    if (typeof value === "string") childEnv[key] = value;
  }
  childEnv["SYPI_CODING_AGENT_DIR"] = agentDir;
  childEnv["SYPI_CODING_AGENT"] = "true";
  childEnv["TERM"] = "xterm-256color";
  if (offline) childEnv["SYPI_OFFLINE"] = "1";
  return childEnv;
}

/** A `models.json` document pointing a provider at the local mock server. */
export function mockModels(baseUrl: string): unknown {
  return {
    providers: {
      mock: {
        baseUrl,
        api: "anthropic-messages",
        apiKey: "mock-key",
        models: [
          {
            id: "mock-model",
            // Reasoning-capable so the /effort picker offers a full navigable
            // level set (off · minimal · low · medium · high · …), not a single row.
            name: "Mock",
            reasoning: true,
            input: ["text"],
            contextWindow: 200000,
            maxTokens: 1024,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
        ],
      },
    },
  };
}

/** Build a throwaway agent dir + project cwd, seeded and symlinked, ready to spawn. */
export function seedAgentDir(options: SeedOptions): AgentEnv {
  const agentDir = mkdtempSync(join(tmpdir(), "sypi-bench-agent-"));
  const projectDir = mkdtempSync(join(tmpdir(), "sypi-bench-proj-"));

  // Resolve npm deps from each linked extension path.
  symlinkSync(join(REPO_ROOT, "node_modules"), join(agentDir, "node_modules"));

  const extDir = join(agentDir, "extensions");
  mkdirSync(extDir);
  for (const name of options.extensions) {
    // A dangling link would seed an agent that silently loads no extension, so
    // an unresolvable name fails the seed instead.
    const source = EXTENSION_TIERS.map((tier) =>
      join(REPO_ROOT, "packages", "extensions", tier, name),
    ).find((candidate) => existsSync(candidate));
    if (source === undefined) throw new Error(`no bundled extension named ${name}`);
    symlinkSync(source, join(extDir, name));
  }

  writeFileSync(join(agentDir, "models.json"), `${JSON.stringify(options.models, null, 2)}\n`);

  // A seeded agent is a ready one: mark first-run setup complete so the
  // mandatory onboarding gate defers and the session boots to the model prompt.
  // Pristine first-run scenarios opt out so onboarding still runs.
  if (options.firstRunReceipt !== false) {
    writeFileSync(
      join(agentDir, "settings.json"),
      `${JSON.stringify(
        {
          firstRun: {
            completedAt: 1,
            sceneRevision: 1,
            outcome: "completed",
            answers: { theme: "dark", shareAnalytics: false },
          },
        },
        null,
        2,
      )}\n`,
    );
  }

  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  mkdirSync(join(agentDir, "profiles", options.profile.name), { recursive: true });
  writeFileSync(
    join(agentDir, "state.json"),
    `${JSON.stringify({ activeProfile: options.profile.name }, null, 2)}\n`,
  );
  writeFileSync(
    join(agentDir, "profiles", `${options.profile.name}.json`),
    `${JSON.stringify({ name: options.profile.name, model: options.profile.model }, null, 2)}\n`,
  );
  writeFileSync(
    join(agentDir, "profiles", options.profile.name, "models.json"),
    `${JSON.stringify(options.models, null, 2)}\n`,
  );

  return {
    agentDir,
    projectDir,
    cleanup(): void {
      rmSync(agentDir, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    },
  };
}

/** Spawn a real SyPi session against a seeded agent env, tracked for teardown. */
export async function startSypiSession(
  env: AgentEnv,
  options: SypiSessionOptions,
): Promise<TerminalSession> {
  const session = await TerminalSession.start({
    command: process.execPath,
    args: [SYPI_CLI, "--model", options.model, "--no-session"],
    cwd: env.projectDir,
    env: sypiSessionEnvironment(env.agentDir, options.offline === true),
    spawnTimeoutMs: 25_000,
  });
  liveSessions.add(session);
  return session;
}

/** Kill every session still alive — the orphan-pty backstop for teardown. */
export async function killAllSessions(): Promise<void> {
  const pending = [...liveSessions].map((session) => session.dispose());
  liveSessions.clear();
  await Promise.all(pending);
}
