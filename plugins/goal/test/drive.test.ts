import { expect, it } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "sypi/sdk/host";
import { GoalConsumer, type Request } from "../host/consumer.ts";
import { parseStepVerdict, progressLine } from "../host/drive.ts";

type Outcome = "completed" | "interrupted" | "failed" | "unknown";
interface Script {
  outcome: Outcome;
  text: string | null;
  retirement?: "quiescent" | "unknown";
  /** Runs while the child is "running", before it terminates. */
  during?: () => Promise<void>;
}

const instance: PluginHostInstance = {
  runtimeId: "runtime",
  instanceId: "instance",
  profileId: "profile",
  generation: "generation",
  configRevision: "config",
  stateNamespace: "namespace",
  package: {
    origin: "local:sypi-goal",
    id: "goal",
    digest: "digest",
    version: { major: 0, minor: 1, patch: 0 },
  },
};
const scopeFor = (runId: string, operationId = `op-${runId}`): PluginHostScope => ({
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId,
  operationId,
  generation: "generation",
  configRevision: "config",
});

/** In-memory host: a revisioned state store plus scripted child work. Nothing runs for real. */
function createHost(options: { roleRevision?: () => string } = {}) {
  const store = new Map<string, { revision: number; value: unknown }>();
  const log: Record<string, unknown>[] = [];
  const scripts: Script[] = [];
  const children = new Map<string, { script: Script; version: number; cancelled: boolean }>();
  const started = new Map<string, string>();
  let counter = 0;
  const pending = new Map<string, Record<string, unknown>>();
  const execute = async (effect: Record<string, unknown>): Promise<unknown> => {
    log.push(effect);
    switch (effect["kind"]) {
      case "state.read": {
        const entry = store.get(String(effect["key"]));
        return { revision: entry ? String(entry.revision) : null, value: entry?.value ?? null };
      }
      case "state.compare-exchange": {
        const key = String(effect["key"]);
        const entry = store.get(key);
        if ((entry ? String(entry.revision) : null) !== effect["expectedRevision"])
          throw new Error("revision-conflict");
        const revision = (entry?.revision ?? 0) + 1;
        store.set(key, { revision, value: effect["value"] });
        return { revision: String(revision) };
      }
      case "presentation.publish":
        return { revision: `view-${++counter}` };
      case "child.roles":
        return {
          contextRevision: "context-1",
          roles: [{ roleId: "worker", revision: options.roleRevision?.() ?? "role-1" }],
        };
      case "child.start": {
        const key = String(effect["delegationKey"]);
        const existing = started.get(key);
        if (existing) return snapshot(existing);
        const script = scripts.shift();
        if (!script) throw new Error("unscripted child.start");
        const runId = `child-${++counter}`;
        children.set(runId, { script, version: 1, cancelled: false });
        started.set(key, runId);
        return snapshot(runId);
      }
      case "child.await": {
        const child = children.get(String(effect["childRunId"]));
        if (!child) throw new Error("stale-scope");
        await child.script.during?.();
        return snapshot(String(effect["childRunId"]), true);
      }
      case "child.status":
        return snapshot(String(effect["childRunId"]));
      case "child.cancel": {
        const child = children.get(String(effect["childRunId"]));
        if (child) child.cancelled = true;
        return snapshot(String(effect["childRunId"]));
      }
      default:
        throw new Error(`unhandled effect ${String(effect["kind"])}`);
    }
  };
  function snapshot(runId: string, terminal = false) {
    const child = children.get(runId);
    if (!child) throw new Error("stale-scope");
    const done = terminal || child.script.outcome === "unknown";
    return {
      child: { execution: { runId } },
      version: String(child.version),
      lifecycle: done ? "terminal" : "running",
      outcome: done ? (child.cancelled ? "interrupted" : child.script.outcome) : null,
      retirement: done ? (child.script.retirement ?? "quiescent") : "active",
      result:
        done && child.script.text !== null ? { revision: "r1", text: child.script.text } : null,
    };
  }
  const request: Request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.effect.admit") {
      const actionId = `action-${++counter}`;
      pending.set(actionId, params["effect"] as Record<string, unknown>);
      return { actionId, actionRevision: "1", remainingMs: 1000 };
    }
    if (method === "host.effect.execute") {
      const effect = pending.get(String(params["actionId"]));
      if (!effect) throw new Error("unknown action");
      try {
        return { status: "completed", effects: "applied", value: await execute(effect) };
      } catch (error) {
        return { status: "failed", effects: "none", reason: String(error) };
      }
    }
    throw new Error(`unhandled ${method}`);
  }) as unknown as Request;
  const consumer = new GoalConsumer(instance, request, { registrationId: "view", revision: "v0" });
  return {
    consumer,
    log,
    scripts,
    store,
    kinds: (kind: string) => log.filter((effect) => effect["kind"] === kind),
    goalPhase: () => {
      const value = store.get("goal-session")?.value as { payload: { phase: string } } | undefined;
      return value?.payload.phase;
    },
    command: (text: string, run = "command-run") =>
      consumer.command("occ", scopeFor(run), { arguments: { text } }) as Promise<{
        status: string;
      }>,
    run: (run: string, input: unknown = {}) =>
      consumer.run("occ", scopeFor(run), input) as Promise<{
        status: string;
        phase: string;
        steps: { seq: number; outcome: string; verdict: string }[];
        progressNote: string;
        detail: string;
      }>,
  };
}

