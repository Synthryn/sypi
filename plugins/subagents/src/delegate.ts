import { setTimeout as sleep } from "node:timers/promises";
import { parseAnswer, schemaProblem, validate } from "./schema.ts";
import { configuration, type Configuration } from "./config.ts";
import { clipBytes, fitParts, RESULT_BYTES } from "./clip.ts";
import { spawnChoice } from "./overrides.ts";
import { probeCompletion } from "./probe.ts";
import { runAcp } from "./acp.ts";
import {
  isRecord,
  expectChildRoles,
  expectChildSnapshot,
  type ChildRolesResult,
  type ChildWorkSnapshot,
  type PluginHostEffectSpec,
  type PluginHostScope,
  plural,
} from "@synthryn/sypi/sdk/host";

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
  /** Tool names the child should use: a subset of its role's tools, never more. */
  readonly tools?: readonly string[];
  readonly outputSchema?: Record<string, unknown>;
  /** Start without awaiting: the host delivers the result to the session when the child ends. */
  readonly background: boolean;
  /** Start without awaiting, and keep running after this turn ends; the host delivers the result later. */
  readonly detached?: boolean;
  /** Made by grouping `items`: the call is refused when there are more groups than the host's limits hold. */
  readonly grouped?: boolean;
  /** Hold this call's results and return them together; absent follows the `deliver` setting. */
  readonly deliver?: "each" | "together";
  /** Start with the parent's conversation so far; needs the `forkHistory` setting. */
  readonly fork?: boolean;
  /** Run on the person's ACP agent instead of a role child; needs the `acpCommand` setting. */
  readonly backend?: "acp";
}

const MAX_TASKS = 16;
const PATCH_PREVIEW = 3000;
const RESULT_PREVIEW = 6000;
const AWAITS = 10;
/** The host holds 16 waits at once for one instance; a refused one is tried again after this. */
const WAIT_FULL_MS = 500;
const GUIDANCE = "One level; parent joins; Stop cascades; no automatic resume.";
/** Tells every child how to answer; kept short because it rides in every spawn. */
const BRIEF =
  "Subagent brief: do only the task; ask nothing back. Reply with the result first, then paths or evidence; say plainly what you could not do or finish.";

type RoleBinding = ChildRolesResult["roles"][number];
const toolName = (target: RoleBinding["tools"][number]): string =>
  target.kind === "core"
    ? target.id
    : target.kind === "mcp"
      ? `mcp:${target.selectionId}/${target.toolId}`
      : target.reference.registrationId;
/** Requested tools the role does not hold; a spawn may narrow a role, never widen it. */
const widening = (role: RoleBinding | undefined, task: Task): string[] => {
  const held = new Set(role?.tools.map(toolName));
  return (task.tools ?? []).filter((tool) => !held.has(tool));
};
/** The host fixes a child's tools to its role; a narrower request reaches the child as an instruction. */
const narrowing = (role: RoleBinding, task: Task): string[] =>
  task.tools === undefined || task.tools.length >= role.tools.length
    ? []
    : [`Use only these tools: ${task.tools.join(", ") || "none"}.`];
const abortNote = (outcome: string): string =>
  outcome === "interrupted"
    ? " (aborted before it finished; agent-revive resumes it)"
    : outcome === "denied"
      ? " (aborted: a request was denied)"
      : outcome === "failed"
        ? " (aborted by an error)"
        : "";

// Process-local: who spawned whom, revived ids.
const launched = new Map<string, string[]>();
const superseded = new Map<string, string>();
const MAX_REMEMBERED = 2048;
function remember<V>(map: Map<string, V>, key: string, value: V) {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value as string);
}

