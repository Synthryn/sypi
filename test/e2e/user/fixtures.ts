/**
 * test/e2e/user/fixtures — the project glue that stands a real pi session up
 * against the {@link TerminalSession} driver.
 *
 * This is the only file in the tier that knows jardopi's on-disk layout, and it
 * knows it as plain paths and JSON — it imports NO project code, so the
 * driver/mock kit stays extraction-clean while the seeding stays here.
 *
 * A session runs entirely inside a throwaway `PI_CODING_AGENT_DIR`: the repo's
 * `core/`, `node_modules/` and the requested extensions are symlinked in (so
 * `../../core/index.ts` and npm deps resolve from the linked extension path),
 * jardopi state + profile are pre-seeded (so first-run reconcile is silent), a
 * `models.json` points the model at the mock server (or a real provider for the
 * gated Tier-C spec), and the project cwd is a separate temp dir. Teardown kills
 * every spawned session (SIGKILL fallback) and removes both temp trees.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TerminalSession } from "./driver.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..", "..");
const PI_CLI = join(
  REPO_ROOT,
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "dist",
  "cli.js",
);
const ARTIFACTS_DIR = join(HERE, ".artifacts");

/** Minimal task frontmatter — the fields `parseTask` requires plus optionals. */
export interface TaskSeed {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly priority?: string;
  readonly dependsOn?: readonly string[];
}

export interface ProfileSeed {
  readonly name: string;
  readonly model: string;
  /** Extra profile fields (e.g. per-extension config blocks). */
  readonly extra?: Readonly<Record<string, unknown>>;
}

export interface SeedOptions {
  /** Extension directory names under `extensions/` to symlink into the agent dir. */
  readonly extensions: readonly string[];
  /** The `models.json` document (see {@link mockModels}/{@link openrouterModels}). */
  readonly models: unknown;
  readonly profile: ProfileSeed;
  /** Task files to write into the project cwd's `tasks/` dir. */
  readonly tasks?: readonly TaskSeed[];
}

export interface AgentEnv {
  readonly agentDir: string;
  readonly projectDir: string;
  cleanup(): void;
}

export interface PiSessionOptions {
  readonly model: string;
  /** Set for the mock tier (blocks network + suppresses the update banner). */
  readonly offline?: boolean;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly cols?: number;
  readonly rows?: number;
  readonly spawnTimeoutMs?: number;
}

const liveSessions = new Set<TerminalSession>();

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

/**
 * A `models.json` document for the gated Tier-C real-model spec: one cheap
 * OpenRouter model with `maxTokens` clamped hard. The key is read from the
 * environment at request time by pi (`$OPENROUTER_API_KEY`) — never seeded here.
 */
