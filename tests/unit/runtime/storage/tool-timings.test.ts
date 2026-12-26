import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { removeSessionFiles } from "../../../../packages/runtime/src/storage/session-files.ts";
import { openToolTimingStore } from "../../../../packages/runtime/src/storage/tool-timings.ts";

const scope = {
  identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
  clientId: "c",
  submissionId: "u",
};

it("a saved tool duration reads back after the store is reopened, per call", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-tool-timings-"));
  try {
    const stateDirectory = join(root, "state");
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    openToolTimingStore({ stateDirectory, workspaceDirectory }).record(scope, "call-1", 2_104.6);
    const reopened = openToolTimingStore({ stateDirectory, workspaceDirectory });
    expect(reopened.read(scope, "call-1")).toBe(2_105);
    expect(reopened.read(scope, "call-2")).toBeUndefined();
    expect(reopened.read({ ...scope, submissionId: "other" }, "call-1")).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("erasing a session removes the words of its refused calls and keeps another session's", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-tool-refusals-"));
  try {
    const stateDirectory = join(root, "state");
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    const store = openToolTimingStore({ stateDirectory, workspaceDirectory });
    const other = { ...scope, identity: { ...scope.identity, sessionId: "kept" } };
    const refused = {
      callId: "call-1",
      packageId: undefined,
      tool: "edit",
      what: "Edit notes.md",
      message: "You denied this edit.",
    };
    store.recordRefusal(scope, refused);
    store.recordRefusal(other, refused);
    removeSessionFiles(stateDirectory, [scope.identity]);
    expect(store.readRefusal(scope, "call-1")).toBeUndefined();
    expect(store.readRefusal(other, "call-1")).toMatchObject({ what: "Edit notes.md" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