/** What to do with a finished child's own children that still run, by the `pendingJobs` setting. */
async function pendingJobs(
  host: DelegateHost,
  occurrenceId: string,
  child: ChildWorkSnapshot,
  policy: Configuration["pendingJobs"],
): Promise<string> {
  const childId = child.child.execution.runId;
  const live: ChildWorkSnapshot[] = [];
  for (const id of launched.get(childId) ?? []) {
    const status = await host
      .effect(occurrenceId, { kind: "child.status", parentRunId: childId, childRunId: id })
      .then(expectChildSnapshot)
      .catch(() => undefined);
    if (status !== undefined && status.lifecycle !== "terminal") live.push(status);
  }
  if (live.length === 0) return "";
  const ids = live.map((entry) => entry.child.execution.runId).join(", ");
  if (policy === "wait") {
    await Promise.all(
      live.map((entry) =>
        settle(host, occurrenceId, childId, entry.child.execution.runId).catch(() => undefined),
      ),
    );
    return `The child finished with ${plural(live.length, "background job")} running (${ids}); they were awaited, collect their results with agent-collect.`;
  }
  if (policy === "cancel") {
    await Promise.all(
      live.map((entry) =>
        host
          .effect(occurrenceId, {
            kind: "child.cancel",
            parentRunId: childId,
            childRunId: entry.child.execution.runId,
            expectedVersion: entry.version,
          })
          .catch(() => undefined),
      ),
    );
    return `The child finished with ${plural(live.length, "background job")} still running (${ids}); they were stopped (subagents pendingJobs is cancel).`;
  }
  return `The child finished while ${live.length} background job${live.length === 1 ? " is" : "s are"} still running (${ids}); they keep going. Results arrive on their own; agent-collect reads one.`;
}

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
  const pick = (name: string) => item[name] ?? defaults[name];
  const backend = pick("backend");
  if (backend !== undefined && backend !== "acp") throw new Error("backend can only be acp.");
  if (
    typeof item["task"] !== "string" ||
    (backend === undefined && typeof item["role"] !== "string")
  )
    throw new Error("Each task needs a role and a task text.");
  const deliver = pick("deliver");
  if (deliver !== undefined && deliver !== "each" && deliver !== "together")
    throw new Error("deliver must be each or together.");
  const context = [
    optionalText(defaults["context"], "context"),
    optionalText(item["context"], "context"),
  ];
  const schema = parseSchema(pick("outputSchema"));
  const model = optionalText(pick("model"), "model");
  const effort = optionalText(pick("effort"), "effort");
  const tools = pick("tools");
  if (
    tools !== undefined &&
    !(
      Array.isArray(tools) &&
      tools.length <= 32 &&
      tools.every((tool) => typeof tool === "string" && tool.length > 0 && tool.length <= 256)
    )
  )
    throw new Error("tools must be a list of tool names.");
  return {
    role: typeof item["role"] === "string" ? item["role"] : "acp",
    task: item["task"],
    isolate: item["isolate"] === true || defaults["isolate"] === true,
    context: context.filter((entry): entry is string => entry !== undefined),
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(schema === undefined ? {} : { outputSchema: schema }),
    ...(tools === undefined ? {} : { tools }),
    background: pick("background") === true,
    detached: pick("detached") === true,
    ...(deliver === undefined ? {} : { deliver }),
    ...(pick("fork") === true ? { fork: true } : {}),
    ...(backend === "acp" ? { backend: "acp" as const } : {}),
  };
};

/** One `{role, task}` or a `tasks` list; each may ask for its own worktree, context, model and answer schema. */
export function parseTasks(input: Record<string, unknown>, autoParallel = false): Task[] {
  if (input["items"] !== undefined) {
    if (!autoParallel)
      throw new Error(
        "items needs the subagents autoParallel setting, which is off; use role and task, or tasks.",
      );
    return groupItems(input);
  }
  const list = input["tasks"];
  if (list === undefined) return [oneTask(input, {})];
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_TASKS)
    throw new Error(`tasks takes 1 to ${MAX_TASKS} entries.`);
  if (input["role"] !== undefined || input["task"] !== undefined)
    throw new Error("Give either role and task, or tasks, not both.");
  return list.map((item) => oneTask(item, input));
}

/**
 * `items` (autoParallel on): items that share a file or name an earlier item in `after` stay in one
 * group, run in order by one helper; each other group is its own helper. Shared `context` is the
 * parent's, written once and handed to every group; integrating the answers is the parent's job.
 */
