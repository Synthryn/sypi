import { expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { delegate, parseTasks, type DelegateHost } from "../src/delegate.ts";

const ref = (runId: string) => ({
  submissionId: `s-${runId}`,
  identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
  execution: { profileId: "p", runId, generation: "1", configRevision: "c" },
});
const role = (roleId: string, tools: string[]) => ({
  origin: "package",
  packageId: "pkg",
  contributionId: "delegate",
  roleId,
  revision: "1",
  label: roleId,
  credentialReference: "c",
  modelReference: "m",
  instructions: "i",
  effort: null,
  tools: tools.map((id) => ({ kind: "core", id })),
  fileGrantIds: [],
});
const roles = [role("general", ["read", "grep"]), role("scout", ["read"])];
const snapshot = (runId: string, lifecycle: "running" | "terminal", parent = "root") => ({
  child: ref(runId),
  parent: ref(parent),
  role: roles[0],
  version: "3",
  lifecycle,
  outcome: lifecycle === "terminal" ? "completed" : null,
  retirement: "active",
  result: lifecycle === "terminal" ? { revision: "1", text: `done ${runId}` } : null,
});

/** A host that answers the effects delegate uses and records every one. */
function fakeHost(ids: string[], live: Set<string> = new Set()) {
  const effects: Record<string, unknown>[] = [];
  const host: DelegateHost = {
    publish: async () => {},
    effect: async (_occurrence, spec) => {
      const effect = spec as unknown as Record<string, unknown>;
      effects.push(effect);
      const parent = String(effect["parentRunId"]);
      if (effect["kind"] === "child.roles")
        return {
          parentRunId: parent,
          contextRevision: "ctx",
          roles,
          effectiveLimits: { providerRequests: 2, active: 2, queued: 8, total: 16 },
        };
      if (effect["kind"] === "child.start")
        return snapshot(ids.shift() ?? "unplanned", "running", parent);
      const id = String(effect["childRunId"]);
      if (effect["kind"] === "child.status")
        return snapshot(id, live.has(id) ? "running" : "terminal", parent);
      if (effect["kind"] === "child.await") {
        live.delete(id);
        return snapshot(id, "terminal", parent);
      }
      if (effect["kind"] === "child.cancel") {
        live.delete(id);
        return snapshot(id, "terminal", parent);
      }
      throw new Error(`unexpected ${String(effect["kind"])}`);
    },
  };
  return { host, effects };
}
const scope = (runId: string) => ({ runId }) as never;
const run = (
  host: DelegateHost,
  runId: string,
  input: Record<string, unknown>,
  settings?: unknown,
) => delegate(host, "occ", scope(runId), `inv-${runId}`, parseTasks(input), () => false, settings);
const starts = (effects: Record<string, unknown>[]) =>
  effects.filter((e) => e["kind"] === "child.start");

it("lets a spawn narrow a role's tools but never widen them", async () => {
  const { host, effects } = fakeHost(["tools-1"]);
  const widened = await run(host, "root-a", { role: "scout", task: "t", tools: ["read", "bash"] });
  expect(widened).toContain("not in its tools: bash");
  expect(starts(effects)).toHaveLength(0);
  const narrowed = await run(host, "root-a", { role: "general", task: "t", tools: ["read"] });
  expect(narrowed).toContain("done tools-1");
  expect(JSON.stringify(starts(effects)[0]?.["context"])).toContain("Use only these tools: read");
});

it("refuses a spawn past the depth cap, counting a child's own spawns one deeper", async () => {
  const { host, effects } = fakeHost(["depth-1", "depth-2"]);
  expect(await run(host, "root-b", { role: "general", task: "t" })).toContain("done depth-1");
  expect(await run(host, "depth-1", { role: "general", task: "t" })).toContain("done depth-2");
  const refused = await run(host, "depth-2", { role: "general", task: "t" });
  expect(refused).toContain("nested 2 levels deep");
  expect(starts(effects)).toHaveLength(2);
  expect(await run(host, "depth-1", { role: "general", task: "t" }, { maxDepth: 1 })).toContain(
    "nested 1 level deep",
  );
});

it("refuses a disabled role and names the ones still usable", async () => {
  const { host, effects } = fakeHost([]);
  const text = await run(
    host,
    "root-c",
    { role: "scout", task: "t" },
    { disabledRoles: "scout, x" },
  );
  expect(text).toContain("Role disabled");
  expect(text).toContain("Offered roles: general.");
  expect(starts(effects)).toHaveLength(0);
});

it.each([
  ["handoff", "they keep going", false, false],
  ["wait", "they were awaited", true, false],
  ["cancel", "they were stopped", false, true],
])(
  "pendingJobs %s: what happens to a finished child's running job",
  async (policy, note, awaited, cancelled) => {
    const job = `job-${policy}`;
    const kid = `kid-${policy}`;
    const { host, effects } = fakeHost([job, kid], new Set([job]));
    await run(host, kid, { role: "general", task: "t", background: true });
    const text = await run(host, "root-d", { role: "general", task: "t" }, { pendingJobs: policy });
    expect(text).toContain(note);
    const jobEffect = (kind: string) =>
      effects.some((e) => e["kind"] === kind && e["childRunId"] === job);
    expect(jobEffect("child.await")).toBe(awaited);
    expect(jobEffect("child.cancel")).toBe(cancelled);
  },
);

it("validates settings", () => {
  expect(configuration(undefined)).toEqual({
    disabledRoles: [],
    maxDepth: 2,
    pendingJobs: "handoff",
    autoParallel: false,
    completionProbe: true,
    accountPool: undefined,
    roleOverrides: {},
    deliver: "each",
    holdSeconds: 3,
    forkHistory: false,
    acpCommand: "",
  });
  expect(configuration({ autoParallel: true }).autoParallel).toBe(true);
  expect(() => configuration({ autoParallel: "yes" })).toThrow("autoParallel");
  expect(() => configuration({ maxDepth: 9 })).toThrow("maxDepth");
  expect(() => configuration({ pendingJobs: "x" })).toThrow("pendingJobs");
});
