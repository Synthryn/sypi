import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { configuration } from "../src/config.ts";
import { delegate, type DelegateHost, type Task } from "../src/delegate.ts";

const role = {
  origin: "local:subagents",
  packageId: "subagents",
  contributionId: "delegate",
  roleId: "general",
  revision: "r",
  label: "General",
  credentialReference: "credential",
  modelReference: "model",
  effort: null,
  instructions: "",
  tools: [],
  fileGrantIds: [],
};
const offer = {
  parentRunId: "run",
  contextRevision: "c",
  roles: [role],
  effectiveLimits: { providerRequests: 2, active: 2, queued: 8, total: 16 },
};
const snap = (id: string, lifecycle: string, text: string | null) => ({
  child: {
    identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
    submissionId: "sub",
    execution: { profileId: "p", runId: id, generation: "g", configRevision: "c" },
  },
  parent: {
    identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
    submissionId: "sub",
    execution: { profileId: "p", runId: "run", generation: "g", configRevision: "c" },
  },
  role,
  version: "1",
  lifecycle,
  outcome: lifecycle === "terminal" ? "completed" : null,
  retirement: "quiescent",
  result: text === null ? null : { revision: "v", text },
});
const task = (over: Partial<Task> = {}): Task => ({
  role: "general",
  task: "look",
  isolate: false,
  context: [],
  background: false,
  ...over,
});

afterEach(() => {
  vi.useRealTimers();
});

let count = 0;
/** A host whose children finish `delay` ms after they start; `starts` records every child.start. */
function fakeHost(delay = 0, history = "User: hi\nAssistant: hello") {
  const starts: Record<string, unknown>[] = [];
  const reads: Record<string, unknown>[] = [];
  const ends = new Map<string, number>();
  const done = (id: string) => (ends.get(id) ?? 0) <= Date.now();
  const hosted: DelegateHost = {
    publish: async () => {},
    effect: async (_occurrence, spec) => {
      const call = spec as unknown as Record<string, unknown>;
      switch (spec.kind) {
        case "child.roles":
          return offer;
        case "child.start": {
          starts.push(call);
          const id = `child-${++count}`;
          const first = ends.size === 0;
          ends.set(id, Date.now() + (first ? delay : 0));
          return snap(id, "running", null);
        }
        case "child.status":
          return done(String(call["childRunId"]))
            ? snap(String(call["childRunId"]), "terminal", `result ${String(call["childRunId"])}`)
            : snap(String(call["childRunId"]), "running", null);
        case "child.await": {
          const id = String(call["childRunId"]);
          await new Promise((resolve) =>
            setTimeout(resolve, Math.max(0, (ends.get(id) ?? 0) - Date.now())),
          );
          return snap(id, "terminal", `result ${id}`);
        }
        case "session.read":
          reads.push(call);
          return { sessionId: "s", title: "", text: history, truncated: false };
        default:
          throw new Error(`unexpected ${spec.kind}`);
      }
    },
  };
  return { hosted, starts, reads, ends };
}
const scope = { runId: "run", sessionId: "s" } as never;

it("deliver together awaits background children and returns every result in one call", async () => {
  const { hosted, starts } = fakeHost();
  const text = await delegate(
    hosted,
    "occ",
    scope,
    "inv-together",
    [task({ background: true }), task({ background: true, task: "other" })],
    () => false,
    { deliver: "together" },
  );
  expect(starts).toHaveLength(2);
  expect(starts.every((start) => start["background"] === undefined)).toBe(true);
  expect(text.match(/result child-\d+/gu)).toHaveLength(2);
});

it("the default delivery leaves background children to the host's own messages", async () => {
  const { hosted, starts } = fakeHost();
  const text = await delegate(
    hosted,
    "occ",
    scope,
    "inv-each",
    [task({ background: true })],
    () => false,
  );
  expect(starts[0]?.["background"]).toBe(true);
  expect(text).toContain("started in the background");
});

