import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";

it("keeps a running turn's permissions when one is saved, and ends them on revocation", async () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-grant-turn-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  const grants = createGrantService({ store: journal.grants, workspaceId: root, notify() {} });
  const execution = { profileId: "p", runId: "run", generation: "g", configRevision: "c" };
  const save = async (path: string) => {
    const target = {
      approvalId: path,
      execution,
      target: { path },
      selectors: [
        {
          family: "file" as const,
          operations: ["read" as const],
          resource: { kind: "exact" as const, path },
        },
      ],
    };
    const offers = await grants.offers(target);
    await grants.decide(
      path,
      target.target,
      {
        decision: "always-workspace",
        offerId: offers.defaultOfferId,
        expectedEpoch: offers.epoch,
        revision: offers.revision,
        highRiskConfirmed: false,
      },
      () => true,
    );
  };
  try {
    await save("first");
    const turn = await grants.enforcement.capture("p");
    const claim = grants.enforcement.match("p", turn, {
      family: "file",
      operation: "read",
      path: "first",
    });
    await save("second");
    // A command already running on a claim keeps its result; one-effect claims stay strict.
    expect(claim?.unrevoked()).toBe(true);
    expect(claim?.current()).toBe(false);
    const read = (path: string) =>
      grants.enforcement.match("p", turn, { family: "file", operation: "read", path });
    expect(grants.enforcement.current("p", turn)).toBe(true);
    expect(read("first")?.current()).toBe(true);
    const now = await grants.read("p");
    const second = now.grants.find((grant) => grant.id !== turn.grants[0]?.id);
    if (!second) throw new Error("missing second grant");
    await grants.revoke({
      profileId: "p",
      incarnation: now.incarnation,
      expectedEpoch: now.epoch,
      grantId: second.id,
      expectedRevision: second.revision,
      revokedAt: new Date().toISOString(),
    });
    expect(grants.enforcement.current("p", turn)).toBe(false);
    expect(read("first")).toBeUndefined();
    expect(claim?.unrevoked()).toBe(false);
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});
