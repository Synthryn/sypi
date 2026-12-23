import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Changes } from "../src/changes.ts";
import { EditedFiles } from "../src/check.ts";
import { DEFAULT_LIMITS, type Limits } from "../src/limits.ts";
import { ToolNotes } from "../src/tool-notes.ts";
import type { PluginRunScope } from "@synthryn/sypi/sdk/hooks";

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
// A language server slow to start must not turn a finding into "unavailable".
const on: Limits = {
  ...DEFAULT_LIMITS,
  diagnosticsOnEdit: true,
  diagnosticsOnWrite: true,
  diagnosticsBudgetMs: 60_000,
};
const scope = (runId: string, sessionId = "s") => ({ sessionId, runId }) as never;
const root = { kind: "root" } as const;
const child = {
  kind: "child",
  owner: { origin: "o", packageId: "p", contributionId: "c" },
} as const;
const read = (path: string) => ({ kind: "read", callId: "c", path, range: null }) as never;
const noop = () => undefined;
const signal = () => new AbortController().signal;
let serial = 0;
const fresh = (settleMs = 0) => {
  const changes = new Changes(workspace);
  return { changes, notes: new ToolNotes(backend(), new EditedFiles(), changes, settleMs) };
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
  at = Date.now(),
) => {
  writeFileSync(join(workspace, file), content);
  changes.record(join(workspace, file), at);
  notes.sync(limits);
  notes.finished(
    scope(runId),
    { name, outcome: "completed", durationMs: 5, files: 1, lines: 1 },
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
  change(t, "k3", "edit", "d.ts", "ERR:Child\nERR:Again\nERR:Root\n", quiet, Date.now() + 5000);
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
    t.notes.finished(scope("n1"), { name, outcome, durationMs: 5, files: 1, lines: 1 }, at);
  expect(await note(t, "n1", on)).toBe("");
});

