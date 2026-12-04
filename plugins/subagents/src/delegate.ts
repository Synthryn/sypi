import { parseAnswer, schemaProblem, validate } from "./schema.ts";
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
  /** Shared and per-task context, already joined into the entries `child.start` takes. */
  readonly context: readonly string[];
  readonly model?: string;
  readonly effort?: string;
  readonly outputSchema?: Record<string, unknown>;
  /** Start without awaiting: the host delivers the result to the session when the child ends. */
  readonly background: boolean;
  /** Start without awaiting, and keep running after this turn ends; the host delivers the result later. */
  readonly detached?: boolean;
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

const MAX_CONTEXT = 16384;
const optionalText = (value: unknown, name: string): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_CONTEXT)
    throw new Error(`${name} must be a text of 1 to ${MAX_CONTEXT} characters.`);
  return value;
};

/** The answer schema arrives as JSON text, since a tool input cannot hold a free-form object. */
const parseSchema = (value: unknown): Record<string, unknown> | undefined => {
  if (value === undefined) return undefined;
  let schema: unknown;
  try {
    schema = typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    throw new Error("outputSchema must be JSON text of a JSON Schema.");
  }
  const problem = schemaProblem(schema);
  if (problem) throw new Error(`outputSchema: ${problem}.`);
  return schema as Record<string, unknown>;
};

/** `defaults` are the call's top-level fields; a task's own field replaces them. */
const oneTask = (value: unknown, defaults: Record<string, unknown>): Task => {
  const item = (value ?? {}) as Record<string, unknown>;
  if (typeof item["role"] !== "string" || typeof item["task"] !== "string")
    throw new Error("Each task needs a role and a task text.");
  const pick = (name: string) => item[name] ?? defaults[name];
  const context = [
    optionalText(defaults["context"], "context"),
    optionalText(item["context"], "context"),
  ];
  const schema = parseSchema(pick("outputSchema"));
  const model = optionalText(pick("model"), "model");
  const effort = optionalText(pick("effort"), "effort");
  return {
    role: item["role"],
    task: item["task"],
    isolate: item["isolate"] === true || defaults["isolate"] === true,
    context: context.filter((entry): entry is string => entry !== undefined),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(schema === undefined ? {} : { outputSchema: schema }),
    background: pick("background") === true,
    detached: pick("detached") === true,
  };
};