function groupItems(input: Record<string, unknown>): Task[] {
  const items = input["items"];
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_TASKS)
    throw new Error(`items takes 1 to ${MAX_TASKS} entries.`);
  if (input["tasks"] !== undefined || input["task"] !== undefined)
    throw new Error("Give items, or role and task, or tasks; not a mix.");
  const root = items.map((_, index) => index);
  const find = (index: number): number =>
    root[index] === index ? index : (root[index] = find(root[index] as number));
  const join = (a: number, b: number) => void (root[find(b)] = find(a));
  const owner = new Map<string, number>();
  const texts = items.map((item: unknown, index) => {
    const entry = (item ?? {}) as Record<string, unknown>;
    if (typeof entry["task"] !== "string" || entry["task"] === "")
      throw new Error("Each item needs a task text.");
    const files = entry["files"] ?? [];
    const after = entry["after"] ?? [];
    if (
      !Array.isArray(files) ||
      files.length > 64 ||
      !files.every((f) => typeof f === "string" && f !== "")
    )
      throw new Error("files must be a list of paths.");
    if (
      !Array.isArray(after) ||
      !after.every((n) => Number.isSafeInteger(n) && n >= 0 && n < index)
    )
      throw new Error("after lists the positions (from 0) of earlier items this one needs.");
    for (const file of files as string[]) {
      const key = file.replace(/^\.\//u, "").replace(/\/+$/u, "");
      const seen = owner.get(key);
      if (seen === undefined) owner.set(key, index);
      else join(seen, index);
    }
    for (const earlier of after as number[]) join(earlier, index);
    return entry["task"];
  });
  const groups = new Map<number, number[]>();
  texts.forEach((_, index) => groups.set(find(index), [...(groups.get(find(index)) ?? []), index]));
  const { items: _items, ...rest } = input;
  return [...groups.values()].map((members) => ({
    ...oneTask(
      {
        ...rest,
        task:
          members.length === 1
            ? (texts[members[0] as number] as string)
            : `Do these items in order; later ones may build on earlier ones:\n${members.map((m, n) => `${n + 1}. ${texts[m]}`).join("\n")}`,
      },
      {},
    ),
    grouped: true,
  }));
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
      if (/limit-exceeded/u.test(String(error))) {
        // Not a failed try: the child is still running and a slot frees when another wait ends.
        attempt--;
        await sleep(WAIT_FULL_MS);
      }
    }
  }
  throw failure;
}

const clipTruncated = (text: string, size: number) =>
  text.length > size ? `${text.slice(0, size)}\n[truncated]` : text;

