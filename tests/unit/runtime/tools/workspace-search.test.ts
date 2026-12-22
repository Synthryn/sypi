import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";

it.each(["control", "root", "directory", "symlink", "fifo", "cancel", "deadline"] as const)(
  "workspace search rejects directory and FIFO swaps before reading replacement bytes: %s",
  async (mode) => {
    const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-search-race-"));
    const root = join(temporary, "workspace");
    mkdirSync(join(root, "nested"), { recursive: true });
    writeFileSync(join(root, "nested", "note.txt"), "needle");
    const scope: JournalScope = {
      identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
      clientId: "client",
      submissionId: mode,
    };
    const journal = await openJournal(join(temporary, "journal.sqlite"));
    const controller = new AbortController();
    let checks = 0;
    // The search's deadline moves only when the deadline case moves it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await journal.admit({ scope, payload: { message: "search" } });
      const tools = await createManagedFileTools({
        root,
        scope,
        journal,
        execution: {
          profileId: "profile",
          runId: "run",
          generation: "generation",
          configRevision: "revision",
        },
        policy: { grants: [{ id: "read", directory: ".", operations: ["read"] }] },
        originalStore: createOriginalStore({
          directory: join(temporary, "originals"),
          scope,
          journal,
        }),
        owner: {
          requestEdit: async () => undefined,
          isRevokedNow: () => false,
          isRevoked: () => {
            checks += 1;
            if (checks === 2) {
              if (mode === "root" || mode === "directory" || mode === "symlink") {
                const directory = mode === "root" ? root : join(root, "nested");
                const old = join(temporary, "old-directory");
                renameSync(directory, old);
                if (mode === "symlink") symlinkSync(old, directory);
                else {
                  mkdirSync(mode === "root" ? join(root, "nested") : directory, {
                    recursive: true,
                  });
                  writeFileSync(join(root, "nested", "note.txt"), "needle outside");
                }
              } else if (mode === "fifo") {
                renameSync(join(root, "nested", "note.txt"), join(temporary, "old-note.txt"));
                execFileSync("mkfifo", [join(root, "nested", "note.txt")]);
              }
            }
            if (checks === 3 && mode === "cancel") controller.abort(new Error("cancel scanning"));
            if (checks === 3 && mode === "deadline") vi.advanceTimersByTime(10_000);
            return false;
          },
        },
      });
      const pending = tools.workspaceSearch(
        {
          callId: "search",
          query: "needle",
          excludes: [],
          maxFiles: 10,
          maxBytes: 1024,
          maxResults: 10,
        },
        controller.signal,
      );
      const observed = await pending.then(
        (result) => ({ result, error: undefined }),
        (error: unknown) => ({
          result: undefined,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      const deniedReason = expect.stringContaining("denied:");
      expect(observed).toMatchObject(
        mode === "cancel"
          ? { result: undefined, error: "cancel scanning" }
          : mode === "deadline"
            ? {
                error: undefined,
                result: { status: "rejected", reason: "workspace search deadline exceeded" },
              }
            : {
                error: undefined,
                result: {
                  status: "completed",
                  operation: "workspace-search",
                  matches: mode === "control" ? [{ path: "nested/note.txt", offset: 0 }] : [],
                  diagnostics:
                    mode === "control" ? [] : [{ path: "nested/note.txt", reason: deniedReason }],
                },
              },
      );
    } finally {
      await journal.close();
      rmSync(temporary, { recursive: true, force: true });
      vi.useRealTimers();
    }
  },
);