export function openrouterModels(modelId: string, maxTokens: number): unknown {
  return {
    providers: {
      openrouter: {
        baseUrl: "https://openrouter.ai/api/v1",
        api: "openai-completions",
        apiKey: "$OPENROUTER_API_KEY",
        models: [
          {
            id: modelId,
            name: "Tier-C Real",
            reasoning: false,
            input: ["text"],
            contextWindow: 128000,
            maxTokens,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
        ],
      },
    },
  };
}

/** Whether the Tier-C real-model spec may run (never reads the key's value). */
export function hasOpenRouterKey(): boolean {
  const key = process.env["OPENROUTER_API_KEY"];
  return typeof key === "string" && key.length > 0;
}

function taskMarkdown(task: TaskSeed): string {
  const lines = [
    "---",
    `id: ${task.id}`,
    `title: ${JSON.stringify(task.title)}`,
    `status: ${task.status}`,
    "assignee: null",
    `priority: ${task.priority ?? "null"}`,
    "tags: []",
    task.dependsOn && task.dependsOn.length > 0
      ? `depends_on:\n${task.dependsOn.map((d) => `  - ${d}`).join("\n")}`
      : "depends_on: []",
    "created_at: 2026-01-01",
    "updated_at: 2026-01-01",
    "---",
    "",
    "## Goal",
    "Seed task for the e2e user tier.",
    "",
  ];
  return lines.join("\n");
}

/** Build a throwaway agent dir + project cwd, seeded and symlinked, ready to spawn. */
export function seedAgentDir(options: SeedOptions): AgentEnv {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-e2e-agent-"));
  const projectDir = mkdtempSync(join(tmpdir(), "pi-e2e-proj-"));

  // Resolve `../../core/index.ts` and npm deps from each linked extension path.
  symlinkSync(join(REPO_ROOT, "core"), join(agentDir, "core"));
  symlinkSync(join(REPO_ROOT, "node_modules"), join(agentDir, "node_modules"));

  const extDir = join(agentDir, "extensions");
  mkdirSync(extDir);
  for (const name of options.extensions) {
    symlinkSync(join(REPO_ROOT, "extensions", name), join(extDir, name));
  }

  writeFileSync(join(agentDir, "models.json"), `${JSON.stringify(options.models, null, 2)}\n`);

  const jardopiDir = join(agentDir, "jardopi");
  mkdirSync(join(jardopiDir, "profiles"), { recursive: true });
  writeFileSync(
    join(jardopiDir, "state.json"),
    `${JSON.stringify({ activeProfile: options.profile.name }, null, 2)}\n`,
  );
  writeFileSync(
    join(jardopiDir, "profiles", `${options.profile.name}.json`),
    `${JSON.stringify(
      { name: options.profile.name, model: options.profile.model, ...options.profile.extra },
      null,
      2,
    )}\n`,
  );

  if (options.tasks && options.tasks.length > 0) {
    const tasksDir = join(projectDir, "tasks");
    mkdirSync(tasksDir);
    for (const task of options.tasks) {
      writeFileSync(join(tasksDir, `${task.id}.md`), taskMarkdown(task));
    }
  }

  return {
    agentDir,
    projectDir,
    cleanup(): void {
      rmSync(agentDir, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    },
  };
}

/** Spawn a real pi session against a seeded agent env, tracked for teardown. */
export async function startPiSession(
  env: AgentEnv,
  options: PiSessionOptions,
): Promise<TerminalSession> {
  const childEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") childEnv[key] = value;
  }
  childEnv["PI_CODING_AGENT_DIR"] = env.agentDir;
  childEnv["PI_CODING_AGENT"] = "true";
  childEnv["PI_SKIP_VERSION_CHECK"] = "1";
  childEnv["TERM"] = "xterm-256color";
  if (options.offline === true) childEnv["PI_OFFLINE"] = "1";
  for (const [key, value] of Object.entries(options.extraEnv ?? {})) childEnv[key] = value;

  const session = await TerminalSession.start({
    command: process.execPath,
    args: [PI_CLI, "--model", options.model, "--no-session"],
    cwd: env.projectDir,
    env: childEnv,
    ...(options.cols !== undefined ? { cols: options.cols } : {}),
    ...(options.rows !== undefined ? { rows: options.rows } : {}),
    spawnTimeoutMs: options.spawnTimeoutMs ?? 25_000,
  });
  liveSessions.add(session);
  return session;
}

/** Dispose one tracked session (kill + SIGKILL fallback). */
export async function stopPiSession(session: TerminalSession): Promise<void> {
  await session.dispose();
  liveSessions.delete(session);
}

/** Kill every session still alive — the orphan-pty backstop for teardown. */
export async function killAllSessions(): Promise<void> {
  const pending = [...liveSessions].map((session) => session.dispose());
  liveSessions.clear();
  await Promise.all(pending);
}

/** Write a failing session's final screen + raw byte log to the gitignored dir. */
export function writeArtifacts(name: string, session: TerminalSession): void {
  mkdirSync(ARTIFACTS_DIR, { recursive: true });
  const safe = name.replace(/[^a-zA-Z0-9._-]/g, "_");
  writeFileSync(join(ARTIFACTS_DIR, `${safe}.screen.txt`), session.screen());
  writeFileSync(join(ARTIFACTS_DIR, `${safe}.bytes.txt`), session.bytes());
}