it("drives steps through child work until the child reports completion, never past it", async () => {
  const host = createHost();
  await host.command("ship the release notes");
  host.scripts.push(
    { outcome: "completed", text: "Drafted outline\nGOAL: continue" },
    { outcome: "completed", text: "Wrote notes\nGOAL: complete" },
    { outcome: "completed", text: "should never run\nGOAL: continue" },
  );
  const result = await host.run("run-1", { maxSteps: 5 });
  expect(result.status).toBe("stepped");
  expect(result.phase).toBe("completed");
  expect(result.steps.map((step) => [step.seq, step.verdict])).toEqual([
    [1, "continue"],
    [2, "child reported complete (unverified)"],
  ]);
  // The third scripted child was never started: completion ends the loop.
  expect(host.kinds("child.start")).toHaveLength(2);
  expect(host.kinds("child.start")[0]).toMatchObject({
    parentRunId: "run-1",
    roleId: "worker",
    expectedRoleBindingRevision: "role-1",
    expectedContextRevision: "context-1",
    delegationKey: expect.stringMatching(/^goal:.*:1$/u),
  });
  // After completion, further calls start nothing.
  const late = await host.run("run-2");
  expect(late).toMatchObject({ status: "refused", phase: "completed", steps: [] });
  expect(host.kinds("child.start")).toHaveLength(2);
});

it("a stop requested mid-step wins over the child's continue and starts no further step", async () => {
  const host = createHost();
  await host.command("long goal");
  host.scripts.push(
    {
      outcome: "completed",
      text: "Did work\nGOAL: continue",
      // Simulates `/goal stop` arriving from another operation while the child runs.
      during: async () => {
        await host.command("stop", "stop-run");
      },
    },
    { outcome: "completed", text: "resurrected\nGOAL: continue" },
  );
  const result = await host.run("run-1", { maxSteps: 3 });
  expect(result.phase).toBe("stopped");
  expect(result.steps).toHaveLength(1);
  expect(result.steps[0]?.verdict).toBe("stopped");
  expect(host.kinds("child.start")).toHaveLength(1);
  expect(host.goalPhase()).toBe("stopped");
  // A late, repeated model call after Stop is refused with zero child effects.
  const startsBefore = host.kinds("child.start").length;
  expect(await host.run("run-2")).toMatchObject({ status: "refused", phase: "stopped" });
  expect(host.kinds("child.start")).toHaveLength(startsBefore);
});

it("Stop with no step in flight is immediately quiescent and fences goal-run", async () => {
  const host = createHost();
  await host.command("goal");
  expect(await host.command("stop")).toMatchObject({ status: "stopped" });
  expect(host.goalPhase()).toBe("stopped");
  expect(await host.run("run-1")).toMatchObject({ status: "refused", phase: "stopped" });
  expect(host.kinds("child.roles")).toHaveLength(0);
});

it("resume after an interrupted step abandons it and starts a new step number", async () => {
  const host = createHost();
  await host.command("goal");
  host.scripts.push({ outcome: "interrupted", text: null });
  const first = await host.run("run-1");
  // An interrupted child is recorded as a stop, not as progress to continue from.
  expect(first).toMatchObject({ phase: "stopped" });
  expect(first.steps[0]).toMatchObject({ seq: 1, outcome: "interrupted" });
  expect(await host.run("run-2")).toMatchObject({ status: "refused" });
  expect(host.kinds("child.start")).toHaveLength(1);

  expect(await host.command("resume", "resume-run")).toMatchObject({ status: "resumed" });
  expect(host.goalPhase()).toBe("running");
  host.scripts.push({ outcome: "completed", text: "Fresh attempt\nGOAL: complete" });
  const again = await host.run("run-3");
  expect(again.phase).toBe("completed");
  const keys = host.kinds("child.start").map((effect) => effect["delegationKey"]);
  expect(new Set(keys).size).toBe(2);
  expect(keys[1]).toMatch(/:2$/u);
});

