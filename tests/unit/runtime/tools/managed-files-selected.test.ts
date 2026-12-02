import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";
import { type ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";

const sha = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

it("writes the text a hunk review kept instead of the model's replacement, and reports the review", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-file-selected-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  writeFileSync(join(workspace, "edit.txt"), "one\ntwo\n");
  writeFileSync(join(workspace, "replace.txt"), "one\ntwo\n");
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const scope: JournalScope = {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "selected",
  };
  const execution = { profileId: "p", runId: "run", generation: "g", configRevision: "config" };
  const selected = { replacement: "ONE\ntwo\n", review: "applied 1 of 2 hunks" };
  const owner: ManagedFileOwnerPort = {
    isRevoked: () => false,
    isRevokedNow: () => false,
    requestEdit: async () => ({ approvalId: "edit-approval", selected }),
    requestWrite: async (request) => ({
      approvalId: "write-approval",
      approvalBinding: request.approvalBinding,
      selected,
    }),
  };
  try {
    await journal.admit({ scope, payload: { text: "selected" } });
    const tools = await createManagedFileTools({
      root: workspace,
      execution,
      scope,
      journal,
      owner,
      policy: { grants: [{ id: "all", directory: ".", operations: ["read", "edit", "write"] }] },
    });
    const edited = await tools.edit({
      callId: "edit-1",
      path: "edit.txt",
      expectedRevision: sha("one\ntwo\n"),
      replacement: "1\n2\n",
    });
    expect(edited).toMatchObject({ status: "completed", review: selected.review });
    expect(readFileSync(join(workspace, "edit.txt"), "utf8")).toBe(selected.replacement);
    const written = await tools.write?.({
      callId: "write-1",
      path: "replace.txt",
      mode: "replace",
      expectedRevision: sha("one\ntwo\n"),
      content: "1\n2\n",
    });
    expect(written).toMatchObject({ status: "completed", review: selected.review });
    expect(readFileSync(join(workspace, "replace.txt"), "utf8")).toBe(selected.replacement);
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