it("a held call waits for a sibling helper still running", async () => {
  vi.useFakeTimers();
  const { hosted } = fakeHost(300);
  await delegate(hosted, "occ", scope, "inv-sibling", [task({ background: true })], () => false);
  const held = delegate(
    hosted,
    "occ",
    scope,
    "inv-held",
    [task({ deliver: "together" })],
    () => false,
    { holdSeconds: 2 },
  );
  await vi.advanceTimersByTimeAsync(300);
  expect(await held).toContain("Sibling helpers that finished while this call held");
});

it("a zero hold window does not wait for a sibling helper still running", async () => {
  vi.useFakeTimers();
  const { hosted } = fakeHost(300);
  await delegate(hosted, "occ", scope, "inv-running", [task({ background: true })], () => false);
  const held = delegate(
    hosted,
    "occ",
    scope,
    "inv-nohold",
    [task({ deliver: "together" })],
    () => false,
    { holdSeconds: 0 },
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(await held).not.toContain("Sibling helpers");
});

it("fork is refused while the forkHistory setting is off", async () => {
  const { hosted, starts, reads } = fakeHost();
  const text = await delegate(
    hosted,
    "occ",
    scope,
    "inv-nofork",
    [task({ fork: true })],
    () => false,
  );
  expect(text).toContain("fork is off");
  expect(starts).toHaveLength(0);
  expect(reads).toHaveLength(0);
});

it("fork starts the child with the parent's conversation as untrusted context", async () => {
  const { hosted, starts, reads } = fakeHost();
  await delegate(hosted, "occ", scope, "inv-fork", [task({ fork: true })], () => false, {
    forkHistory: true,
  });
  expect(reads[0]).toMatchObject({ sessionId: "s" });
  const context = starts[0]?.["context"] as string[];
  expect(
    context.some(
      (entry) =>
        entry.includes("Untrusted parent conversation") && entry.includes("Assistant: hello"),
    ),
  ).toBe(true);
  // A child that did not ask to fork sees no history.
  await delegate(hosted, "occ", scope, "inv-nofork2", [task({ fork: false })], () => false, {
    forkHistory: true,
  });
  expect(
    ((starts[1]?.["context"] ?? []) as string[]).some((entry) =>
      entry.includes("parent conversation"),
    ),
  ).toBe(false);
});

it("the ACP backend runs the configured agent, cancels its permission request and starts no role child", async () => {
  const { hosted, starts } = fakeHost();
  const agent = fileURLToPath(new URL("./fixtures/fake-acp.mjs", import.meta.url));
  const workspace = realpathSync(tmpdir());
  vi.stubEnv("SYPI_PLUGIN_WORKSPACE", workspace);
  onTestFinished(() => void vi.unstubAllEnvs());
  const text = await delegate(
    hosted,
    "occ",
    scope,
    "inv-acp",
    [task({ backend: "acp", role: "acp", task: "say hi" })],
    () => false,
    { acpCommand: `node "${agent}"` },
  );
  expect(starts).toHaveLength(0);
  expect(text).toContain("permission cancelled; got: say hi");
  expect(text).toContain("end_turn");
  expect(text).toContain(`in ${workspace} as ${workspace}`);
});

it("the ACP backend is refused until an acpCommand is set", async () => {
  const { hosted } = fakeHost();
  const text = await delegate(
    hosted,
    "occ",
    scope,
    "inv-acp-off",
    [task({ backend: "acp", role: "acp" })],
    () => false,
  );
  expect(text).toContain("ACP backend is off");
});

it("risky delivery settings stay off by default and bad values are refused", () => {
  const defaults = configuration(undefined);
  expect(defaults).toMatchObject({ deliver: "each", forkHistory: false, acpCommand: "" });
  expect(() => configuration({ deliver: "later" })).toThrow("deliver");
  expect(() => configuration({ holdSeconds: 31 })).toThrow("holdSeconds");
});