it("a process lost mid-step leaves a pending step that resume abandons without replaying it", async () => {
  const host = createHost();
  await host.command("goal");
  host.scripts.push({
    outcome: "completed",
    text: "never recorded\nGOAL: continue",
    during: async () => {
      throw new Error("process lost");
    },
  });
  // The await slice fails repeatedly; the outcome cannot be established, so it is uncertain.
  const lost = await host.run("run-1");
  expect(lost.phase).toBe("unknown");
  await expect(host.command("resume", "resume-run")).rejects.toThrow("Unknown effects");
  expect(host.kinds("child.start")).toHaveLength(1);

  // A crash before the result is recorded at all: rebuild that state by writing ahead only.
  const crashed = createHost();
  await crashed.command("goal");
  crashed.scripts.push({ outcome: "completed", text: "x\nGOAL: continue" });
  const original = crashed.consumer.run.bind(crashed.consumer);
  let calls = 0;
  const realSave = crashed.store.set.bind(crashed.store);
  crashed.store.set = (key, value) => {
    // The envelope write that binds the child to the checkpoint is where this "process" dies.
    if (key === "goal-session" && ++calls === 1) throw new Error("process lost");
    return realSave(key, value);
  };
  await expect(original("occ", scopeFor("run-1"), {})).rejects.toThrow(
    "Goal changed while its step was starting",
  );
  crashed.store.set = realSave;
  const driveBefore = crashed.store.get("goal-drive-session")?.value as { pending: unknown };
  expect(driveBefore.pending).toMatchObject({ seq: 1 });
  await crashed.command("resume", "resume-run");
  expect(crashed.goalPhase()).toBe("running");
  const driveAfter = crashed.store.get("goal-drive-session")?.value as {
    pending: unknown;
    stepSeq: number;
  };
  expect(driveAfter).toMatchObject({ pending: null, stepSeq: 1 });
  expect(crashed.kinds("child.start")).toHaveLength(1);
});

it("keeps the original role snapshot: a changed binding refuses without starting work", async () => {
  let revision = "role-1";
  const host = createHost({ roleRevision: () => revision });
  await host.command("goal");
  host.scripts.push({ outcome: "completed", text: "step\nGOAL: continue" });
  await host.run("run-1");
  revision = "role-2"; // e.g. a profile switch changed the binding
  const refused = await host.run("run-2");
  expect(refused.status).toBe("refused");
  expect(refused.detail).toContain("role binding changed");
  expect(host.kinds("child.start")).toHaveLength(1);
  expect(host.goalPhase()).toBe("running");
});

it("treats unclear, failed and unreliable child outcomes conservatively", async () => {
  const host = createHost();
  await host.command("goal");
  host.scripts.push({ outcome: "completed", text: "I did stuff" });
  const unclear = await host.run("run-1", { maxSteps: 3 });
  expect(unclear.steps.map((step) => step.verdict)).toEqual([
    "blocked: child gave no GOAL status line",
  ]);
  expect(unclear.phase).toBe("running");
  host.scripts.push({ outcome: "failed", text: null });
  expect((await host.run("run-2")).steps[0]?.verdict).toBe("step failed");
  host.scripts.push({ outcome: "completed", text: "x\nGOAL: continue", retirement: "unknown" });
  const unknown = await host.run("run-3");
  expect(unknown.phase).toBe("unknown");
  expect(await host.run("run-4")).toMatchObject({ status: "refused", phase: "unknown" });
});

it("requires an unambiguous role and bounded input", async () => {
  const host = createHost();
  await host.command("goal");
  await expect(host.run("run-1", { maxSteps: 6 })).rejects.toThrow("Invalid goal-run input");
  expect(await host.run("run-1", { role: "other" })).toMatchObject({ status: "refused" });
  expect(host.kinds("child.start")).toHaveLength(0);
});

it("parses status lines strictly and strips control characters from progress notes", () => {
  expect(parseStepVerdict("a\nGOAL: complete")).toEqual({ kind: "complete" });
  expect(parseStepVerdict("GOAL: blocked need a key")).toEqual({
    kind: "blocked",
    reason: "need a key",
  });
  expect(parseStepVerdict("GOAL: continue\nthen more text").kind).toBe("blocked");
  expect(parseStepVerdict(null).kind).toBe("blocked");
  expect(progressLine(2, "\u001b[31mred\u0007 note\nGOAL: continue")).toBe(
    "Step 2:  [31mred  note",
  );
});
