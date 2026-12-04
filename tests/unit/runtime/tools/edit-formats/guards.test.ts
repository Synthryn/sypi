import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openJournal } from "../../../../../packages/runtime/src/storage/journal.ts";
import {
  clearRunEditFormat,
  type EditFormat,
  type EditGuards,
  setRunEditFormat,
} from "../../../../../packages/runtime/src/tools/edit-formats/index.ts";
import { createManagedFileTools } from "../../../../../packages/runtime/src/tools/managed-files.ts";

const revisionOf = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const OFF: EditGuards = {
  fuzzy: null,
  generatedNudge: "none",
  generatedBlock: "none",
  requireRead: false,
};
const ZEROS = `sha256:${"0".repeat(64)}`;

let serial = 0;
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

async function setup(
  format: EditFormat,
  files: Readonly<Record<string, string>>,
  guards: Partial<EditGuards> = {},
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-edit-guards-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(workspace, name)), { recursive: true });
    writeFileSync(join(workspace, name), content);
  }
  const journal = await openJournal(join(root, "journal.sqlite"));
  const scope = {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "edit",
  };
  const execution = {
    profileId: "work",
    runId: `guards-${++serial}`,
    generation: "g",
    configRevision: "1",
  };
  await journal.admit({ scope, payload: { text: "edit" } });
  setRunEditFormat(execution.runId, format, false, { ...OFF, ...guards });
  const asked = { edits: 0, writes: 0 };
  const tools = await createManagedFileTools({
    root: workspace,
    scope,
    execution,
    policy: {
      grants: [{ id: "g", directory: ".", operations: ["read", "edit", "write"] }],
    },
    journal,
    owner: {
      requestRead: async () => ({ approvalId: "ok" }),
      requestEdit: async () => {
        asked.edits++;
        return { approvalId: "ok" };
      },
      requestWrite: async (request) => {
        asked.writes++;
        return { approvalId: "ok", approvalBinding: request.approvalBinding };
      },
      isRevoked: () => false,
      isRevokedNow: () => false,
    },
  });
  stops.push(() => {
    clearRunEditFormat(execution.runId);
    rmSync(root, { recursive: true, force: true });
  });
  let calls = 0;
  const callId = () => `c-${++calls}`;
  return {
    tools,
    asked,
    file: (name: string) => readFileSync(join(workspace, name), "utf8"),
    put: (name: string, content: string) => writeFileSync(join(workspace, name), content),
    exists: (name: string) => existsSync(join(workspace, name)),
    read: (path: string) => tools.read({ callId: callId(), path }),
    edit: (path: string, text: string, replacement: string) =>
      tools.edit({ callId: callId(), path, expectedRevision: revisionOf(text), replacement }),
    write: (path: string, content: string, expectedRevision: string) => {
      if (!tools.write) throw new Error("write is not available");
      return tools.write({ callId: callId(), path, mode: "replace", expectedRevision, content });
    },
  };
}

const NOTES = "one\ntwo\nthree\n";
const TWO_TO_UPPER = "@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three";

describe("an edit that changes nothing", () => {
  it("is answered before any approval is asked", async () => {
    const ctx = await setup("whole", { "notes.txt": NOTES });
    expect(await ctx.edit("notes.txt", NOTES, NOTES)).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("no change"),
    });
    expect(await ctx.write("notes.txt", NOTES, revisionOf(NOTES))).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("no change"),
    });
    expect(ctx.asked).toEqual({ edits: 0, writes: 0 });
    // Control: a real change is asked about and applied.
    expect(await ctx.edit("notes.txt", NOTES, "one\n2\nthree\n")).toMatchObject({
      status: "completed",
    });
    expect(ctx.asked.edits).toBe(1);
  });

  it("covers a patch that leaves the text as it was", async () => {
    const ctx = await setup("patch", { "notes.txt": NOTES });
    const result = await ctx.edit("notes.txt", NOTES, "@@ -1,3 +1,3 @@\n one\n-two\n+two\n three");
    expect(result).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("no change"),
    });
    expect(ctx.asked.edits).toBe(0);
  });
});

