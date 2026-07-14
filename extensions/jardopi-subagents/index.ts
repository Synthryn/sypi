/**
 * jardopi-subagents — Claude-Code-style background subagents (PLAN ext #22).
 *
 * ONE `agent` tool (op: spawn|list|status) + a `/agents` command. Each spawn
 * runs a subagent as a background child process in an isolated git worktree
 * (parallel edits never collide), tracked by a manager that drives a footer pill
 * (`◇ N` running, `◆` needs approval) via ctx.ui.setStatus. Subagents inherit
 * the base caveman-ultra prompt (L4) and their def's permission ruleset + tool
 * allow-list (core/perm-client). All state lives under `~/.pi/agent/jardopi/`
 * (L3). Every side effect is injected, so the lifecycle is tested without real
 * processes; the real launch/fork paths are exercised at runtime.
 */
import { execFile, spawn } from "node:child_process";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { activeProfile, CAVEMAN_ULTRA, projectDir } from "../../core/index.ts";
import {
  type AgentDef,
  type AgentDefDiagnostic,
  loadAgentDefsFromDirs,
  projectAgentsDir,
  userAgentsDir,
} from "./agentdefs.ts";
import { createQuirkRegistry, readAuthMap } from "./auth.ts";
import { type AgentHandle, AgentManager, type AgentRecord, renderPill } from "./manager.ts";
import {
  activeRouting,
  confirmModel,
  isModelConfirmed,
  requiresCostConfirmation,
  resolveSpawnDef,
  rosterAgentDefs,
} from "./roster.ts";
import { registerRosterCommand } from "./ui.ts";
import { registerUltracode } from "./ultracode.ts";
import { type ChildAccount, parseUsageLine, UsageAccountant, type UsageReporter } from "./usage.ts";

export interface SubagentWiring {
  loadDefs: (cwd: string) => Map<string, AgentDef>;
  /**
   * Build a manager for `cwd`. `onPill` writes the footer pill via the LIVE ctx;
   * `report` is the shared usage accountant the child launch feeds token deltas
   * into (T-067). Fakes may take fewer params — TS allows the narrower shape.
   */
  managerFor: (
    cwd: string,
    onPill: (text: string | undefined) => void,
    report: UsageReporter,
  ) => AgentManager;
  /** Spawn-time model resolution (auth walk + reviewer rule); string = error. */
  resolveDef?: (def: AgentDef, ctx: ExtensionContext) => AgentDef | string;
  /** Malformed user/project `.md` defs, reported as startup diagnostics. */
  diagnostics?: (cwd: string) => AgentDefDiagnostic[];
}

function gitRunner(args: readonly string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { cwd }, (error) => (error ? reject(error) : resolve()));
  });
}

/**
 * CLI argv carrying the resolved model + effort to the child — Pi's own
 * `--model <provider>/<pattern>` and `--thinking <level>` flags, so the
 * auth-walked resolution actually drives which model the subagent runs.
 */
export function childArgs(def: AgentDef): string[] {
  const args: string[] = [];
  if (def.model !== undefined) args.push("--model", def.model);
  if (def.effort !== undefined) args.push("--thinking", def.effort);
  return args;
}

/**
 * Flags putting the child in JSON event-stream print mode (ephemeral session):
 * `--mode json` makes stdout a stream of session events we parse for per-message
 * usage; piped (non-TTY) stdin still becomes the child's initial prompt, so the
 * stdin prompt delivery is preserved. `--no-session` keeps subagents from
 * polluting the session store.
 */
const JSON_MODE_ARGS = ["--mode", "json", "-p", "--no-session"] as const;

/** Split the child's JSON-mode stdout into lines and feed usage to the account. */
function consumeUsageStream(stdout: Readable, account: ChildAccount): void {
  let buffer = "";
  stdout.setEncoding("utf8");
  stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      const usage = parseUsageLine(line);
      if (usage !== undefined) account.observe(usage);
      newline = buffer.indexOf("\n");
    }
  });
  stdout.on("end", () => {
    const usage = parseUsageLine(buffer);
    if (usage !== undefined) account.observe(usage);
  });
}

/**
 * Launch a real subagent child in its worktree, prompt fed on stdin, running in
 * JSON mode so `report` can account its per-message token usage back to the
 * parent session (T-067). `report` is absent only in low-level tests.
 */
