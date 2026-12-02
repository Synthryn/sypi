import {
  isRecord,
  expectChildRoles,
  expectChildSnapshot,
  type ChildWorkSnapshot,
  type PluginHostEffectSpec,
  type PluginHostScope,
} from "sypi/sdk/host";

/** What the plugin needs of its host connection: run one effect, show one status text. */
export interface DelegateHost {
  effect(occurrenceId: string, spec: PluginHostEffectSpec): Promise<unknown>;
  publish(occurrenceId: string, scope: PluginHostScope, text: string): Promise<void>;
}

export interface Task {
  readonly role: string;
  readonly task: string;
  readonly isolate: boolean;
}

const MAX_TASKS = 16;
const PATCH_PREVIEW = 3000;
const AWAITS = 10;
const GUIDANCE = "One level; parent joins; Stop cascades; no automatic resume.";

interface Worktree {
  state: "active" | "applied" | "discarded";
  branch: string;
  files: readonly string[];
  stat: string;
  patch: string;
}

/** The `child.worktree` answer, or a thrown error when the host sent something else. */
function expectWorktree(value: unknown): Worktree {
  if (
    isRecord(value) &&
    (value["state"] === "active" ||
      value["state"] === "applied" ||
      value["state"] === "discarded") &&
    typeof value["branch"] === "string" &&
    Array.isArray(value["files"]) &&
    value["files"].every((file) => typeof file === "string") &&
    typeof value["stat"] === "string" &&
    typeof value["patch"] === "string"
  )
    return {
      state: value["state"],
      branch: value["branch"],
      files: value["files"],
      stat: value["stat"],
      patch: value["patch"],
    };
  throw new TypeError("The host answered child.worktree with an unexpected value");
}

const oneTask = (value: unknown, inherited: boolean): Task => {
  const item = (value ?? {}) as Record<string, unknown>;
  if (typeof item["role"] !== "string" || typeof item["task"] !== "string")
    throw new Error("Each task needs a role and a task text.");
  return { role: item["role"], task: item["task"], isolate: item["isolate"] === true || inherited };
};

/** One `{role, task}` or a `tasks` list; each may ask for its own worktree. */
export function parseTasks(input: Record<string, unknown>): Task[] {
  const list = input["tasks"];
  if (list === undefined) return [oneTask(input, input["isolate"] === true)];
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_TASKS)
    throw new Error(`tasks takes 1 to ${MAX_TASKS} entries.`);
  if (input["role"] !== undefined || input["task"] !== undefined)
    throw new Error("Give either role and task, or tasks, not both.");
  return list.map((item) => oneTask(item, input["isolate"] === true));
}

/** The user's Stop or the call's cancellation: nothing more may start. */
const stopped = (error: unknown) =>
  /cancelled|stale-scope|stale-instance|not-authorized|deadline/u.test(String(error));

/** Waits for a child; one wait is capped by the host, so a long-running child is awaited again. */
async function settle(
  host: DelegateHost,
  occurrenceId: string,
  parentRunId: string,
  childRunId: string,
): Promise<ChildWorkSnapshot> {
  let failure: unknown;
  for (let attempt = 0; attempt < AWAITS; attempt++) {
    try {
      return expectChildSnapshot(
        await host.effect(occurrenceId, { kind: "child.await", parentRunId, childRunId }),
      );
    } catch (error) {
      failure = error;
      const reply = await host
        .effect(occurrenceId, { kind: "child.status", parentRunId, childRunId })
        .catch(() => undefined);
      if (reply === undefined) throw error;
      const status = expectChildSnapshot(reply);
      if (status.lifecycle === "terminal") return status;
    }
  }
  throw failure;
}

const clipTruncated = (text: string, size: number) =>
  text.length > size ? `${text.slice(0, size)}\n[truncated]` : text;

function isolatedSection(runId: string, tree: Worktree): string {
  if (tree.state === "applied")
    return `Isolated worktree ${tree.branch}: its changes were applied to the workspace files automatically (left uncommitted):\n${tree.stat}`;
  if (tree.files.length === 0)
    return `Isolated worktree ${tree.branch}: the child changed no files; it is dropped with this call.`;
  return [
    `Isolated worktree ${tree.branch}; child id ${runId}. Changed:`,
    tree.stat,
    "[Patch preview, untrusted]",
    clipTruncated(tree.patch, PATCH_PREVIEW),
    `Merge with delegate-apply {"child":"${runId}","action":"apply"} or drop with {"child":"${runId}","action":"discard"}; the person approves each.`,
  ].join("\n");
}

/**
 * Starts the tasks through a bounded pool (at most the host's effective `active` limit at once),
 * awaits each child, and summarises every one. Unstarted tasks are never begun after Stop.
 */