describe("fuzzy matching", () => {
  const spaced = "one\n  two\nthree\n";

  it("is off unless the run turns it on", async () => {
    const ctx = await setup("patch", { "notes.txt": spaced });
    expect(await ctx.edit("notes.txt", spaced, TWO_TO_UPPER)).toMatchObject({ status: "rejected" });
    expect(ctx.file("notes.txt")).toBe(spaced);
  });

  it("accepts the single place that matches apart from whitespace", async () => {
    const ctx = await setup("patch", { "notes.txt": spaced }, { fuzzy: 0.95 });
    expect(await ctx.edit("notes.txt", spaced, TWO_TO_UPPER)).toMatchObject({
      status: "completed",
    });
    expect(ctx.file("notes.txt")).toBe("one\nTWO\nthree\n");
  });

  it("refuses when several places match", async () => {
    const twice = "a\n  x\nb\n\na\n  x\nb\n";
    const ctx = await setup("patch", { "notes.txt": twice }, { fuzzy: 0.95 });
    const result = await ctx.edit("notes.txt", twice, "@@ -20,3 +20,3 @@\n a\n-x\n+y\n b");
    expect(result).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("ambiguous"),
    });
    expect(ctx.file("notes.txt")).toBe(twice);
  });

  it("applies to search and replace blocks too", async () => {
    const block = "<<<<<<< SEARCH\none\ntwo\nthree\n=======\none\nTWO\nthree\n>>>>>>> REPLACE";
    const off = await setup("replace", { "notes.txt": spaced });
    expect(await off.edit("notes.txt", spaced, block)).toMatchObject({ status: "rejected" });
    const on = await setup("replace", { "notes.txt": spaced }, { fuzzy: 0.95 });
    expect(await on.edit("notes.txt", spaced, block)).toMatchObject({ status: "completed" });
    expect(on.file("notes.txt")).toBe("one\nTWO\nthree\n");
  });
});

describe("generated files", () => {
  const lock = '{ "lockfileVersion": 3 }\n';
  const headed = "// @generated by tool\nconst a = 1;\n";

  it("nudges: the edit goes ahead with a caution for the model", async () => {
    const ctx = await setup(
      "whole",
      { "package-lock.json": lock, "a.ts": headed },
      { generatedNudge: "both" },
    );
    expect(await ctx.edit("package-lock.json", lock, '{ "lockfileVersion": 4 }\n')).toMatchObject({
      status: "completed",
      notice: expect.stringContaining("generated"),
    });
    expect(await ctx.edit("a.ts", headed, "// @generated by tool\nconst a = 2;\n")).toMatchObject({
      status: "completed",
      notice: expect.stringContaining("@generated"),
    });
  });

  it("blocks: the edit is refused before approval and the file is untouched", async () => {
    const ctx = await setup(
      "whole",
      { "package-lock.json": lock, "plain.ts": "const a = 1;\n" },
      { generatedBlock: "both" },
    );
    expect(await ctx.edit("package-lock.json", lock, "{}\n")).toMatchObject({ status: "rejected" });
    expect(ctx.asked.edits).toBe(0);
    expect(ctx.file("package-lock.json")).toBe(lock);
    // Control: an ordinary file is edited normally and carries no caution.
    const plain = await ctx.edit("plain.ts", "const a = 1;\n", "const a = 2;\n");
    expect(plain).toMatchObject({ status: "completed" });
    expect(plain).not.toHaveProperty("notice");
  });

  it("covers writes: a new lock file is refused when blocking, allowed when off", async () => {
    const blocked = await setup("whole", { "notes.txt": NOTES }, { generatedBlock: "both" });
    expect(
      await blocked.tools.write?.({
        callId: "w",
        path: "yarn.lock",
        mode: "create",
        expectedRevision: null,
        content: "x\n",
      }),
    ).toMatchObject({ status: "rejected" });
    expect(blocked.exists("yarn.lock")).toBe(false);
    const off = await setup("whole", { "notes.txt": NOTES });
    expect(
      await off.tools.write?.({
        callId: "w",
        path: "yarn.lock",
        mode: "create",
        expectedRevision: null,
        content: "x\n",
      }),
    ).toMatchObject({ status: "completed" });
  });
});