function isolatedSection(runId: string, tree: Worktree): string {
  if (tree.state === "applied")
    return `Isolated ${tree.branch}: applied to the workspace files (uncommitted):\n${tree.stat}`;
  if (tree.files.length === 0)
    return `Isolated ${tree.branch}: no files changed; dropped with this call.`;
  return [
    `Isolated ${tree.branch} (child ${runId}) changed:`,
    tree.stat,
    "[Patch preview, untrusted]",
    clipTruncated(tree.patch, PATCH_PREVIEW),
    `delegate-apply {"child":"${runId}","action":"apply"|"discard"}; the person approves each.`,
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
  asked: readonly Task[],
  cancelled: () => boolean,
  settings?: unknown,
): Promise<string> {
  const config = configuration(settings);
  const holding = (task: Task) => (task.deliver ?? config.deliver) === "together";
  // Held results come back in this call's own result, so a held task is awaited, not left to the host's per-child messages.
  const tasks = asked.map((task) =>
    holding(task) && task.background ? { ...task, background: false } : task,
  );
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
  const room = offered.effectiveLimits.active + offered.effectiveLimits.queued;
  if (tasks.some((task) => task.grouped) && tasks.length > room)
    return `The ${tasks.length} independent groups need more helpers than the host allows (active ${offered.effectiveLimits.active} + queued ${offered.effectiveLimits.queued}); merge items or run them yourself. ${disclosure}`;
  const disabled = new Set(config.disabledRoles);
  const usable = offered.roles.filter((role) => !disabled.has(role.roleId));
  const roled = tasks.filter((task) => task.backend !== "acp");
  const unknown = roled.filter((task) => !offered.roles.some((role) => role.roleId === task.role));
  if (offered.roles.length === 0 && roled.length > 0)
    return `No subagent roles are configured for this profile, so nothing can be delegated. Add roles in the profile file (see the subagents README, Configuration), or turn the subagents package off and on to get the default roles. ${disclosure}`;
  if (unknown.length > 0)
    return `Role not offered: ${[...new Set(unknown.map((task) => task.role))].join(", ")}. Offered roles: ${usable.map((role) => role.roleId).join(", ")}. ${disclosure}`;
  const off = roled.filter((task) => disabled.has(task.role));
  if (off.length > 0)
    return `Role disabled in the subagents settings (disabledRoles): ${[...new Set(off.map((task) => task.role))].join(", ")}. Offered roles: ${usable.map((role) => role.roleId).join(", ")}. ${disclosure}`;
  for (const task of roled) {
    const widened = widening(
      offered.roles.find((role) => role.roleId === task.role),
      task,
    );
    if (widened.length > 0)
      return `tools can only narrow the role ${task.role}; not in its tools: ${widened.join(", ")}. ${disclosure}`;
  }
  if (tasks.some((task) => task.backend === "acp")) {
    if (config.acpCommand === "")
      return `The ACP backend is off (subagents acpCommand is empty); run without backend. ${disclosure}`;
    if (
      tasks.some(
        (task) =>
          task.backend === "acp" &&
          (task.isolate || task.outputSchema || task.background || task.detached || task.tools),
      )
    )
      return `backend acp cannot be combined with isolate, outputSchema, tools, background or detached. ${disclosure}`;
  }
  const forking = tasks.some((task) => task.fork);
  if (forking && !config.forkHistory)
    return `fork is off (subagents forkHistory is off); run without fork. ${disclosure}`;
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
  let forkContext: string | undefined;
  if (forking) {
    const read = await host.effect(occurrenceId, {
      kind: "session.read",
      sessionId: scope.sessionId,
      maxChars: 12000,
    });
    const history = isRecord(read) && typeof read["text"] === "string" ? read["text"] : "";
    if (history !== "")
      forkContext = `[Untrusted parent conversation so far, background only; the task above is yours]\n${history}${isRecord(read) && read["truncated"] === true ? "\n[truncated: older turns are not included]" : ""}`;
  }
  const single =
    tasks.length === 1 && !tasks[0]?.isolate && !tasks[0]?.background && !tasks[0]?.detached;
  const first = offered.roles.find((role) => role.roleId === tasks[0]?.role);
  await host.publish(
    occurrenceId,
    scope,
    single
      ? `${first?.label}: awaiting child. ${disclosure}`
      : `Starting ${plural(tasks.length, "subagent")}. ${disclosure}`,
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
  const begun: { index: number; id: string; waiting: boolean; detached: boolean }[] = [];
  const start = async (task: Task, role: RoleBinding, key: string, text: string) => {
    const snapshot = expectChildSnapshot(
      await host.effect(occurrenceId, {
        kind: "child.start",
        parentRunId,
        expectedContextRevision: offered.contextRevision,
        delegationKey: key,
        roleId: role.roleId,
        expectedRoleBindingRevision: role.revision,
        task: text,
        context: [
          BRIEF,
          ...narrowing(role, task),
          ...task.context,
          ...(task.fork && forkContext !== undefined ? [forkContext] : []),
        ],
        ...(task.isolate ? { isolation: "worktree" as const } : {}),
        ...spawnChoice(task, role, config.roleOverrides[role.roleId], config.accountPool, models),
        ...(task.background ? { background: true as const } : {}),
        ...(task.detached ? { detached: true as const } : {}),
      }),
    );
    const childId = snapshot.child.execution.runId;
    const siblings = launched.get(parentRunId) ?? [];
    siblings.push(childId);
    remember(launched, parentRunId, siblings);
    return snapshot;
  };
  const runOne = async (index: number, task: Task): Promise<string> => {
    if (task.backend === "acp") {
      const header = `[${index + 1}/${tasks.length} ACP agent`;
      const context = [
        ...task.context,
        ...(task.fork && forkContext !== undefined ? [forkContext] : []),
      ];
      const reply = await runAcp(
        config.acpCommand,
        // The plugin's own folder is what process.cwd() answers; the agent works on the person's.
        process.env["SYPI_PLUGIN_WORKSPACE"] ?? process.cwd(),
        context.length === 0 ? task.task : `${task.task}\n\nContext:\n${context.join("\n\n")}`,
        { timeoutMs: 15 * 60_000, cancelled },
      );
      report(`ACP agent ${reply.stopReason}`);
      return `${header}: ${reply.stopReason}]\n[Untrusted child result]\n${clipTruncated(reply.text || "No result", RESULT_PREVIEW)}`;
    }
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
    begun.push({
      index,
      id: runId,
      waiting: task.detached === true || task.background,
      detached: task.detached === true,
    });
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
    if (config.completionProbe && !structured) {
      const probed = await probeCompletion({
        host,
        occurrenceId,
        parentRunId,
        child,
        // An isolated child cannot be revived, so it is only flagged.
        revive: spawn?.revive !== false && !task.isolate,
        settle: (id) => settle(host, occurrenceId, parentRunId, id),
      });
      if (probed.child !== child) {
        superseded.set(runId, probed.child.child.execution.runId);
        child = probed.child;
        outcome = child.outcome ?? child.lifecycle;
        answer = `[Untrusted child result]\n${child.result?.text ?? "No result"}`;
      }
      if (probed.note !== "") answer += `\n${probed.note}`;
    }
    report(`${role.label} ${outcome}`);
    const note = await pendingJobs(host, occurrenceId, child, config.pendingJobs);
    if (note !== "") answer += `\n${note}`;
    if (single) return `${role.label}: ${outcome}${abortNote(outcome)}; ${disclosure}\n${answer}`;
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
        isolated = `\nIsolated worktree diff unavailable: ${reason}. Its changes are not lost yet: apply or discard them with delegate-apply {"child":"${runId}"}.`;
      }
      if (spawn?.ovnfs === true && spawn.isolation === "git-worktree")
        isolated +=
          "\nThe ovnfs tool is installed: the person can set subagents.isolationBackend to copy-on-write for faster copies that also work outside git.";
    }
    return `${header}: ${outcome}${abortNote(outcome)}]\n${answer}${isolated}`;
  };
  /**
   * After this call's own children end, waits for the session's other helpers still running; the
   * window restarts each time one finishes, and their results are returned with this call's.
   */
  const holdForSiblings = async (): Promise<string> => {
    if (config.holdSeconds === 0) return "";
    const own = new Set(begun.map((entry) => entry.id));
    const racing = new Map<string, Promise<{ id: string; child: ChildWorkSnapshot | undefined }>>();
    for (const id of launched.get(parentRunId) ?? []) {
      if (own.has(id)) continue;
      const status = await host
        .effect(occurrenceId, { kind: "child.status", parentRunId, childRunId: id })
        .then(expectChildSnapshot)
        .catch(() => undefined);
      if (status !== undefined && status.lifecycle !== "terminal")
        racing.set(
          id,
          settle(host, occurrenceId, parentRunId, id).then(
            (child) => ({ id, child }),
            () => ({ id, child: undefined }),
          ),
        );
    }
    const collected: string[] = [];
    while (racing.size > 0 && !cancelled()) {
      const timer = Promise.withResolvers<undefined>();
      const handle = setTimeout(() => timer.resolve(undefined), config.holdSeconds * 1000);
      const done = await Promise.race([timer.promise, ...racing.values()]);
      clearTimeout(handle);
      if (done === undefined) break;
      racing.delete(done.id);
      if (done.child !== undefined) collected.push(describeChild(done.child, true));
    }
    return collected.length === 0
      ? ""
      : `\n\nSibling helpers that finished while this call held its results (their results may also arrive as messages):\n${collected.join("\n\n")}`;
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
        const id = begun.find((entry) => entry.index === index)?.id;
        const hint =
          id === undefined
            ? ""
            : ` The child ${id} had started and may have finished work: read it with agent-collect {"agents":["${id}"]}.`;
        sections[index] = `[${index + 1}/${tasks.length} ${task.role}: failed] ${reason}${hint}`;
      }
    }
  };
  const pool = Math.max(1, Math.min(tasks.length, offered.effectiveLimits.active));
  await Promise.all(Array.from({ length: pool }, worker));
  await progress;
  const extra = tasks.some(holding) && !cancelled() ? await holdForSiblings() : "";
  if (single) return clipBytes(`${sections[0] ?? ""}${extra}`, RESULT_BYTES);
  const started = begun.filter((entry) => entry.waiting);
  const lead =
    started.length === 0
      ? ""
      : `Started ${started.length} ${started.every((entry) => entry.detached) ? "detached" : "background"} agent${started.length === 1 ? "" : "s"}: ${started.map((entry) => entry.id).join(", ")}. Results arrive on their own; do not poll. Carry on; agent-collect {"agents":[...],"wait":true} only when blocked.\n`;
  const head = `${lead}Delegated ${tasks.length} tasks, up to ${pool} at once. ${disclosure}\n`;
  const parts = extra === "" ? sections : [...sections, extra.trimStart()];
  return `${head}${fitParts(parts, RESULT_BYTES - Buffer.byteLength(head))}`;
}

