/** Default package runtime for the extension-free `agent` tool. */
import { join } from "node:path";
import type { ExtensionContext } from "./extensions/types.ts";
import { AgentManager } from "./subagent-manager.ts";
import {
  activeSubagentRouting,
  createSubagentCooldownRegistry,
  createSubagentQuirkRegistry,
  loadAllSubagentDefinitions,
  noteSubagentExhaustion,
  renderSubagentRecord,
  resolveSubagentDefinition,
  subagentStatusText,
  SUBAGENT_ASK_NO_PARENT,
  waitForSubagentSettle,
} from "./subagent-host-policy.ts";
import { readSubagentAuthMap } from "./subagent-auth-policy.ts";
import {
  resolveSubagentProfile,
  type SubagentAgentRecord,
  type SubagentUsageReporter,
} from "./subagent-facade.ts";
import { launchChild } from "./subagent-child.ts";
import { collisionReport, renderCollisionReport } from "./subagent-tasks.ts";

import {
  mergeSubagentWorktree,
  pruneSubagentWorktree,
  runSubagentGit,
  subagentWorktreeToken,
} from "./subagent-worktree.ts";
import {
  createSubagentToolAdapter,
  type SubagentToolAdapter,
  type SubagentToolDetails,
  type SubagentToolResult,
} from "./tools/subagent.ts";
import { projectStateDir } from "./state-paths.ts";
import { normalizeSubagentSettings, type SubagentSettings } from "./subagent-settings.ts";

const noUsage: SubagentUsageReporter = { begin: () => ({ observe: () => {}, end: () => {} }) };

type ScopedSettingsReader = (name: string) => Readonly<Record<string, unknown>> | undefined;

function isScopedSettingsReader(value: unknown): value is ScopedSettingsReader {
  return typeof value === "function";
}

function ok(text: string, details: SubagentToolDetails): SubagentToolResult {
  return { content: [{ type: "text", text }], details };
}

