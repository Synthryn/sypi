import { randomUUID } from "node:crypto";
import {
  expectChildRoles,
  expectChildSnapshot,
  type PluginHostEffectSpec,
  type PluginHostJson,
} from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import type { Bridge } from "./kernel.ts";

/** One effect the host ran (or refused); a refusal is `refused`, as for any other package. */
export interface EffectResult {
  readonly status: string;
  readonly value?: unknown;
  readonly reason?: string | null | undefined;
}
export type Run = (effect: PluginHostEffectSpec, signal: AbortSignal) => Promise<EffectResult>;

/** What a cell's bridge calls used; model calls are the ones that cost tokens. */
export interface Spend {
  tools: number;
  agents: number;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
}
export const noSpend = (): Spend => ({
  tools: 0,
  agents: 0,
  modelCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
  costMicroUsd: 0,
});

const ROLES = ["fast", "slow", "plan", "vision", "task", "memory", "commit"] as const;
type Role = (typeof ROLES)[number];
/** What one call may carry back to the cell, in characters. */
const MAX_RESULT = 200_000;
const MAX_ARGUMENTS = 32_000;
const MAX_PROMPT = 16_384;
const MAX_ITEMS = 100;
/** One `child.await` is capped by the host, so a long child is awaited again this many times. */
const AWAITS = 20;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown, what: string, max = MAX_PROMPT): string => {
  if (typeof value !== "string" || value === "" || value.length > max)
    throw new Error(`${what} must be 1 to ${max} characters of text`);
  return value;
};
const role = (value: unknown, fallback: Role): Role => {
  if (value === undefined || value === null) return fallback;
  const found = ROLES.find((known) => known === value);
  if (!found) throw new Error(`role must be one of ${ROLES.join(", ")}`);
  return found;
};

