import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";
import { retainedFileEditOriginal } from "../../../../packages/runtime/src/tools/managed-files/retained.ts";

it.each([false, true])(
  "retains receipt-bound edit diffs without rereading or rewriting the producer (credentials=%s)",
  async (credentials) => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-edit-original-"));
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const before = credentials ? "keep\nrefresh_token=opaque123\nend" : "keep\nold\nend";
    writeFileSync(join(workspace, "notes.txt"), before);
    const journal = await openJournal(join(root, "journal.sqlite"));
    const scope = {
      identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
      clientId: "c",
      submissionId: "edit",
    };
    const execution = { profileId: "work", runId: "run", generation: "g", configRevision: "1" };
    const policy = { grants: [{ id: "edit", directory: ".", operations: ["edit" as const] }] };
    const store = createOriginalStore({ directory: join(root, "originals"), scope, journal });
    try {
      await journal.admit({ scope, payload: { text: "edit" } });
      const tools = await createManagedFileTools({
        root: workspace,
        scope,
        execution,
        policy,
        journal,
        originalStore: store,
        owner: {
          requestEdit: async () => ({ approvalId: "approved" }),
          isRevoked: () => false,
          isRevokedNow: () => false,
        },
      });
      const args = {
        callId: "edit-notes",
        path: "notes.txt",
        expectedRevision: `sha256:${createHash("sha256").update(before).digest("hex")}`,
        replacement: credentials
          ? "keep\npassword=newOpaque456\nextra\nend"
          : "keep\nnew\nextra\nend",
      };
      expect(await tools.edit(args)).toMatchObject({ status: "completed", operation: "edit" });
      const effect = (await journal.readSubmission(scope))?.effects[0];
      if (!effect) throw new Error("edit receipt missing");
      const value = await store.read(effect);
      expect(value).toMatchObject({
        result: {
          operation: "edit",
          files: ["notes.txt"],
          added: 2,
          removed: 1,
          diff: credentials
            ? "--- notes.txt\n+++ notes.txt\n@@ -1,3 +1,4 @@\n keep\n-refresh_token=[redacted]\n+password=[redacted]\n+extra\n end"
            : "--- notes.txt\n+++ notes.txt\n@@ -1,3 +1,4 @@\n keep\n-old\n+new\n+extra\n end",
        },
      });
      if (!value) throw new Error("edit original missing");
      expect(JSON.stringify(value)).not.toContain("opaque123");
      expect(JSON.stringify(value)).not.toContain("newOpaque456");
      expect(
        retainedFileEditOriginal({
          value,
          effect,
          scope,
          profileId: "work",
          root: workspace,
          policy,
        })?.grantId,
      ).toBe("edit");
      expect(
        retainedFileEditOriginal({
          value,
          effect,
          scope,
          profileId: "other",
          root: workspace,
          policy,
        }),
      ).toBeUndefined();
      expect(
        retainedFileEditOriginal({
          value,
          effect,
          scope,
          profileId: "work",
          root: workspace,
          policy: { grants: [] },
        }),
      ).toBeUndefined();
      writeFileSync(join(workspace, "notes.txt"), "subsequent user edit");
      await expect(tools.edit(args)).rejects.toThrow(
        "effect identity was already recorded with different content",
      );
      expect(readFileSync(join(workspace, "notes.txt"), "utf8")).toBe("subsequent user edit");
      expect(await store.read(effect)).toEqual(value);
    } finally {
      await journal.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

const revision = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

it.skipIf(process.platform === "win32")(
  "keeps a 0664 file 0664 after an edit and a write",
  async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-edit-mode-"));
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const file = join(workspace, "notes.txt");
    writeFileSync(file, "old\n");
    chmodSync(file, 0o664);
    const journal = await openJournal(join(root, "journal.sqlite"));
    const scope = {
      identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
      clientId: "c",
      submissionId: "mode",
    };
    const previous = process.umask(0o022);
    try {
      await journal.admit({ scope, payload: { text: "edit" } });
      const tools = await createManagedFileTools({
        root: workspace,
        scope,
        execution: { profileId: "work", runId: "run", generation: "g", configRevision: "1" },
        policy: { grants: [{ id: "all", directory: ".", operations: ["edit", "write"] }] },
        journal,
        originalStore: createOriginalStore({ directory: join(root, "originals"), scope, journal }),
        owner: {
          requestEdit: async () => ({ approvalId: "approved" }),
          requestWrite: async ({ approvalBinding }) => ({
            approvalId: "approved",
            approvalBinding,
          }),
          isRevoked: () => false,
          isRevokedNow: () => false,
        },
      });
      expect(
        await tools.edit({
          callId: "e",
          path: "notes.txt",
          expectedRevision: revision("old\n"),
          replacement: "new\n",
        }),
      ).toMatchObject({ status: "completed" });
      expect(statSync(file).mode & 0o777).toBe(0o664);
      expect(
        await tools.write?.({
          callId: "w",
          path: "notes.txt",
          mode: "replace",
          expectedRevision: revision("new\n"),
          content: "newer\n",
        }),
      ).toMatchObject({ status: "completed" });
      expect(statSync(file).mode & 0o777).toBe(0o664);
    } finally {
      process.umask(previous);
      await journal.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("shows two separate changes as two hunks and masks secrets in both", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-edit-hunks-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const middle = Array.from({ length: 10 }, (_, i) => `m${i}`);
  const before = ["password=oneOpaque1", ...middle, "password=twoOpaque2", ""].join("\n");
  writeFileSync(join(workspace, "notes.txt"), before);
  const journal = await openJournal(join(root, "journal.sqlite"));
  const scope = {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "hunks",
  };
  const store = createOriginalStore({ directory: join(root, "originals"), scope, journal });
  try {
    await journal.admit({ scope, payload: { text: "edit" } });
    const tools = await createManagedFileTools({
      root: workspace,
      scope,
      execution: { profileId: "work", runId: "run", generation: "g", configRevision: "1" },
      policy: { grants: [{ id: "edit", directory: ".", operations: ["edit"] }] },
      journal,
      originalStore: store,
      owner: {
        requestEdit: async () => ({ approvalId: "approved" }),
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
    });
    await tools.edit({
      callId: "e",
      path: "notes.txt",
      expectedRevision: `sha256:${createHash("sha256").update(before).digest("hex")}`,
      replacement: before
        .replace("oneOpaque1", "threeOpaque3")
        .replace("twoOpaque2", "fourOpaque4"),
    });
    const effect = (await journal.readSubmission(scope))?.effects[0];
    if (!effect) throw new Error("edit receipt missing");
    const value = await store.read(effect);
    expect(value).toMatchObject({ result: { added: 2, removed: 2 } });
    expect(JSON.stringify(value).match(/@@ -/gu)).toHaveLength(2);
    expect(JSON.stringify(value)).not.toContain("Opaque");
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});