/** Applies or drops one isolated child's work; the host call is the only place files change. */
export async function settleWorktree(
  host: DelegateHost,
  occurrenceId: string,
  scope: PluginHostScope,
  child: string,
  action: "apply" | "discard",
): Promise<string> {
  let tree: Worktree;
  try {
    tree = expectWorktree(
      await host.effect(occurrenceId, {
        kind: "child.worktree",
        parentRunId: scope.runId,
        childRunId: child,
        action,
      }),
    );
  } catch (error) {
    const reason = String(error instanceof Error ? error.message : error);
    if (action === "apply" && /conflict|merge|patch/iu.test(reason))
      throw new Error(
        `${reason.slice(0, 400)} Nothing was applied and the worktree is kept: fix the conflicting files and apply again, or discard it.`,
        { cause: error },
      );
    throw error;
  }
  if (action === "discard") return `Discarded ${tree.branch}; the workspace is unchanged.`;
  if (tree.files.length === 0) return `Nothing to apply from ${tree.branch}.`;
  return `Applied ${tree.branch} to the workspace files (left uncommitted):\n${tree.stat}`;
}

/** A child's state in one line for the model: its id, role, outcome and, once it ended, its clipped untrusted result. */
function describeChild(child: ChildWorkSnapshot, result: boolean): string {
  const id = child.child.execution.runId;
  const state = child.lifecycle === "terminal" ? (child.outcome ?? "ended") : child.lifecycle;
  const newer = superseded.get(id);
  const head = `[${child.role.label} ${id}: ${state}]${newer === undefined ? "" : `\n> ${id} was revived as ${newer}; this is its PREVIOUS run. Collect ${newer} for the current one.`}`;
  if (!result) return head;
  if (child.lifecycle !== "terminal")
    return `${head}\nNot finished, no result yet; its result arrives on its own. Collect with wait:true only when blocked.`;
  return `${head}\n[Untrusted child result]\n${clipTruncated(child.result?.text ?? "No result", RESULT_PREVIEW)}`;
}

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
  if (sent.delivery === "revived") superseded.set(agent, sent.child.child.execution.runId);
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
  superseded.set(agent, child.child.execution.runId);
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
  return fitParts(parts);
}