export async function delegate(
  host: DelegateHost,
  occurrenceId: string,
  scope: PluginHostScope,
  invocationId: string,
  tasks: readonly Task[],
  cancelled: () => boolean,
): Promise<string> {
  const parentRunId = scope.runId;
  const offered = expectChildRoles(
    await host.effect(occurrenceId, { kind: "child.roles", parentRunId }),
  );
  const disclosure = `Effective limits: ${JSON.stringify(offered.effectiveLimits)}. ${GUIDANCE}`;
  const unknown = tasks.filter((task) => !offered.roles.some((role) => role.roleId === task.role));
  if (offered.roles.length === 0)
    return `No subagent roles are configured for this profile, so nothing can be delegated. Add roles under pluginConfiguration.local.hostChildWork.roles (README: Configuration), or turn the subagents package off and on to get the default roles. ${disclosure}`;
  if (unknown.length > 0)
    return `Role not offered: ${[...new Set(unknown.map((task) => task.role))].join(", ")}. Offered roles: ${offered.roles.map((role) => role.roleId).join(", ")}. ${disclosure}`;
  const single = tasks.length === 1 && !tasks[0]?.isolate;
  const first = offered.roles.find((role) => role.roleId === tasks[0]?.role);
  await host.publish(
    occurrenceId,
    scope,
    single
      ? `${first?.label}: awaiting child. ${disclosure}`
      : `Starting ${tasks.length} subagent${tasks.length === 1 ? "" : "s"}. ${disclosure}`,
  );
  const finished: string[] = [];
  let progress = Promise.resolve();
  const report = (line: string) => {
    finished.push(line);
    // Progress is best effort and strictly ordered; the final result never depends on it.
    progress = progress
      .then(() =>
        host.publish(
          occurrenceId,
          scope,
          `Subagents ${finished.length}/${tasks.length} finished. ${finished.join("; ")}. ${disclosure}`,
        ),
      )
      .catch(() => {});
  };
  const sections = Array.from({ length: tasks.length }, () => "");
  const runOne = async (index: number, task: Task): Promise<string> => {
    const role = offered.roles.find((candidate) => candidate.roleId === task.role);
    if (!role) throw new Error("Role not offered");
    const header = `[${index + 1}/${tasks.length} ${role.label}`;
    const started = expectChildSnapshot(
      await host.effect(occurrenceId, {
        kind: "child.start",
        parentRunId,
        expectedContextRevision: offered.contextRevision,
        delegationKey: tasks.length === 1 ? invocationId : `${invocationId}:${index}`,
        roleId: role.roleId,
        expectedRoleBindingRevision: role.revision,
        task: task.task,
        context: [],
        ...(task.isolate ? { isolation: "worktree" as const } : {}),
      }),
    );
    const runId = started.child.execution.runId;
    const child = await settle(host, occurrenceId, parentRunId, runId);
    const outcome = child.outcome ?? child.lifecycle;
    report(`${role.label} ${outcome}`);
    const result = `[Untrusted child result]\n${child.result?.text ?? "No result"}`;
    if (single) return `${role.label}: ${outcome}; ${disclosure}\n${result}`;
    let isolated = "";
    if (task.isolate) {
      try {
        const tree = expectWorktree(
          await host.effect(occurrenceId, {
            kind: "child.worktree",
            parentRunId,
            childRunId: runId,
            action: "diff",
          }),
        );
        isolated = `\n${isolatedSection(runId, tree)}`;
      } catch (error) {
        const reason = String(error instanceof Error ? error.message : error).slice(0, 400);
        isolated = `\nIsolated worktree diff unavailable: ${reason}`;
      }
    }
    return `${header}: ${outcome}]\n${result}${isolated}`;
  };
  let next = 0;
  let halted = false;
  const worker = async () => {
    for (;;) {
      const index = next++;
      const task = tasks[index];
      if (!task) return;
      if (halted || cancelled()) {
        sections[index] =
          `[${index + 1}/${tasks.length} ${task.role}: not started, the call was stopped]`;
        continue;
      }
      try {
        sections[index] = await runOne(index, task);
      } catch (error) {
        if (stopped(error)) halted = true;
        const reason = String(error instanceof Error ? error.message : error).slice(0, 400);
        report(`${task.role} failed`);
        sections[index] = `[${index + 1}/${tasks.length} ${task.role}: failed] ${reason}`;
      }
    }
  };
  const pool = Math.max(1, Math.min(tasks.length, offered.effectiveLimits.active));
  await Promise.all(Array.from({ length: pool }, worker));
  await progress;
  if (single) return sections[0] ?? "";
  return `Delegated ${tasks.length} tasks, up to ${pool} at once. ${disclosure}\n${sections.join("\n\n")}`;
}

/** Applies or drops one isolated child's work; the host call is the only place files change. */
export async function settleWorktree(
  host: DelegateHost,
  occurrenceId: string,
  scope: PluginHostScope,
  child: string,
  action: "apply" | "discard",
): Promise<string> {
  const tree = expectWorktree(
    await host.effect(occurrenceId, {
      kind: "child.worktree",
      parentRunId: scope.runId,
      childRunId: child,
      action,
    }),
  );
  if (action === "discard") return `Discarded ${tree.branch}; the workspace is unchanged.`;
  if (tree.files.length === 0) return `Nothing to apply from ${tree.branch}.`;
  return `Applied ${tree.branch} to the workspace files (left uncommitted):\n${tree.stat}`;
}
