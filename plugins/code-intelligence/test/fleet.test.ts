import { expect, it } from "vitest";
import { DEFAULT_LIMITS, type Limits } from "../src/limits.ts";
import { fixFleet, groupByFile, type FleetHost, type Row } from "../src/fleet.ts";
import type { Finding } from "../src/present.ts";
import type { Write } from "../src/rewrite.ts";

const finding = (path: string, severity: Finding["severity"] = "error"): Finding => ({
  path,
  line: 1,
  severity,
  text: "bad",
});
const role = {
  origin: "local:code-intelligence",
  packageId: "code-intelligence",
  contributionId: "diagnostics",
  roleId: "fixer",
  revision: "r",
  label: "Diagnostics fixer",
  credentialReference: "credential",
  modelReference: "model",
  effort: null,
  instructions: "",
  tools: [],
  fileGrantIds: [],
};
const ref = (runId: string) => ({
  identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
  submissionId: "sub",
  execution: { profileId: "p", runId, generation: "g", configRevision: "c" },
});
const snap = (runId: string, text: string) => ({
  child: ref(runId),
  parent: ref("run"),
  role,
  retirement: "quiescent",
  version: "1",
  lifecycle: "terminal",
  outcome: "completed",
  result: { revision: "v", text },
});
const on: Limits = { ...DEFAULT_LIMITS, diagnosticsFixAll: true };

interface Setup {
  files: Map<string, string>;
  refuse?: Set<string>;
  limits?: { active: number; queued: number };
  tools?: unknown[];
}
function harness({
  files,
  refuse = new Set(),
  limits = { active: 2, queued: 4 },
  tools = [],
}: Setup) {
  const log = { starts: [] as Record<string, unknown>[], writes: [] as Write[], live: 0, peak: 0 };
  const answers = new Map<string, string>();
  const host: FleetHost = {
    effect: async (spec) => {
      if (spec.kind === "child.roles")
        return {
          parentRunId: "run",
          contextRevision: "c",
          roles: [{ ...role, tools }],
          effectiveLimits: { providerRequests: 2, total: 16, ...limits },
        };
      if (spec.kind === "child.start") {
        log.starts.push(spec);
        log.live++;
        log.peak = Math.max(log.peak, log.live);
        const task = (spec as { task: string }).task;
        const path = /of (\S+)\. Read/u.exec(task)?.[1] ?? "";
        await new Promise((resolve) => setTimeout(resolve, 5));
        log.live--;
        const old = files.get(path) ?? "";
        const answer = JSON.stringify({ edits: [{ oldText: old, newText: `${old} // fixed` }] });
        answers.set(`child-${path}`, answer);
        return { ...snap(`child-${path}`, ""), lifecycle: "running", outcome: null, result: null };
      }
      const id = String((spec as { childRunId?: string }).childRunId);
      return snap(id, answers.get(id) ?? "");
    },
    write: async (write) => {
      log.writes.push(write);
      if (refuse.has(write.path)) throw new Error("not written (denied)");
      files.set(write.path, write.newText);
    },
    read: (path) => (files.has(path) ? { text: files.get(path) as string } : { reason: "gone" }),
    show: async () => {},
  };
  return { host, log };
}

it("groups diagnostics by file, heaviest first, and counts what the cap leaves", () => {
  const { groups, left } = groupByFile(
    [finding("a.ts", "warning"), finding("b.ts"), finding("b.ts"), finding("c.ts", "hint")],
    2,
  );
  expect(groups.map((g) => g.path)).toEqual(["b.ts", "a.ts"]);
  expect(groups[0]?.findings).toHaveLength(2);
  expect(left).toBe(1);
});

it("fans out one helper per file within the cap; an approved file is written, a refused one is untouched", async () => {
  const files = new Map([
    ["a.ts", "A"],
    ["b.ts", "B"],
    ["c.ts", "C"],
  ]);
  const { host, log } = harness({ files, refuse: new Set(["b.ts"]) });
  const summary = await fixFleet(
    host,
    "run",
    "inv",
    [finding("a.ts"), finding("b.ts"), finding("c.ts")],
    on,
    new AbortController().signal,
  );
  expect(log.starts).toHaveLength(3);
  expect(log.peak).toBeLessThanOrEqual(2);
  expect(files.get("a.ts")).toBe("A // fixed");
  expect(files.get("b.ts")).toBe("B");
  expect(summary).toContain("2 fixed, 1 refused");
});

