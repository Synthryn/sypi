import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { grantConsent } from "../../../helpers/grant-consent.ts";
import { createOriginalStore } from "../../../../packages/runtime/src/artifacts/originals.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import { restrictGrants } from "../../../../packages/runtime/src/service/unattended-grants.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";
import type { ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";

const sha = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

it("a pre-approved unattended run writes only under listed grants and never prompts", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-unattended-files-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  for (const name of ["listed.txt", "unlisted.txt", "ungranted.txt"])
    writeFileSync(join(workspace, name), "start");
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const scope: JournalScope = {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "scheduled",
  };
  const execution = { profileId: "profile", runId: "run", generation: "g", configRevision: "cfg" };
  const service = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  let prompts = 0;
  const owner: ManagedFileOwnerPort = {
    isRevoked: () => false,
    isRevokedNow: () => false,
    requestEdit: async () => undefined,
    requestRead: async () => undefined,
    requestWrite: async () => {
      prompts++;
      return undefined;
    },
  };
  try {
    // The person approved a write on two files earlier; only one is on the scheduled-run list.
    for (const path of ["listed.txt", "unlisted.txt"])
      await grantConsent(
        service,
        execution,
        { path },
        {
          family: "file",
          operations: ["write"],
          resource: { kind: "exact", path },
        },
      );
    const authority = await service.read(execution.profileId);
    const listed = authority.grants.find(
      (grant) => grant.selector.family === "file" && grant.selector.resource.path === "listed.txt",
    );
    if (!listed) throw new Error("listed grant missing");
    await journal.admit({ scope, payload: { text: "scheduled" } });
    const tools = await createManagedFileTools({
      root: workspace,
      execution,
      scope,
      journal,
      originalStore: createOriginalStore({
        directory: join(temporary, "originals"),
        scope,
        journal,
      }),
      owner,
      policy: { grants: [{ id: "ceiling", directory: ".", operations: ["read", "write"] }] },
      consent: {
        enforcement: restrictGrants(service.enforcement, new Set([listed.id])),
        authority: await service.enforcement.capture(execution.profileId),
      },
    });
    const write = tools.write;
    if (!write) throw new Error("write tool unavailable");
    const replace = (callId: string, path: string, content: string) =>
      write({
        callId,
        path,
        mode: "replace",
        expectedRevision: sha("start"),
        content,
      });

    expect(await replace("ungranted", "ungranted.txt", "x")).toMatchObject({ status: "denied" });
    expect(await replace("unlisted", "unlisted.txt", "x")).toMatchObject({ status: "denied" });
    expect(readFileSync(join(workspace, "unlisted.txt"), "utf8")).toBe("start");
    expect(prompts).toBe(0);

    expect(await replace("listed", "listed.txt", "done")).toMatchObject({ status: "completed" });
    expect(readFileSync(join(workspace, "listed.txt"), "utf8")).toBe("done");

    // Revoking the grant stops the already admitted run at its next action.
    const fresh = await service.read(execution.profileId);
    await service.revoke({
      profileId: execution.profileId,
      incarnation: fresh.incarnation,
      expectedEpoch: fresh.epoch,
      grantId: listed.id,
      expectedRevision: fresh.grants.find((grant) => grant.id === listed.id)?.revision ?? 0,
      revokedAt: "2026-12-01",
    });
    expect(
      await write({
        callId: "after-revoke",
        path: "listed.txt",
        mode: "replace",
        expectedRevision: sha("done"),
        content: "again",
      }),
    ).toMatchObject({ status: "denied" });
    expect(readFileSync(join(workspace, "listed.txt"), "utf8")).toBe("done");
    expect(prompts).toBe(0);
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
