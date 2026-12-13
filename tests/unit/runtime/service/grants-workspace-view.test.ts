import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { grantConsent } from "../../../helpers/grant-consent.ts";

const execution = {
  profileId: "original",
  runId: "run-b",
  generation: "1",
  configRevision: "config-b",
};
const read = { family: "file", operation: "read", path: "src/b.ts" } as const;

it("a folder's grant matches only in that folder, and a revoke from another folder stops it at once", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-grant-view-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const launch = createGrantService({
      store: journal.grants,
      workspaceId: "/folder/a",
      notify() {},
    });
    const b = launch.forWorkspace("/folder/b", "legacy-command:b");
    await grantConsent(
      b,
      execution,
      { path: "src/b.ts" },
      {
        family: "file",
        operations: ["read"],
        resource: { kind: "exact", path: "src/b.ts" },
      },
    );

    const snapshot = await b.enforcement.capture(execution.profileId);
    const claim = b.enforcement.match(execution.profileId, snapshot, read);
    expect(claim?.current()).toBe(true);
    expect(launch.enforcement.match(execution.profileId, snapshot, read)).toBeUndefined();

    const authority = await launch.read(execution.profileId);
    const [grant] = authority.grants;
    if (!grant) throw new Error("grant missing");
    await launch.revoke({
      profileId: execution.profileId,
      incarnation: authority.incarnation,
      expectedEpoch: authority.epoch,
      grantId: grant.id,
      expectedRevision: grant.revision,
      revokedAt: new Date().toISOString(),
    });

    // Nothing has recaptured through /B: the claim it already holds must be dead.
    expect(claim?.current()).toBe(false);
    expect(b.enforcement.current(execution.profileId, snapshot)).toBe(false);
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});
