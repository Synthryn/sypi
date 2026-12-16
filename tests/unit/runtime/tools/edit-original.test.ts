import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
