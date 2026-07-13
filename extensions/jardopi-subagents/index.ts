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
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CAVEMAN_ULTRA, projectDir, projectOverrideDir, stateDir } from "../../core/index.ts";
import { type AgentDef, loadAgentDefs } from "./agentdefs.ts";
import { type AgentHandle, AgentManager, type AgentRecord, renderPill } from "./manager.ts";

export interface SubagentWiring {
  loadDefs: (cwd: string) => Map<string, AgentDef>;
  /** Build a manager for `cwd`; `onPill` writes the footer pill via the LIVE ctx. */
  managerFor: (cwd: string, onPill: (text: string | undefined) => void) => AgentManager;
}

function gitRunner(args: readonly string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { cwd }, (error) => (error ? reject(error) : resolve()));
  });
}

/** Launch a real subagent child in its worktree, prompt fed on stdin. */
function launchChild(record: AgentRecord, def: AgentDef): AgentHandle {
  const command = process.env["JARDOPI_SUBAGENT_CMD"] ?? "pi";
  const prompt = `${CAVEMAN_ULTRA}\n\n${def.prompt}`.trim();
  const child = spawn(command, [], {
    cwd: record.worktree,
    stdio: ["pipe", "ignore", "ignore"],
    env: {
      ...process.env,
      JARDOPI_AGENT_PERMISSIONS: def.permissions ?? "",
      JARDOPI_AGENT_TOOLS: (def.tools ?? []).join(","),
      ...(def.model !== undefined ? { JARDOPI_AGENT_MODEL: def.model } : {}),
    },
  });
  child.stdin?.write(`${prompt}\n\n${record.task}\n`);
  child.stdin?.end();
  const wait = new Promise<{ ok: boolean }>((resolve) => {
    child.on("exit", (code) => resolve({ ok: code === 0 }));
    child.on("error", () => resolve({ ok: false }));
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

function projectAgentsDir(cwd: string): string | undefined {
  const override = projectOverrideDir(cwd);
  return override === undefined ? undefined : join(override, "agents");
}

const realWiring: SubagentWiring = {
  loadDefs: (cwd) => loadAgentDefs(stateDir("agents"), projectAgentsDir(cwd)),
  managerFor: (cwd, onPill) =>
    new AgentManager({
      repoRoot: cwd,
      worktreeRoot: join(projectDir("subagents", cwd), "worktrees"),
      git: gitRunner,
      launch: launchChild,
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
    const created = wiring.managerFor(ctx.cwd, setPill);
    managers.set(ctx.cwd, created);
    return created;
  };

  // Refresh the live ctx on (re)start so the pill targets the current session.
  pi.on("session_start", async (_event, ctx): Promise<void> => {
    liveCtx = ctx;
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
      const record = await manager.spawn(def, params.task);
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
}

export default function (pi: ExtensionAPI): void {
  registerSubagents(pi, realWiring);
}