describe("generated file kinds", () => {
  const lock = '{ "lockfileVersion": 3 }\n';
  const headed = "// @generated by tool\nconst a = 1;\n";
  const files = { "package-lock.json": lock, "a.ts": headed, "plain.ts": "const a = 1;\n" };
  const edits = (ctx: Awaited<ReturnType<typeof setup>>) =>
    Promise.all([
      ctx.edit("package-lock.json", lock, "{}\n"),
      ctx.edit("a.ts", headed, "// @generated by tool\nconst a = 2;\n"),
    ]);

  it.each([
    ["lockfiles", "rejected", "completed"],
    ["headers", "completed", "rejected"],
    ["both", "rejected", "rejected"],
    ["none", "completed", "completed"],
  ] as const)("blocking %s", async (kinds, lockStatus, headStatus) => {
    const ctx = await setup("whole", files, { generatedBlock: kinds });
    const [byName, byHeader] = await edits(ctx);
    expect(byName.status).toBe(lockStatus);
    expect(byHeader.status).toBe(headStatus);
    // Control: an ordinary file is never touched by the block.
    expect(await ctx.edit("plain.ts", "const a = 1;\n", "const a = 2;\n")).toMatchObject({
      status: "completed",
    });
  });

  it("nudging one kind leaves the other kind unflagged", async () => {
    const ctx = await setup("whole", files, { generatedNudge: "lockfiles" });
    const [lockResult, headResult] = await edits(ctx);
    expect(lockResult).toMatchObject({ status: "completed", notice: expect.any(String) });
    expect(headResult).toMatchObject({ status: "completed" });
    expect(headResult).not.toHaveProperty("notice");
  });

  it("a blocked kind wins over the same kind nudged, and the nudge still covers the rest", async () => {
    const ctx = await setup("whole", files, {
      generatedNudge: "both",
      generatedBlock: "lockfiles",
    });
    const [lockResult, headResult] = await edits(ctx);
    expect(lockResult).toMatchObject({ status: "rejected" });
    expect(headResult).toMatchObject({ status: "completed", notice: expect.any(String) });
  });
});

describe("requiring a read before an edit", () => {
  const guarded = { requireRead: true };

  it("refuses lines that were not read and allows them once read", async () => {
    const ctx = await setup("patch", { "notes.txt": NOTES }, guarded);
    expect(await ctx.edit("notes.txt", NOTES, TWO_TO_UPPER)).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("not read"),
    });
    expect(ctx.file("notes.txt")).toBe(NOTES);
    expect(await ctx.read("notes.txt")).toMatchObject({ status: "completed" });
    expect(await ctx.edit("notes.txt", NOTES, TWO_TO_UPPER)).toMatchObject({ status: "completed" });
  });

  it("counts only the lines a ranged read showed", async () => {
    const ctx = await setup("patch", { "notes.txt": NOTES }, guarded);
    expect(await ctx.read("notes.txt:1-2")).toMatchObject({ status: "completed" });
    expect(await ctx.edit("notes.txt", NOTES, "@@ -2,2 +2,2 @@\n two\n-three\n+3")).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("3"),
    });
    expect(await ctx.edit("notes.txt", NOTES, TWO_TO_UPPER)).toMatchObject({ status: "completed" });
  });

  it("keeps what was read through the agent's own edits, and drops it when someone else changes the file", async () => {
    const ctx = await setup("patch", { "notes.txt": NOTES }, guarded);
    await ctx.read("notes.txt");
    const after = "one\nTWO\nthree\n";
    expect(await ctx.edit("notes.txt", NOTES, TWO_TO_UPPER)).toMatchObject({ status: "completed" });
    // The lines it just wrote are known without reading again.
    expect(
      await ctx.edit("notes.txt", after, "@@ -1,3 +1,3 @@\n one\n-TWO\n+Two\n three"),
    ).toMatchObject({ status: "completed" });
    // Another writer changes the file: the earlier read no longer covers it.
    const outside = "one\nTwo\nthree\nfour\n";
    ctx.put("notes.txt", outside);
    expect(await ctx.edit("notes.txt", outside, "@@ -2,2 +2,2 @@\n Two\n-three\n+3")).toMatchObject(
      {
        status: "rejected",
        reason: expect.stringContaining("not read"),
      },
    );
  });

  it("is not applied when the run does not ask for it", async () => {
    const ctx = await setup("patch", { "notes.txt": NOTES });
    expect(await ctx.edit("notes.txt", NOTES, TWO_TO_UPPER)).toMatchObject({ status: "completed" });
  });
});