function fail(text: string): SubagentToolResult {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

function key(ctx: ExtensionContext): string {
  return `${ctx.cwd}\u0000${ctx.isProjectTrusted() ? "trusted" : "untrusted"}`;
}

function summary(record: SubagentAgentRecord): Promise<string> {
  const words = record.task.trim().split(/\s+/u).slice(0, 4).join(" ");
  return Promise.resolve(words === "" ? "working" : `working: ${words}`);
}

function settingsFor(ctx: ExtensionContext): SubagentSettings {
  const reader: unknown = Reflect.get(ctx, "readScopedSettings");
  return normalizeSubagentSettings(
    isScopedSettingsReader(reader) ? reader("subagents") : undefined,
  );
}

/**
 * Create the package's actual child-manager adapter for an extension-free
 * session. Interactive roster editing and monitor presentation intentionally
 * remain the normal interactive host's responsibility.
 */
export function createDefaultSubagentToolAdapter(): SubagentToolAdapter {
  const managers = new Map<string, AgentManager>();
  const quirks = createSubagentQuirkRegistry();
  const cooldowns = createSubagentCooldownRegistry();
  const managerFor = (ctx: ExtensionContext): AgentManager => {
    const existing = managers.get(key(ctx));
    if (existing !== undefined) return existing;
    const trusted = ctx.isProjectTrusted();
    const defs = loadAllSubagentDefinitions(ctx.cwd, trusted);
    const settings = (): SubagentSettings => settingsFor(ctx);
    const manager = new AgentManager({
      repoRoot: ctx.cwd,
      worktreeRoot: join(projectStateDir("subagents", ctx.cwd), "worktrees"),
      git: runSubagentGit,
      launch: (record, definition, onTail, onControl) => {
        const profile = resolveSubagentProfile(ctx.cwd, trusted);
        const handle = launchChild(
          record,
          definition,
          noUsage,
          onTail,
          onControl,
          profile.name,
          defs,
          profile,
          ctx.profileIdentity,
        );
        void handle.wait.then(
          (outcome) => noteSubagentExhaustion(cooldowns, definition, outcome),
          (error: unknown) => {
            // A wait rejection (not just a failed outcome) can still carry a
            // rate-limit signal in its message — check it too, else the
            // provider's cooldown never engages.
            const result = error instanceof Error ? error.message : String(error);
            noteSubagentExhaustion(cooldowns, definition, { ok: false, result });
          },
        );
        return handle;
      },
      summarize: summary,
      now: () => Date.now(),
      idFor: (ordinal) => `agent-${ordinal + 1}`,
      token: subagentWorktreeToken,
      mergeWorktree: async (record) => await mergeSubagentWorktree(record, ctx.cwd),
      pruneWorktree: async (record) => await pruneSubagentWorktree(record, ctx.cwd),
      onChange: () => {},
      maxConcurrent: () => settings().maxConcurrent,
      shutdownWaitMs: () => settings().shutdownWaitMs,
      preserveCancelledWorktrees: () => settings().preserveCancelledWorktrees,
      activityTailLines: () => settings().activityTailLines,
    });
    managers.set(key(ctx), manager);
    return manager;
  };
  return createSubagentToolAdapter({
    transactions: {
      run: async (_name, execute, signal) => await execute(signal ?? new AbortController().signal),
    },
    async execute(params, ctx, signal): Promise<SubagentToolResult> {
      if (params.op === "ping") return fail("op:ping requires a live parent channel");
      if (params.op === "ask") return ok(SUBAGENT_ASK_NO_PARENT, { op: "ask" });
      const manager = managerFor(ctx);
      const settings = settingsFor(ctx);
      if (params.op === "list") {
        const records = manager.list();
        return ok(
          records.length === 0 ? "no active agents" : records.map(renderSubagentRecord).join("\n"),
          { op: "list", count: records.length },
        );
      }
      if (params.op === "collisions") {
        const report = collisionReport(ctx.cwd, params.tickets);
        return ok(renderCollisionReport(report), { op: "collisions", count: report.scopes.length });
      }
      if (params.op === "status") {
        if (params.id === undefined || params.id === "") return fail("op:status requires an id");
        const record = manager.status(params.id);
        return record === undefined
          ? fail(`no agent ${params.id}`)
          : ok(subagentStatusText(record), { op: "status", id: record.id });
      }
      if (params.op === "wait") {
        if (params.id === undefined || params.id === "") return fail("op:wait requires an id");
        const timeout =
          params.timeoutS !== undefined && Number.isFinite(params.timeoutS) && params.timeoutS > 0
            ? Math.min(params.timeoutS * 1_000, settings.waitTimeoutMs)
            : settings.waitTimeoutMs;
        const record = await waitForSubagentSettle(manager, params.id, timeout, signal);
        return record === undefined
          ? fail(`no agent ${params.id}`)
          : ok(subagentStatusText(record), { op: "wait", id: record.id });
      }
      if (params.op === "cancel") {
        if (params.id === undefined || params.id === "") return fail("op:cancel requires an id");
        const record = manager.status(params.id);
        if (record === undefined) return fail(`no agent ${params.id} — nothing to cancel`);
        manager.cancel(params.id);
        return ok(`cancelling ${params.id} (${record.name})`, { op: "cancel", id: record.id });
      }
      if (params.op === "send") {
        if (params.id === undefined || params.id === "") return fail("op:send requires an id");
        const message = params.message?.trim() ?? "";
        if (message === "") return fail("op:send requires a message");
        return manager.post(params.id, message)
          ? ok(`sent to ${params.id}`, { op: "send", id: params.id })
          : fail(`no live agent ${params.id}`);
      }
      if (params.op === "merge") {
        if (params.id === undefined || params.id === "") return fail("op:merge requires an id");
        const result = await manager.merge(params.id);
        return result.ok
          ? ok(result.noop === true ? "nothing to merge" : `merged ${params.id}`, {
              op: "merge",
              id: params.id,
            })
          : fail(result.reason ?? "op:merge failed");
      }
      const name = params.name?.trim() ?? "";
      const task = params.task?.trim() ?? "";
      if (name === "" || task === "") return fail("op:spawn requires name and task");
      const trusted = ctx.isProjectTrusted();
      const definition = loadAllSubagentDefinitions(ctx.cwd, trusted).get(name);
      if (definition === undefined) return fail(`no agent def "${name}"`);
      const resolved = resolveSubagentDefinition(definition, {
        auth: readSubagentAuthMap(),
        routing: activeSubagentRouting(ctx.cwd, trusted),
        sessionProvider: ctx.model?.provider ?? "",
        quirks,
        cooldowns,
      });
      if (typeof resolved === "string") return fail(resolved);
      const record = await manager.spawn(resolved, task, {
        worktree: params.worktree ?? settings.defaultWorktree,
        ...(params.ticket === undefined ? {} : { ticket: params.ticket }),
      });
      return ok(`spawned ${record.id} (${record.name})`, { op: "spawn", id: record.id });
    },
  });
}
