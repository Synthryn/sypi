import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { EditedFiles } from "../src/check.ts";
import { DEFAULT_LIMITS, type Limits } from "../src/limits.ts";
import { ToolNotes } from "../src/tool-notes.ts";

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
const edit = (path: string) =>
  ({ kind: "edit", callId: "c", path, expectedRevision: "r", replacement: "x" }) as never;
const write = (path: string) =>
  ({
    kind: "write",
    callId: "c",
    path,
    mode: "replace",
    expectedRevision: null,
    content: "x",
  }) as never;
const read = (path: string) => ({ kind: "read", callId: "c", path, range: null }) as never;
const signal = () => new AbortController().signal;
let serial = 0;
const note = (notes: ToolNotes, runId: string, limits: Limits, sessionId = "s") =>
  notes.note(scope(runId, sessionId), `req-${String(++serial)}`, limits, signal());

it("an edit that introduces an error puts it in the run's next request; a clean edit adds nothing", async () => {
  const notes = new ToolNotes(backend(), new EditedFiles());
  writeFileSync(join(workspace, "a.ts"), "ok\n");
  notes.watch(scope("r1"), root, edit("a.ts"), on);
  writeFileSync(join(workspace, "a.ts"), "ok\nERR:Broken\n");
  const text = await note(notes, "r1", on);
  expect(text).toContain("New errors after your edits:");
  expect(text).toContain("a.ts:2 E Broken");
  notes.watch(scope("r2"), root, edit("a.ts"), on);
  writeFileSync(join(workspace, "a.ts"), "fine again\n");
  expect(await note(notes, "r2", on)).toBe("");
});

it("an unchanged problem is not repeated, unless dedupe is off; a new one is reported alone", async () => {
  const run = async (limits: Limits, content: string, id: string, notes: ToolNotes) => {
    notes.watch(scope(id), root, edit("b.ts"), limits);
    writeFileSync(join(workspace, "b.ts"), content);
    return note(notes, id, limits);
  };
  const notes = new ToolNotes(backend(), new EditedFiles());
  writeFileSync(join(workspace, "b.ts"), "start\n");
  expect(await run(on, "ERR:One\n", "d1", notes)).toContain("b.ts:1 E One");
  const again = await run(on, "ERR:One \nmore\n", "d2", notes);
  expect(again).toBe("");
  const added = await run(on, "ERR:One\nERR:Two\n", "d3", notes);
  expect(added).toContain("E Two");
  expect(added).not.toContain("E One");
  const loud = { ...on, diagnosticsDedupe: false };
  const repeated = await run(loud, "ERR:One\nERR:Two\nx\n", "d4", notes);
  expect(repeated).toContain("Errors after your edits:");
  expect(repeated).toContain("E One");
  expect(repeated).toContain("E Two");
});

it("writes and edits are switched independently, and nothing is checked with both off", async () => {
  const notes = new ToolNotes(backend(), new EditedFiles());
  writeFileSync(join(workspace, "c.ts"), "x\n");
  const onlyWrite = { ...DEFAULT_LIMITS, diagnosticsOnWrite: true };
  notes.watch(scope("w1"), root, edit("c.ts"), onlyWrite);
  writeFileSync(join(workspace, "c.ts"), "ERR:Edit\n");
  expect(await note(notes, "w1", onlyWrite)).toBe("");
  notes.watch(scope("w2"), root, write("c.ts"), onlyWrite);
  writeFileSync(join(workspace, "c.ts"), "ERR:Edit\nERR:Write\n");
  expect(await note(notes, "w2", onlyWrite)).toContain("E Write");
  const off = DEFAULT_LIMITS;
  notes.watch(scope("w3"), root, write("c.ts"), off);
  writeFileSync(join(workspace, "c.ts"), "ERR:Other\n");
  expect(await note(notes, "w3", off)).toBe("");
});

it("a subagent's change is checked for that subagent unless the setting is off", async () => {
  const notes = new ToolNotes(backend(), new EditedFiles());
  writeFileSync(join(workspace, "d.ts"), "x\n");
  notes.watch(scope("k1"), child, edit("d.ts"), on);
  writeFileSync(join(workspace, "d.ts"), "ERR:Child\n");
  expect(await note(notes, "k1", on)).toContain("E Child");
  const quiet = { ...on, diagnosticsSubagentEdits: false };
  notes.watch(scope("k2"), child, edit("d.ts"), quiet);
  writeFileSync(join(workspace, "d.ts"), "ERR:Child\nERR:Again\n");
  expect(await note(notes, "k2", quiet)).toBe("");
  notes.watch(scope("k3"), root, edit("d.ts"), quiet);
  writeFileSync(join(workspace, "d.ts"), "ERR:Child\nERR:Again\nERR:Root\n");
  expect(await note(notes, "k3", quiet)).toContain("E Root");
});

it("a patch set's files are each checked, a refused change is not, and an outside path is ignored", async () => {
  const notes = new ToolNotes(backend(), new EditedFiles());
  writeFileSync(join(workspace, "p1.ts"), "x\n");
  writeFileSync(join(workspace, "p2.ts"), "x\n");
  const patch = {
    kind: "edit",
    callId: "c",
    path: "p1.ts",
    expectedRevision: "r",
    replacement: [
      "*** Begin Patch",
      "*** Update File: p1.ts",
      "@@",
      "*** Add File: p2.ts",
      "+ERR:Added",
      "*** Update File: ../outside.ts",
      "*** End Patch",
    ].join("\n"),
  } as never;
  notes.watch(scope("s1"), root, patch, on);
  writeFileSync(join(workspace, "p2.ts"), "ERR:Added\n");
  const text = await note(notes, "s1", on);
  expect(text).toContain("p2.ts:1 E Added");
  expect(text).not.toContain("p1.ts");
  expect(text).not.toContain("outside");
});

it("a large file the agent read gets its outline once, and only when the setting is on", async () => {
  const notes = new ToolNotes(backend(), new EditedFiles());
  const big = `${"# filler\n".repeat(3000)}def target(a, b):\n    return a\n`;
  writeFileSync(join(workspace, "big.py"), big);
  writeFileSync(join(workspace, "small.py"), "def tiny(): pass\n");
  const off = DEFAULT_LIMITS;
  notes.watch(scope("o0"), root, read("big.py"), off);
  expect(await note(notes, "o0", off)).toBe("");
  const reading = { ...DEFAULT_LIMITS, outlineOnRead: true };
  notes.watch(scope("o1"), root, read("big.py"), reading);
  notes.watch(scope("o1"), root, read("small.py"), reading);
  const text = await note(notes, "o1", reading);
  expect(text).toContain("Outline of big.py");
  expect(text).toContain("3001 function def target(a, b)");
  expect(text).not.toContain("tiny");
  notes.watch(scope("o2"), root, read("big.py"), reading);
  expect(await note(notes, "o2", reading)).toBe("");
});