it("refuses before any helper starts when the files exceed the host's helper limits, and starts them when they fit", async () => {
  const files = new Map([
    ["a.ts", "A"],
    ["b.ts", "B"],
    ["c.ts", "C"],
  ]);
  const all = [finding("a.ts"), finding("b.ts"), finding("c.ts")];
  const tight = harness({ files, limits: { active: 1, queued: 1 } });
  const text = await fixFleet(tight.host, "run", "inv", all, on, new AbortController().signal);
  expect(text).toContain("host allows 2");
  expect(tight.log.starts).toHaveLength(0);
  const roomy = harness({ files, limits: { active: 1, queued: 2 } });
  await fixFleet(roomy.host, "run", "inv", all, on, new AbortController().signal);
  expect(roomy.log.starts).toHaveLength(3);
  expect(roomy.log.peak).toBe(1);
});

it("refuses up front when the host allows no active helper, and starts them when it allows one", async () => {
  const files = new Map([["a.ts", "A"]]);
  const none = harness({ files, limits: { active: 0, queued: 4 } });
  const text = await fixFleet(
    none.host,
    "run",
    "inv",
    [finding("a.ts")],
    on,
    new AbortController().signal,
  );
  expect(text).toContain("no active helpers");
  expect(none.log.starts).toHaveLength(0);
  const one = harness({ files, limits: { active: 1, queued: 0 } });
  await fixFleet(one.host, "run", "inv", [finding("a.ts")], on, new AbortController().signal);
  expect(one.log.starts).toHaveLength(1);
});

it("refuses a fixer role that can change files itself, and starts one that only reads", async () => {
  const files = new Map([["a.ts", "A"]]);
  const run = (tools: unknown[]) => {
    const setup = harness({ files, tools });
    return fixFleet(
      setup.host,
      "run",
      "inv",
      [finding("a.ts")],
      on,
      new AbortController().signal,
    ).then((text) => ({ text, starts: setup.log.starts.length }));
  };
  const edits = await run([
    { kind: "core", id: "read" },
    { kind: "core", id: "edit" },
  ]);
  expect(edits.text).toContain("not read-only");
  expect(edits.starts).toBe(0);
  const mcp = await run([{ kind: "mcp", selectionId: "s", toolId: "t" }]);
  expect(mcp.starts).toBe(0);
  const reads = await run([{ kind: "core", id: "read" }]);
  expect(reads.starts).toBe(1);
});

it("writes nothing for a file whose turn comes after the press was stopped", async () => {
  const files = new Map([["a.ts", "A"]]);
  const stop = new AbortController();
  const { host, log } = harness({ files });
  const effect = host.effect.bind(host);
  host.effect = async (spec) => {
    const done = await effect(spec);
    if (spec.kind === "child.start") stop.abort();
    return done;
  };
  await fixFleet(host, "run", "inv", [finding("a.ts")], on, stop.signal);
  expect(log.writes).toHaveLength(0);
});

it("a file edited while its helper worked is not written over", async () => {
  const files = new Map([["a.ts", "A"]]);
  const { host, log } = harness({ files });
  const read = host.read.bind(host);
  let reads = 0;
  host.read = (path) => (++reads > 1 ? { text: "changed" } : read(path));
  const summary = await fixFleet(
    host,
    "run",
    "inv",
    [finding("a.ts")],
    on,
    new AbortController().signal,
  );
  expect(log.writes).toHaveLength(0);
  expect(summary).toContain("1 refused");
});

it("the progress rows say what each file is waiting for", async () => {
  const files = new Map([["a.ts", "A"]]);
  const { host } = harness({ files });
  const phases: string[] = [];
  host.show = async (rows: readonly Row[]) => void phases.push(rows.map((r) => r.phase).join());
  await fixFleet(host, "run", "inv", [finding("a.ts")], on, new AbortController().signal);
  expect(phases).toEqual(expect.arrayContaining(["fixing", "approval", "fixed"]));
});