/** One `{role, task}` or a `tasks` list; each may ask for its own worktree, context, model and answer schema. */
export function parseTasks(input: Record<string, unknown>): Task[] {
  const list = input["tasks"];
  if (list === undefined) return [oneTask(input, {})];
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_TASKS)
    throw new Error(`tasks takes 1 to ${MAX_TASKS} entries.`);
  if (input["role"] !== undefined || input["task"] !== undefined)
    throw new Error("Give either role and task, or tasks, not both.");
  return list.map((item) => oneTask(item, input));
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
  const { spawn } = offered;
  const models = spawn?.models ?? [];
  const disclosure = `Effective limits: ${JSON.stringify(offered.effectiveLimits)}. ${GUIDANCE}${
    models.length === 0
      ? ""
      : ` Approved models for model/effort: ${models.map((entry) => `${entry.model} (${entry.efforts.join(", ") || "no effort choice"})`).join("; ")}.`
  }`;
  const unknown = tasks.filter((task) => !offered.roles.some((role) => role.roleId === task.role));
  if (offered.roles.length === 0)
    return `No subagent roles are configured for this profile, so nothing can be delegated. Add roles in the profile file (see the subagents README, Configuration), or turn the subagents package off and on to get the default roles. ${disclosure}`;
  if (unknown.length > 0)
    return `Role not offered: ${[...new Set(unknown.map((task) => task.role))].join(", ")}. Offered roles: ${offered.roles.map((role) => role.roleId).join(", ")}. ${disclosure}`;
  if (tasks.some((task) => task.detached)) {
    if (spawn === undefined || spawn.maxDetached === undefined || spawn.maxDetached === 0)
      return `Detached agents are turned off (subagents.maxDetached is 0); run without detached. ${disclosure}`;
    if (tasks.some((task) => task.isolate || task.outputSchema || task.background))
      return `detached cannot be combined with isolate, outputSchema or background: those need the result while this call runs, or end with the turn. ${disclosure}`;
    if (spawn.detached + tasks.filter((task) => task.detached).length > spawn.maxDetached)
      return `Only ${Math.max(0, spawn.maxDetached - spawn.detached)} more detached agent(s) fit now (subagents.maxDetached is ${spawn.maxDetached}); wait for one to finish or run fewer. ${disclosure}`;
  }
  if (tasks.some((task) => task.background)) {
    if (spawn !== undefined && spawn.maxBackground === 0)
      return `Background agents are turned off (subagents.maxBackground is 0); run without background. ${disclosure}`;
    if (tasks.some((task) => task.isolate || task.outputSchema))
      return `background cannot be combined with isolate or outputSchema: both need the result while this call runs. ${disclosure}`;
  }
  const single =
    tasks.length === 1 && !tasks[0]?.isolate && !tasks[0]?.background && !tasks[0]?.detached;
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
  const start = async (
    task: Task,
    role: (typeof offered.roles)[number],
    key: string,
    text: string,
  ) =>
    expectChildSnapshot(
      await host.effect(occurrenceId, {
        kind: "child.start",
        parentRunId,
        expectedContextRevision: offered.contextRevision,
        delegationKey: key,
        roleId: role.roleId,
        expectedRoleBindingRevision: role.revision,
        task: text,
        context: [...task.context],
        ...(task.isolate ? { isolation: "worktree" as const } : {}),
        ...(task.model === undefined ? {} : { model: task.model }),
        ...(task.effort === undefined ? {} : { effort: task.effort }),
        ...(task.background ? { background: true as const } : {}),
        ...(task.detached ? { detached: true as const } : {}),
      }),
    );
  const runOne = async (index: number, task: Task): Promise<string> => {
    const role = offered.roles.find((candidate) => candidate.roleId === task.role);
    if (!role) throw new Error("Role not offered");
    const header = `[${index + 1}/${tasks.length} ${role.label}`;
    const key = tasks.length === 1 ? invocationId : `${invocationId}:${index}`;
    const structured = task.outputSchema !== undefined && spawn?.structured !== false;
    const ask = structured
      ? `${task.task}\n\nAnswer with only one JSON value, no prose, matching this JSON Schema:\n${JSON.stringify(task.outputSchema)}`
      : task.task;
    const started = await start(task, role, key, ask);
    const runId = started.child.execution.runId;
    if (task.detached) {
      report(`${role.label} started detached`);
      return `${header}: started detached; child id ${runId}. It keeps working after this turn; its result arrives as a message when it finishes. Message it with agent-message, collect it with agent-collect.]`;
    }
    if (task.background) {
      report(`${role.label} started in the background`);
      return `${header}: started in the background; child id ${runId}. Its result arrives as a message when it finishes; carry on meanwhile.]`;
    }
    let child = await settle(host, occurrenceId, parentRunId, runId);
    let outcome = child.outcome ?? child.lifecycle;
    let answer = `[Untrusted child result]\n${child.result?.text ?? "No result"}`;
    if (structured && task.outputSchema !== undefined) {
      const check = (text: string | undefined) => {
        const parsed = parseAnswer(text ?? "");
        if ("error" in parsed) return { problems: [parsed.error] };
        const problems = validate(task.outputSchema as Record<string, unknown>, parsed.value);
        return problems.length === 0 ? { value: parsed.value } : { problems };
      };
      let verdict =
        outcome === "completed"
          ? check(child.result?.text)
          : { problems: [`the child ${outcome}`] };
      if (outcome === "completed" && "problems" in verdict) {
        // One retry, a fresh child that is told what was wrong with the first answer.
        const again = await start(
          task,
          role,
          `${key}:retry`,
          `${ask}\n\nA previous answer was rejected: ${verdict.problems.slice(0, 8).join("; ")}. Answer again with only valid JSON.`,
        );
        child = await settle(host, occurrenceId, parentRunId, again.child.execution.runId);
        outcome = child.outcome ?? child.lifecycle;
        verdict =
          outcome === "completed"
            ? check(child.result?.text)
            : { problems: [`the retry ${outcome}`] };
      }
      answer =
        "value" in verdict
          ? `[Validated structured result]\n${JSON.stringify(verdict.value)}`
          : `Structured answer invalid after one retry (${verdict.problems.slice(0, 8).join("; ")}).\n[Untrusted child result]\n${child.result?.text ?? "No result"}`;
    }
    report(`${role.label} ${outcome}`);
    if (single) return `${role.label}: ${outcome}; ${disclosure}\n${answer}`;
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
      if (spawn?.ovnfs === true && spawn.isolation === "git-worktree")
        isolated +=
          "\nThe ovnfs tool is installed: the person can set subagents.isolationBackend to copy-on-write for faster copies that also work outside git.";
    }
    return `${header}: ${outcome}]\n${answer}${isolated}`;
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

