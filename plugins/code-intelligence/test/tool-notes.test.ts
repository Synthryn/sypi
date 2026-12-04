import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Changes } from "../src/changes.ts";
import { EditedFiles } from "../src/check.ts";
import { DEFAULT_LIMITS, type Limits } from "../src/limits.ts";
import { ToolNotes } from "../src/tool-notes.ts";
import type { PluginRunScope } from "sypi/sdk/hooks";

let workspace = "";
beforeAll(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-tool-notes-")));
});
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

/** Every line holding `ERR:<text>` is an error with that text; nothing else is reported. */
const backend = () => ({
  workspace,
  invoke: (_method: string, input: { file?: string }) => {
    const text = readFileSync(resolve(workspace, input.file ?? ""), "utf8");
    return Promise.resolve({
      items: text.split("\n").flatMap((row, line) => {
        const found = /ERR:(\w+)/u.exec(row);
        return found
          ? [{ range: { start: { line } }, code: "E", severity: 1, message: found[1] }]
          : [];
      }),
    });
  },
});
const on: Limits = { ...DEFAULT_LIMITS, diagnosticsOnEdit: true, diagnosticsOnWrite: true };
const scope = (runId: string, sessionId = "s") => ({ sessionId, runId }) as never;
const root = { kind: "root" } as const;
const child = {
  kind: "child",
  owner: { origin: "o", packageId: "p", contributionId: "c" },
} as const;
const read = (path: string) => ({ kind: "read", callId: "c", path, range: null }) as never;
const signal = () => new AbortController().signal;
let serial = 0;
const fresh = () => {
  const changes = new Changes(workspace);
  return { changes, notes: new ToolNotes(backend(), new EditedFiles(), changes, 0) };
};
type Fresh = ReturnType<typeof fresh>;
/** The file is changed on disk as the watcher would hear it, then the host reports the call finished. */
const change = (
  { changes, notes }: Fresh,
  runId: string,
  name: "edit" | "write",
  file: string,
  content: string,
  limits: Limits,
) => {
  writeFileSync(join(workspace, file), content);
  const at = Date.now();
  changes.record(join(workspace, file), at);
  notes.finished(
    scope(runId),
    { name, outcome: "completed", durationMs: 5, files: 1, lines: 1 },
    limits,
    at,
  );
};
const note = ({ notes }: Fresh, runId: string, limits: Limits, run: PluginRunScope = root) =>
  notes.note(scope(runId), run, `req-${String(++serial)}`, limits, signal());

it("an edit that introduces an error puts it in the run's next request; a clean edit adds nothing", async () => {
  const t = fresh();
  change(t, "r1", "edit", "a.ts", "ok\nERR:Broken\n", on);
  const text = await note(t, "r1", on);
  expect(text).toContain("New errors after your edits:");
  expect(text).toContain("a.ts:2 E Broken");
  change(t, "r2", "edit", "a.ts", "fine again\n", on);
  expect(await note(t, "r2", on)).toBe("");
});

it("an unchanged problem is not repeated, unless dedupe is off; a new one is reported alone", async () => {
  const t = fresh();
  const run = (limits: Limits, content: string, id: string) => {
    change(t, id, "edit", "b.ts", content, limits);
    return note(t, id, limits);
  };
  expect(await run(on, "ERR:One\n", "d1")).toContain("b.ts:1 E One");
  expect(await run(on, "ERR:One \nmore\n", "d2")).toBe("");
  const added = await run(on, "ERR:One\nERR:Two\n", "d3");
  expect(added).toContain("E Two");
  expect(added).not.toContain("E One");
  const loud = { ...on, diagnosticsDedupe: false };
  const repeated = await run(loud, "ERR:One\nERR:Two\nx\n", "d4");
  expect(repeated).toContain("Errors after your edits:");
  expect(repeated).toContain("E One");
  expect(repeated).toContain("E Two");
});

it("writes and edits are switched independently, and nothing is checked with both off", async () => {
  const t = fresh();
  const onlyWrite = { ...DEFAULT_LIMITS, diagnosticsOnWrite: true };
  change(t, "w1", "edit", "c.ts", "ERR:Edit\n", onlyWrite);
  expect(await note(t, "w1", onlyWrite)).toBe("");
  change(t, "w2", "write", "c.ts", "ERR:Edit\nERR:Write\n", onlyWrite);
  expect(await note(t, "w2", onlyWrite)).toContain("E Write");
  change(t, "w3", "write", "c.ts", "ERR:Other\n", DEFAULT_LIMITS);
  expect(await note(t, "w3", DEFAULT_LIMITS)).toBe("");
  expect(t.changes.running).toBe(false);
});