const patch = (...sections: string[]) =>
  ["*** Begin Patch", ...sections, "*** End Patch"].join("\n");

describe("the patchset format", () => {
  const update = "*** Update File: notes.txt\n@@\n one\n-two\n+TWO\n three";
  const add = "*** Add File: made/new.txt\n+hello\n+world";
  const call = (ctx: Awaited<ReturnType<typeof setup>>, replacement: string) =>
    ctx.tools.edit({ callId: "set", path: "notes.txt", expectedRevision: ZEROS, replacement });

  it("adds and updates files in one call, asking about each", async () => {
    const ctx = await setup("patchset", { "notes.txt": NOTES, "made/keep.txt": "k\n" });
    const result = await call(ctx, patch(update, add));
    expect(result).toMatchObject({ status: "completed", operation: "edit" });
    expect(ctx.file("notes.txt")).toBe("one\nTWO\nthree\n");
    expect(ctx.file("made/new.txt")).toBe("hello\nworld\n");
    expect(ctx.asked).toEqual({ edits: 1, writes: 1 });
  });

  it("applies nothing when any file is refused", async () => {
    const ctx = await setup("patchset", { "notes.txt": NOTES });
    const bad = "*** Update File: notes.txt\n@@\n one\n-missing\n+x\n three";
    const result = await call(ctx, patch(add, bad));
    expect(result).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("notes.txt"),
    });
    expect(ctx.exists("made/new.txt")).toBe(false);
    expect(ctx.asked).toEqual({ edits: 0, writes: 0 });
  });

  it("refuses deleting a file, and refuses to add one that exists", async () => {
    const ctx = await setup("patchset", { "notes.txt": NOTES });
    expect(await call(ctx, patch("*** Delete File: notes.txt"))).toMatchObject({
      status: "rejected",
    });
    expect(ctx.file("notes.txt")).toBe(NOTES);
    expect(await call(ctx, patch("*** Add File: notes.txt\n+x"))).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("already exists"),
    });
  });

  it("refuses a patch that is not an envelope", async () => {
    const ctx = await setup("patchset", { "notes.txt": NOTES });
    expect(await call(ctx, update)).toMatchObject({ status: "rejected" });
    expect(await call(ctx, patch(update, update))).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("twice"),
    });
    // The same file under two spellings (a backslash is a separator) is still named twice.
    const nested = await setup("patchset", { "sub/notes.txt": NOTES });
    const first = update.replace("notes.txt", "sub/notes.txt");
    const second = update.replace("notes.txt", "sub\\notes.txt");
    expect(await call(nested, patch(first, second))).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("twice"),
    });
    expect(nested.file("sub/notes.txt")).toBe(NOTES);
    expect(await call(nested, patch(first))).toMatchObject({ status: "completed" });
  });
});