/** A child's state in one line for the model: its id, role, outcome and, once it ended, its clipped untrusted result. */
function describeChild(child: ChildWorkSnapshot, result: boolean): string {
  const id = child.child.execution.runId;
  const state = child.lifecycle === "terminal" ? (child.outcome ?? "ended") : child.lifecycle;
  const head = `[${child.role.label} ${id}: ${state}]`;
  if (!result || child.lifecycle !== "terminal") return head;
  return `${head}\n[Untrusted child result]\n${clipTruncated(child.result?.text ?? "No result", RESULT_PREVIEW)}`;
}
const RESULT_PREVIEW = 6000;

/** Reads the host's answer to `child.message`: how it was delivered and the child's state. */
function expectDelivery(value: unknown): {
  delivery: "queued" | "revived";
  child: ChildWorkSnapshot;
} {
  if (isRecord(value) && (value["delivery"] === "queued" || value["delivery"] === "revived"))
    return { delivery: value["delivery"], child: expectChildSnapshot(value["snapshot"]) };
  throw new TypeError("The host answered child.message with an unexpected value");
}

/** A follow-up for one agent: a working one reads it next; a finished or stopped one is revived with it. */
export async function messageAgent(
  host: DelegateHost,
  occurrenceId: string,
  scope: PluginHostScope,
  agent: string,
  text: string,
): Promise<string> {
  const sent = expectDelivery(
    await host.effect(occurrenceId, {
      kind: "child.message",
      parentRunId: scope.runId,
      childRunId: agent,
      text,
    }),
  );
  return sent.delivery === "queued"
    ? `Message queued for ${sent.child.role.label} ${agent}; it reads it as its next input. Collect its result with agent-collect.`
    : `${sent.child.role.label} ${agent} had finished, so it was revived with your message (as ${sent.child.child.execution.runId}) and works detached from its saved transcript. Its result arrives as a message; or collect it with agent-collect.`;
}

/** Resumes a finished or stopped agent from its saved transcript, optionally with a message. */
export async function reviveAgent(
  host: DelegateHost,
  occurrenceId: string,
  scope: PluginHostScope,
  agent: string,
  text: string | undefined,
): Promise<string> {
  const child = expectChildSnapshot(
    await host.effect(occurrenceId, {
      kind: "child.revive",
      parentRunId: scope.runId,
      childRunId: agent,
      ...(text === undefined ? {} : { text }),
    }),
  );
  return `${child.role.label} ${agent} was revived from its saved transcript as ${child.child.execution.runId}, on its original role and grants, and works detached. Its result arrives as a message; or collect it with agent-collect.`;
}

/**
 * The state of the named agents, each with its result once finished. With `wait`, waits for every
 * one first (a long wait is repeated a bounded number of times, then reported as still working).
 */
export async function collectAgents(
  host: DelegateHost,
  occurrenceId: string,
  scope: PluginHostScope,
  agents: readonly string[],
  wait: boolean,
): Promise<string> {
  if (agents.length === 0)
    return "No agents named; pass the child ids a delegate-tool call reported.";
  const parts = await Promise.all(
    agents.map(async (agent) => {
      try {
        const child = wait
          ? await settle(host, occurrenceId, scope.runId, agent)
          : expectChildSnapshot(
              await host.effect(occurrenceId, {
                kind: "child.status",
                parentRunId: scope.runId,
                childRunId: agent,
              }),
            );
        return describeChild(child, true);
      } catch (error) {
        return `[${agent}: unavailable] ${String(error instanceof Error ? error.message : error).slice(0, 300)}`;
      }
    }),
  );
  return parts.join("\n\n");
}