it("the watcher runs only while a check is on and hears a real file write", async () => {
  const changes = new Changes(workspace);
  try {
    changes.sync(true);
    expect(changes.running).toBe(true);
    const before = Date.now() - 1;
    const heard = async (): Promise<string[]> => {
      for (let tries = 0; changes.running; tries++) {
        // A watcher needs a moment to be live, so the file is rewritten until it is heard.
        writeFileSync(join(workspace, "live.ts"), `x${String(tries)}\n`);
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

it("an observer delivery still being handled, or arriving while the request waits, is in that request's note", async () => {
  const t = fresh(50);
  let release: () => void = noop;
  t.notes.track(
    scope("l1"),
    new Promise<void>((done) => {
      release = done;
    }),
  );
  const pending = note(t, "l1", on);
  change(t, "l1", "edit", "late.ts", "ERR:Late\n", on);
  release();
  expect(await pending).toContain("late.ts:1 E Late");
  // Arriving during the settle wait of a request that already has a window.
  change(t, "l2", "edit", "first.ts", "ERR:First\n", on);
  const settling = note(t, "l2", on);
  change(t, "l2", "edit", "second.ts", "ERR:Second\n", on);
  const text = await settling;
  expect(text).toContain("E First");
  expect(text).toContain("E Second");
  expect(await note(t, "l2", on)).toBe("");
});

it("concurrent asks of one request share one note", async () => {
  const t = fresh(20);
  change(t, "q1", "edit", "once.ts", "ERR:Once\n", on);
  const same = { sessionId: "s", runId: "q1" } as never;
  const ask = () => t.notes.note(same, root, "req-same", on, signal());
  const [a, b] = await Promise.all([ask(), ask()]);
  expect(a).toContain("E Once");
  expect(b).toBe(a);
});

it("a finished call arriving after the request started is in that note; a run with no write does not wait", async () => {
  const t = fresh();
  await note(t, "w1", on);
  writeFileSync(join(workspace, "late-finish.ts"), "ERR:Tail\n");
  t.changes.record(join(workspace, "late-finish.ts"), Date.now());
  const pending = note(t, "w1", on);
  t.notes.finished(
    scope("w1"),
    { name: "edit", outcome: "completed", durationMs: 5, files: 1, lines: 1 },
    Date.now(),
  );
  expect(await pending).toContain("late-finish.ts:1 E Tail");
  await note(t, "w2", on);
  const armed = vi.spyOn(AbortSignal, "timeout");
  expect(await note(t, "w2", on)).toBe("");
  expect(armed).not.toHaveBeenCalled();
  armed.mockRestore();
});

it("a window left by an ended run is not reported to the session's next run", async () => {
  const t = fresh();
  change(t, "e1", "edit", "left.ts", "ERR:Left\n", on);
  expect(await note(t, "e2", on)).toBe("");
  expect(await note(t, "e1", on)).toBe("");
  change(t, "e3", "edit", "kept.ts", "ERR:Kept\n", on);
  expect(await note(t, "e3", on)).toContain("E Kept");
});

it("a file changed in a window stays there after someone else changes it again", () => {
  const changes = new Changes(workspace);
  const file = join(workspace, "again.ts");
  changes.record(file, 1000);
  changes.record(file, 9000);
  expect(changes.within(900, 1100)).toEqual([file]);
  expect(changes.within(900, 1100, [{ from: 950, to: 1050 }])).toEqual([]);
  expect(changes.within(900, 1100, [{ from: 2000, to: 3000 }])).toEqual([file]);
});

it("with subagent checks off, a change heard during another run's window is not the main run's", async () => {
  const t = fresh();
  const quiet = { ...on, diagnosticsSubagentEdits: false };
  const base = Date.now();
  const finish = (runId: string, durationMs: number, at: number) =>
    t.notes.finished(
      scope(runId),
      { name: "edit", outcome: "completed", durationMs, files: 1, lines: 1 },
      at,
    );
  writeFileSync(join(workspace, "kid.ts"), "ERR:Kid\n");
  t.changes.record(join(workspace, "kid.ts"), base);
  finish("kid", 5, base + 5);
  writeFileSync(join(workspace, "mine2.ts"), "ERR:Mine\n");
  t.changes.record(join(workspace, "mine2.ts"), base + 1900);
  finish("main", 2000, base + 2000);
  const text = await note(t, "main", quiet);
  expect(text).toContain("mine2.ts:1 E Mine");
  expect(text).not.toContain("kid.ts");
  // Control: with subagent checks on, the same window also reports the other run's file.
  const loud = fresh();
  writeFileSync(join(workspace, "kid.ts"), "ERR:Kid\n");
  loud.changes.record(join(workspace, "kid.ts"), base);
  loud.notes.finished(
    scope("kid"),
    { name: "edit", outcome: "completed", durationMs: 5, files: 1, lines: 1 },
    base + 5,
  );
  loud.changes.record(join(workspace, "mine2.ts"), base + 1900);
  loud.notes.finished(
    scope("main"),
    { name: "edit", outcome: "completed", durationMs: 2000, files: 1, lines: 1 },
    base + 2000,
  );
  expect(await note(loud, "main", on)).toContain("kid.ts:1 E Kid");
});

it("a file reached through a symlink to a folder outside the workspace is never checked", async () => {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "sypi-outside-")));
  try {
    writeFileSync(join(outside, "secret.ts"), "ERR:Outside\n");
    symlinkSync(outside, join(workspace, "linked"));
    const t = fresh();
    t.changes.record(join(workspace, "linked", "secret.ts"), Date.now());
    change(t, "y1", "edit", "inside.ts", "ERR:Inside\n", on);
    const text = await note(t, "y1", on);
    expect(text).toContain("inside.ts:1 E Inside");
    expect(text).not.toContain("Outside");
  } finally {
    rmSync(outside, { recursive: true, force: true });
    rmSync(join(workspace, "linked"), { force: true });
  }
});

it("a watcher that cannot start is retried only after a growing delay", () => {
  let now = 0;
  const missing = join(workspace, "no-such-folder");
  const changes = new Changes(missing, () => now);
  changes.sync(true);
  expect(changes.running).toBe(false);
  mkdirSync(missing);
  now = 500;
  changes.sync(true);
  expect(changes.running).toBe(false);
  now = 1000;
  changes.sync(true);
  expect(changes.running).toBe(true);
  changes.stop();
  rmSync(missing, { recursive: true, force: true });
});

it("without a native recursive watcher, top-level files and folders (also new ones) are heard, skipped folders are not", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sypi-linux-")));
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "node_modules"));
  const changes = new Changes(dir, Date.now, false);
  const before = Date.now() - 1;
  // A watcher needs a moment to be live and a new folder is adopted when its creation is heard,
  // so the files are rewritten until every wanted one is heard.
  const heard = async (wanted: string[], later = false): Promise<string[]> => {
    for (let tries = 0; changes.running; tries++) {
      if (later) mkdirSync(join(dir, "later"), { recursive: true });
      for (const file of [...wanted, join(dir, "node_modules", "dep.ts")])
        writeFileSync(file, `x${String(tries)}\n`, { flag: "w" });
      await new Promise((done) => setTimeout(done, 50));
      const found = changes.within(before, Date.now() + 1000);
      if (wanted.every((file) => found.includes(file))) return found;
    }
    return [];
  };
  try {
    changes.sync(true);
    const found = await heard([join(dir, "top.ts"), join(dir, "src", "deep.ts")]);
    expect(found).toContain(join(dir, "src", "deep.ts"));
    expect(found).not.toContain(join(dir, "node_modules", "dep.ts"));
    expect(await heard([join(dir, "later", "new.ts")], true)).toContain(
      join(dir, "later", "new.ts"),
    );
  } finally {
    changes.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