export function launchChild(
  record: AgentRecord,
  def: AgentDef,
  report?: UsageReporter,
): AgentHandle {
  const command = process.env["JARDOPI_SUBAGENT_CMD"] ?? "pi";
  const prompt = `${CAVEMAN_ULTRA}\n\n${def.prompt}`.trim();
  const child = spawn(command, [...JSON_MODE_ARGS, ...childArgs(def)], {
    cwd: record.worktree,
    stdio: ["pipe", "pipe", "ignore"],
    env: {
      ...process.env,
      JARDOPI_AGENT_PERMISSIONS: def.permissions ?? "",
      JARDOPI_AGENT_TOOLS: (def.tools ?? []).join(","),
      ...(def.model !== undefined ? { JARDOPI_AGENT_MODEL: def.model } : {}),
      ...(def.effort !== undefined ? { JARDOPI_AGENT_EFFORT: def.effort } : {}),
    },
  });
  child.stdin?.write(`${prompt}\n\n${record.task}\n`);
  child.stdin?.end();

  const account = report?.begin(def.name, def.model ?? "");
  if (child.stdout !== null) {
    // Always drain stdout: with an account we parse usage; without one we still
    // resume the stream so the child never blocks on stdout backpressure.
    if (account === undefined) child.stdout.resume();
    else consumeUsageStream(child.stdout, account);
  }

  const wait = new Promise<{ ok: boolean }>((resolve) => {
    // `close` (not `exit`) fires after stdout has fully drained, so every usage
    // line is observed before the completion entry is appended.
    child.on("close", (code) => {
      account?.end();
      resolve({ ok: code === 0 });
    });
    child.on("error", () => {
      account?.end();
      resolve({ ok: false });
    });
  });
  return { wait, cancel: () => child.kill() };
}

/**
 * v1 rolling summary: a cheap heuristic from the task. The intended enhancement
 * is a cache-shared fork of the child's context for a true 3-5 word action;
 * kept behind this seam so it can be swapped without touching the manager.
 */
async function heuristicSummary(record: AgentRecord): Promise<string> {
  const words = record.task.trim().split(/\s+/).slice(0, 4).join(" ");
  return words === "" ? "working" : `working: ${words}`;
}

/**
 * The full def roster for a cwd: the 14 built-in roles (repo `agents/*.md` via
 * the active preset), then user (`~/.pi/agent/agents/`) then project
 * (`<cwd>/.pi/agents/`) `.md` overrides — later scopes win on name collision
 * (project > user > repo). Malformed override files are dropped here; the
 * session-start diagnostic surfaces them.
 */
export function loadAllDefs(cwd: string): Map<string, AgentDef> {
  const merged = rosterAgentDefs(cwd);
  const { defs } = loadAgentDefsFromDirs([userAgentsDir(), projectAgentsDir(cwd)]);
  for (const [name, def] of defs) merged.set(name, def);
  return merged;
}

// Session-scoped "authed but engine unavailable" markers (openai/codex#31967,
// GPT-5.6 Luna over ChatGPT OAuth) — distinct from not-authed in the walk.
const quirks = createQuirkRegistry();

const realWiring: SubagentWiring = {
  loadDefs: loadAllDefs,
  diagnostics: (cwd) => loadAgentDefsFromDirs([userAgentsDir(), projectAgentsDir(cwd)]).diagnostics,
  resolveDef: (def, ctx) =>
    resolveSpawnDef(def, {
      auth: readAuthMap(),
      routing: activeRouting(ctx.cwd),
      sessionProvider: ctx.model?.provider ?? "",
      quirks,
    }),
  managerFor: (cwd, onPill, report) =>
    new AgentManager({
      repoRoot: cwd,
      worktreeRoot: join(projectDir("subagents", cwd), "worktrees"),
      git: gitRunner,
      launch: (record, def) => launchChild(record, def, report),
      summarize: heuristicSummary,
      now: () => Date.now(),
      idFor: (ordinal) => `agent-${ordinal + 1}`,
      onChange: (records) => onPill(renderPill(records)),
    }),
};

const parameters = Type.Object({
  op: Type.Union([Type.Literal("spawn"), Type.Literal("list"), Type.Literal("status")], {
    description: "spawn a subagent · list active agents · status of one agent",
  }),
  name: Type.Optional(Type.String({ description: "agent def name (op:spawn)" })),
  task: Type.Optional(Type.String({ description: "what the subagent should do (op:spawn)" })),
  id: Type.Optional(Type.String({ description: "agent id (op:status)" })),
});

interface SubagentDetails {
  op: string;
  id?: string;
  count?: number;
}

function ok(
  text: string,
  details: SubagentDetails,
): {
  content: Array<{ type: "text"; text: string }>;
  details: SubagentDetails;
} {
  return { content: [{ type: "text", text }], details };
}

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

function renderRecord(record: AgentRecord): string {
  return `${record.id}  ${record.name}  [${record.status}]  ${record.summary}`;
}