it("a subagent's change is checked for that subagent unless the setting is off", async () => {
  const t = fresh();
  change(t, "k1", "edit", "d.ts", "ERR:Child\n", on);
  expect(await note(t, "k1", on, child)).toContain("E Child");
  const quiet = { ...on, diagnosticsSubagentEdits: false };
  change(t, "k2", "edit", "d.ts", "ERR:Child\nERR:Again\n", quiet);
  expect(await note(t, "k2", quiet, child)).toBe("");
  change(t, "k3", "edit", "d.ts", "ERR:Child\nERR:Again\nERR:Root\n", quiet);
  expect(await note(t, "k3", quiet)).toContain("E Root");
});

it("only files changed while the run's own write or edit ran are checked, never ignored folders", async () => {
  const t = fresh();
  writeFileSync(join(workspace, "other.ts"), "ERR:Elsewhere\n");
  t.changes.record(join(workspace, "other.ts"), Date.now() - 60000);
  mkdirSync(join(workspace, "node_modules"), { recursive: true });
  writeFileSync(join(workspace, "node_modules", "dep.ts"), "ERR:Dependency\n");
  t.changes.record(join(workspace, "node_modules", "dep.ts"), Date.now());
  t.changes.record(resolve(workspace, "..", "outside.ts"), Date.now());
  change(t, "e1", "edit", "mine.ts", "ERR:Mine\n", on);
  const text = await note(t, "e1", on);
  expect(text).toContain("mine.ts:1 E Mine");
  expect(text).not.toContain("other.ts");
  expect(text).not.toContain("dep.ts");
  expect(text).not.toContain("outside");
});

it("a failed call, or a call that is not a write or edit, leaves nothing to check", async () => {
  const t = fresh();
  writeFileSync(join(workspace, "f.ts"), "ERR:Failed\n");
  const at = Date.now();
  t.changes.record(join(workspace, "f.ts"), at);
  for (const [name, outcome] of [
    ["edit", "failed"],
    ["command", "completed"],
  ] as const)
    t.notes.finished(scope("n1"), { name, outcome, durationMs: 5, files: 1, lines: 1 }, on, at);
  expect(await note(t, "n1", on)).toBe("");
});

it("the watcher runs only while a check is on and hears a real file write", async () => {
  const changes = new Changes(workspace);
  try {
    changes.sync(true);
    expect(changes.running).toBe(true);
    const before = Date.now() - 1;
    writeFileSync(join(workspace, "live.ts"), "x\n");
    const heard = async (): Promise<string[]> => {
      for (let tries = 0; tries < 40; tries++) {
        const found = changes.within(before, Date.now() + 1000);
        if (found.includes(join(workspace, "live.ts"))) return found;
        await new Promise((done) => setTimeout(done, 50));
      }
      return [];
    };
    expect(await heard()).toContain(join(workspace, "live.ts"));
    changes.sync(false);
    expect(changes.running).toBe(false);
  } finally {
    changes.stop();
  }
});

it("a large file the agent read gets its outline once, and only when the setting is on", async () => {
  const t = fresh();
  const { notes } = t;
  const big = `${"# filler\n".repeat(3000)}def target(a, b):\n    return a\n`;
  writeFileSync(join(workspace, "big.py"), big);
  writeFileSync(join(workspace, "small.py"), "def tiny(): pass\n");
  const off = DEFAULT_LIMITS;
  notes.watchRead(scope("o0"), read("big.py"), off);
  expect(await note(t, "o0", off)).toBe("");
  const reading = { ...DEFAULT_LIMITS, outlineOnRead: true };
  notes.watchRead(scope("o1"), read("big.py"), reading);
  notes.watchRead(scope("o1"), read("small.py"), reading);
  const text = await note(t, "o1", reading);
  expect(text).toContain("Outline of big.py");
  expect(text).toContain("3001 function def target(a, b)");
  expect(text).not.toContain("tiny");
  notes.watchRead(scope("o2"), read("big.py"), reading);
  expect(await note(t, "o2", reading)).toBe("");
});