/** Runs `work` over `items`, at most `limit` at a time; each result is in its item's place. */
async function pool<T, R>(
  items: readonly T[],
  limit: number,
  signal: AbortSignal,
  work: (item: T, at: number) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length });
  let next = 0;
  const lane = async () => {
    while (next < items.length && !signal.aborted) {
      const at = next++;
      results[at] = await work(items[at] as T, at);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return results;
}

const verdictOf = (reply: string): Record<string, unknown> => {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("the judge gave no verdict");
  try {
    return record(JSON.parse(reply.slice(start, end + 1)));
  } catch {
    throw new Error("the judge gave no verdict");
  }
};

/**
 * What one cell may call. The grants stay the session's: tool calls are nested calls the host
 * admits like the model's own, and models and children come from the roles and limits the person
 * set. Calls are counted against the cell's cap and run a few at a time.
 */
export function createBridge(
  config: Configuration,
  run: Run,
  parentRunId: string,
  spend: Spend,
): Bridge {
  const ops: string[] = [];
  if (config.bridges) {
    if (config.bridgeTools) ops.push("tool");
    if (config.bridgeAgents) ops.push("agent", "workpool");
    if (config.bridgeJudge) ops.push("judge", "judge_batch");
    if (config.bridgeCompletion) ops.push("completion");
  }
  let used = 0;
  let active = 0;
  const waiters: (() => void)[] = [];
  /** Counts `n` calls against the cell's cap. */
  const count = (n: number) => {
    if (used + n > config.bridgeMaxCalls)
      throw new Error(
        `this cell's limit of ${config.bridgeMaxCalls} bridge calls is used up (bridgeMaxCalls in the package settings)`,
      );
    used += n;
  };
  const limited = async <T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> => {
    while (active >= config.bridgeConcurrency) {
      const { promise, resolve } = Promise.withResolvers<void>();
      waiters.push(resolve);
      await promise;
    }
    if (signal.aborted) {
      waiters.shift()?.();
      throw new Error("Cancelled");
    }
    active++;
    try {
      return await work();
    } finally {
      active--;
      waiters.shift()?.();
    }
  };

  let catalog: Promise<Set<string>> | undefined;
  const known = (signal: AbortSignal) =>
    (catalog ??= run({ kind: "tool.catalog" }, signal).then((done) => {
      const tools = record(done.value)["tools"];
      return new Set(
        done.status === "completed" && Array.isArray(tools)
          ? tools.flatMap((tool: unknown) => {
              const name = record(tool)["name"];
              return typeof name === "string" ? [name] : [];
            })
          : [],
      );
    }));

  const tool = async (args: Record<string, unknown>, signal: AbortSignal) => {
    const name = text(args["name"], "tool name", 128);
    const argumentsJson = JSON.stringify(record(args["arguments"]));
    if (argumentsJson.length > MAX_ARGUMENTS)
      throw new Error(`the call's arguments are larger than ${MAX_ARGUMENTS} characters`);
    if (!(await known(signal)).has(name))
      throw new Error(`${name} is not a tool of this session (or is this package's own)`);
    count(1);
    spend.tools++;
    const done = await limited(signal, () =>
      run({ kind: "tool.nested", name, argumentsJson }, signal),
    );
    if (done.status !== "completed") throw new Error(`${name}: ${done.reason ?? done.status}`);
    const status = record(done.value)["status"];
    const body = plain(record(done.value)["text"]);
    if (status !== "completed")
      throw new Error(`${name}: ${String(status)}: ${body.slice(0, 500)}`);
    try {
      return JSON.parse(body) as PluginHostJson;
    } catch {
      return body.slice(0, MAX_RESULT);
    }
  };

  const completion = async (
    prompt: string,
    wanted: Role,
    maxTokens: unknown,
    signal: AbortSignal,
  ) => {
    const done = await limited(signal, () =>
      run(
        {
          kind: "model.background",
          text: prompt,
          role: wanted,
          ...(typeof maxTokens === "number" && Number.isInteger(maxTokens) && maxTokens > 0
            ? { maxOutputTokens: maxTokens }
            : {}),
        },
        signal,
      ),
    );
    if (done.status !== "completed") throw new Error(done.reason ?? done.status);
    spend.modelCalls++;
    const usage = record(record(done.value)["usage"]);
    for (const [key, total] of [
      ["inputTokens", "inputTokens"],
      ["outputTokens", "outputTokens"],
      ["costMicroUsd", "costMicroUsd"],
    ] as const) {
      const part = usage[key];
      if (typeof part === "number") spend[total] += part;
    }
    return plain(record(done.value)["text"]);
  };

  const judge = async (
    question: unknown,
    subject: unknown,
    wanted: Role,
    signal: AbortSignal,
  ): Promise<PluginHostJson> => {
    const ask = text(question, "question", 4000);
    const choices = Array.isArray(subject) ? subject.map((c: unknown) => String(c)) : undefined;
    if (choices && (choices.length < 2 || choices.length > 20))
      throw new Error("candidates must be 2 to 20 items");
    const body = choices
      ? `${choices.map((c, at) => `Candidate ${at + 1}:\n${c}`).join("\n\n")}\n\nPick the best candidate. Reply with only JSON: {"choice": <candidate number>, "reason": "<one sentence>"}`
      : `${text(subject, "text", 12000)}\n\nAnswer yes or no. Reply with only JSON: {"verdict": "yes" or "no", "reason": "<one sentence>"}`;
    const verdict = verdictOf(
      await completion(`You are a strict judge.\nQuestion: ${ask}\n\n${body}`, wanted, 200, signal),
    );
    const reason = typeof verdict["reason"] === "string" ? verdict["reason"].slice(0, 500) : "";
    if (choices) {
      const choice = verdict["choice"];
      if (
        typeof choice !== "number" ||
        !Number.isInteger(choice) ||
        choice < 1 ||
        choice > choices.length
      )
        throw new Error("the judge did not pick a candidate");
      return {
        choice: choice - 1,
        candidate: choices[choice - 1] as string,
        reason,
      };
    }
    const answer = verdict["verdict"];
    if (answer !== "yes" && answer !== "no") throw new Error("the judge did not answer yes or no");
    return { verdict: answer === "yes", reason };
  };

  /** Holds one concurrency slot from start to finish; a cancelled cell cancels its child before this returns. */
  const agent = (prompt: string, wanted: unknown, signal: AbortSignal) =>
    limited(signal, async (): Promise<{ ok: boolean; text: string }> => {
      const offered = expectChildRoles(
        await run({ kind: "child.roles", parentRunId }, signal).then(valueOf),
      );
      const chosen =
        typeof wanted === "string"
          ? offered.roles.find((candidate) => candidate.roleId === wanted)
          : offered.roles[0];
      if (!chosen)
        throw new Error(
          offered.roles.length === 0
            ? "no child role is bound to this package (Plugins > Child work, eval.run)"
            : `role ${String(wanted)} is not offered (offered: ${offered.roles.map((r) => r.roleId).join(", ")})`,
        );
      spend.agents++;
      // The start itself is not abandoned mid-flight: a child the host began must be known to be cancelled.
      const started = expectChildSnapshot(
        await run(
          {
            kind: "child.start",
            parentRunId,
            expectedContextRevision: offered.contextRevision,
            delegationKey: randomUUID(),
            roleId: chosen.roleId,
            expectedRoleBindingRevision: chosen.revision,
            task: prompt,
            context: [],
          },
          new AbortController().signal,
        ).then(valueOf),
      );
      const childRunId = started.child.execution.runId;
      const cancel = () =>
        run({ kind: "child.status", parentRunId, childRunId }, new AbortController().signal)
          .then((status) =>
            run(
              {
                kind: "child.cancel",
                parentRunId,
                childRunId,
                expectedVersion: expectChildSnapshot(valueOf(status)).version,
              },
              new AbortController().signal,
            ),
          )
          .catch(() => undefined);
      try {
        for (let attempt = 0; attempt < AWAITS; attempt++) {
          if (signal.aborted) throw new Error("Cancelled");
          const done = await run({ kind: "child.await", parentRunId, childRunId }, signal);
          const snapshot =
            done.status === "completed"
              ? expectChildSnapshot(done.value)
              : expectChildSnapshot(
                  valueOf(await run({ kind: "child.status", parentRunId, childRunId }, signal)),
                );
          if (snapshot.lifecycle === "terminal") {
            const ok = snapshot.outcome === "completed";
            return {
              ok,
              text: (snapshot.result?.text ?? (ok ? "" : `the child ${snapshot.outcome}`)).slice(
                0,
                MAX_RESULT,
              ),
            };
          }
        }
        throw new Error("the child is still running; stopped waiting");
      } catch (error) {
        if (signal.aborted) await cancel();
        throw error;
      }
    });

  const handle = async (opName: string, raw: unknown, signal: AbortSignal) => {
    const args = record(raw);
    const wanted = role(args["role"], "fast");
    switch (opName) {
      case "tool":
        return tool(args, signal);
      case "completion":
        count(1);
        return completion(text(args["prompt"], "prompt"), wanted, args["maxTokens"], signal);
      case "judge":
        count(1);
        return judge(args["question"], args["subject"], wanted, signal);
      case "judge_batch": {
        const items = Array.isArray(args["items"]) ? args["items"] : [];
        if (items.length === 0 || items.length > MAX_ITEMS)
          throw new Error(`items must be 1 to ${MAX_ITEMS} questions`);
        count(items.length);
        return pool(items, config.bridgeConcurrency, signal, (item) => {
          const each = record(item);
          return judge(each["question"], each["subject"], wanted, signal).catch(
            (error: unknown) => ({
              error: String(error instanceof Error ? error.message : error),
            }),
          );
        });
      }
      case "agent": {
        count(1);
        const done = await agent(text(args["prompt"], "prompt"), args["role"], signal);
        if (!done.ok) throw new Error(done.text);
        return done.text;
      }
      case "workpool": {
        const tasks = Array.isArray(args["tasks"]) ? args["tasks"] : [];
        if (tasks.length === 0 || tasks.length > MAX_ITEMS)
          throw new Error(`tasks must be 1 to ${MAX_ITEMS} prompts`);
        const wide = args["concurrency"];
        const limit =
          typeof wide === "number" && Number.isInteger(wide) && wide > 0
            ? Math.min(wide, config.bridgeConcurrency)
            : config.bridgeConcurrency;
        count(tasks.length);
        return pool(tasks, limit, signal, async (task) => {
          const each = typeof task === "string" ? { prompt: task } : record(task);
          try {
            const done = await agent(
              text(each["prompt"], "prompt"),
              each["role"] ?? args["role"],
              signal,
            );
            return done.ok ? { ok: true, text: done.text } : { ok: false, error: done.text };
          } catch (error) {
            return {
              ok: false,
              error: String(error instanceof Error ? error.message : error),
            };
          }
        });
      }
      default:
        throw new Error(`unknown bridge ${opName}`);
    }
  };
  const inflight = new Set<Promise<unknown>>();
  return {
    ops,
    handle: (opName, raw, signal) => {
      const call = handle(opName, raw, signal);
      inflight.add(call);
      void call.then(
        () => inflight.delete(call),
        () => inflight.delete(call),
      );
      return call;
    },
    async settled() {
      while (inflight.size > 0) await Promise.allSettled(inflight);
    },
  };
}

/** The value of a completed effect, or a thrown refusal that names why not. */
function valueOf(done: EffectResult): unknown {
  if (done.status !== "completed") throw new Error(done.reason ?? done.status);
  return done.value;
}

const tokens = (s: Spend) => s.inputTokens + s.outputTokens;
const cost = (s: Spend) => (s.costMicroUsd > 0 ? `, $${(s.costMicroUsd / 1e6).toFixed(4)}` : "");
const plain = (value: unknown) => (typeof value === "string" ? value : "");

/** One line the cell result carries so the person sees what the calls cost. */
export function spendLine(spend: Spend, session: Spend): string {
  const calls = spend.tools + spend.agents + spend.modelCalls;
  if (calls === 0) return "";
  return `Bridges: ${spend.tools} tool, ${spend.agents} agent, ${spend.modelCalls} model call${spend.modelCalls === 1 ? "" : "s"} (${tokens(spend)} tokens${cost(spend)}); session total ${session.tools + session.agents + session.modelCalls} calls, ${tokens(session)} tokens${cost(session)}. Agents' model use is counted as their own runs.`;
}