/** Wire the `agent` tool + `/agents` command using injected seams. */
export function registerSubagents(pi: ExtensionAPI, wiring: SubagentWiring): void {
  const managers = new Map<string, AgentManager>();
  // One accountant per extension load, shared across every cwd's manager (and so
  // every child), so token usage aggregates across concurrent agents and flows
  // back to the parent session via appendEntry — the only channel (L1, T-067).
  const accountant: UsageReporter = new UsageAccountant({
    appendEntry: (type, data) => pi.appendEntry(type, data),
    now: () => Date.now(),
  });
  // The pill writes through whatever ctx is current, never a captured one — a
  // `/reload` (or session switch) invalidates the old ctx, and an agent that
  // finishes after the reload must not write to it. The guard swallows exactly
  // that stale write.
  let liveCtx: ExtensionContext | undefined;
  const setPill = (text: string | undefined): void => {
    try {
      liveCtx?.ui.setStatus("subagents", text);
    } catch {
      // ctx invalidated by a reload/session replacement — drop the stale write.
    }
  };
  const managerFor = (ctx: ExtensionContext): AgentManager => {
    liveCtx = ctx;
    const existing = managers.get(ctx.cwd);
    if (existing !== undefined) return existing;
    const created = wiring.managerFor(ctx.cwd, setPill, accountant);
    managers.set(ctx.cwd, created);
    return created;
  };

  // Refresh the live ctx on (re)start so the pill targets the current session,
  // and surface any malformed agent `.md` as a startup diagnostic (skipped, not
  // fatal — the def just doesn't load).
  pi.on("session_start", async (_event, ctx): Promise<void> => {
    liveCtx = ctx;
    for (const diagnostic of wiring.diagnostics?.(ctx.cwd) ?? []) {
      ctx.ui.notify(
        `subagents: skipped malformed agent def ${diagnostic.file} — ${diagnostic.reason}`,
        "warning",
      );
    }
  });

  pi.registerTool({
    name: "agent",
    label: "Subagent",
    description:
      "Background subagents in isolated git worktrees. op:spawn name+task starts " +
      "one (name is an agent def); op:list shows active agents; op:status id shows " +
      "one agent's state + rolling summary. A footer pill tracks running agents.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const manager = managerFor(ctx);
      if (params.op === "list") {
        const records = manager.list();
        return ok(
          records.length === 0 ? "no active agents" : records.map(renderRecord).join("\n"),
          { op: "list", count: records.length },
        );
      }
      if (params.op === "status") {
        if (params.id === undefined || params.id === "") return fail("op:status requires an id");
        const record = manager.status(params.id);
        if (record === undefined) return fail(`no agent ${params.id}`);
        return ok(renderRecord(record), { op: "status", id: record.id });
      }
      if (params.name === undefined || params.name === "") return fail("op:spawn requires a name");
      if (params.task === undefined || params.task === "") return fail("op:spawn requires a task");
      const defs = wiring.loadDefs(ctx.cwd);
      const def = defs.get(params.name);
      if (def === undefined) {
        const available = [...defs.keys()].join(", ") || "none";
        return fail(`no agent def "${params.name}". Available: ${available}`);
      }
      let spawnDef = def;
      if (wiring.resolveDef !== undefined) {
        const resolved = wiring.resolveDef(def, ctx);
        if (typeof resolved === "string") return fail(resolved);
        spawnDef = resolved;
      }
      // T-059: Fable 5 is API-only (~$10/$50 per 1M) — gate the first spawn
      // behind an explicit user confirmation, persisted per profile.
      if (spawnDef.model !== undefined && requiresCostConfirmation(spawnDef.model)) {
        const profile = activeProfile(ctx.cwd);
        if (!isModelConfirmed(profile, spawnDef.model)) {
          const confirmed = await ctx.ui.confirm(
            "Confirm paid model",
            `${spawnDef.model} is API-only (~$10 in / $50 out per 1M tokens). Spawn anyway?`,
          );
          if (!confirmed) return fail(`spawn cancelled: ${spawnDef.model} not confirmed by user`);
          confirmModel(profile, spawnDef.model);
        }
      }
      const record = await manager.spawn(spawnDef, params.task);
      return ok(`spawned ${record.id} (${record.name}) in ${record.worktree}`, {
        op: "spawn",
        id: record.id,
      });
    },
  });

  pi.registerCommand("agents", {
    description: "List background subagents",
    handler: async (_args, ctx) => {
      const records = managerFor(ctx).list();
      ctx.ui.notify(
        records.length === 0 ? "No active agents" : records.map(renderRecord).join("\n"),
      );
    },
  });

  // T-058: view/edit per-agent model + effort (+ custom models, presets).
  registerRosterCommand(pi);

  // T-079: /ultracode session orchestration toggle (directive injection + reset).
  registerUltracode(pi);
}

export default function (pi: ExtensionAPI): void {
  registerSubagents(pi, realWiring);
}
