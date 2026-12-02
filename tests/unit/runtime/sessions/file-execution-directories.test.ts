import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import type { ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";

const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

const scope = (submissionId: string): JournalScope => ({
  identity: { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" },
  clientId: "client-1",
  submissionId,
});

it("a run keeps the roots it was admitted with; removal reaches the next run", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-added-admission-"));
  const workspace = join(temporary, "workspace");
  const added = join(temporary, "added");
  mkdirSync(workspace);
  mkdirSync(added);
  writeFileSync(join(added, "a.txt"), "added\n");
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  try {
    const definition: ProfileDefinition = {
      id: "profile-a",
      displayName: "Profile A",
      revision: "saved:1",
      sections: {
        appearance: { local: { theme: "day" } },
      },
    };
    const entries = new Map<string, ProfileEntry>([
      ["profile-a", { status: "available", definition }],
    ]);
    const catalog = new ProfileDraftCatalog({
      profiles: entries,
      schemas,
      builtin: {
        revision: "builtin:1",
        sections: {
          authReferences: {},
          appearance: { theme: "default" },
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: { credential: new Set(), model: new Set() },
    });
    const owner: ManagedFileOwnerPort = {
      requestEdit: () => Promise.resolve(undefined),
      isRevoked: () => false,
      isRevokedNow: () => false,
    };
    // The workspace's roots as the runtime resolves them for the next run.
    let roots: readonly string[] = [added];
    const runtime = new RuntimeFileExecutionOwner({
      addedRoots: () => Promise.resolve(roots),
      workspaceRoot: workspace,
      policy: { grants: [{ id: "root", directory: ".", operations: ["read"] }] },
      owner,
      profiles: catalog,
      journal,
    });

    const first = await runtime.submit({
      scope: scope("one"),
      profileId: "profile-a",
      message: { text: "one" },
    });
    if (first.status !== "admitted") throw new Error("first run was not admitted");
    expect(first.directories).toEqual([added]);
    await expect(
      first.tools.read({ callId: "first-read", path: join(added, "a.txt") }),
    ).resolves.toMatchObject({ status: "completed", text: "added\n" });

    roots = [];
    const second = await runtime.submit({
      scope: { ...scope("two"), clientId: "client-1" },
      profileId: "profile-a",
      message: { text: "two" },
    });
    if (second.status !== "admitted") throw new Error("second run was not admitted");
    expect(second.directories).toEqual([]);
    await expect(
      second.tools.read({ callId: "second-read", path: join(added, "a.txt") }),
    ).resolves.toEqual({ status: "denied", reason: "policy" });
    // The run admitted before the removal keeps the snapshot it started with.
    await expect(
      first.tools.read({ callId: "first-again", path: join(added, "a.txt") }),
    ).resolves.toMatchObject({ status: "completed", text: "added\n" });
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
