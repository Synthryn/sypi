import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { grantConsent } from "../../../helpers/grant-consent.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  commandConsentSelectors,
  createGrantService,
} from "../../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { RuntimeCommandExecutionOwner } from "../../../../packages/runtime/src/sessions/command-execution.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";

const node = realpathSync(process.execPath);
const profileId = "profile-approval-modes";

function catalog(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: profileId,
    displayName: "Approval modes",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  return new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([[profileId, { status: "available", definition }]]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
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
}

// The application always runs with a permission store, so this is what "Approve all" does there.
it("approve-all runs only what was saved; any other command, listed or not, asks", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-approval-modes-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const service = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  try {
    const saved = ["-e", "0"];
    const selector = commandConsentSelectors(
      { executable: node, argv: saved, cwd: workspace, environment: {} },
      workspace,
    )[0];
    if (!selector) throw new Error("exact selector missing");
    const seed = { profileId, runId: "seed", generation: "g", configRevision: "config" };
    await grantConsent(service, seed, { binding: "seed" }, selector);
    const files = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      profiles: catalog(),
      journal,
      grants: service.enforcement,
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
    });
    const admitted = await files.submit({
      scope: {
        identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
        clientId: "client",
        submissionId: "modes",
      },
      profileId,
      message: { text: "run" },
    });
    if (admitted.status !== "admitted") throw new Error("admission failed");
    const asked: string[] = [];
    const executor = new RuntimeCommandExecutionOwner({
      workspaceRoot: workspace,
      originalsDirectory: join(temporary, "originals"),
    }).createTurnExecutor({
      admitted: await startAdmitted(journal, admitted),
      journal,
      approval: { mode: "approve-all" },
      grants: service.enforcement,
      requestUserApproval: (request) => {
        asked.push(request.callId);
        return { status: "denied", binding: request.bindings.decision };
      },
    });
    const run = (callId: string, argv: string[]) =>
      executor.execute({
        call: {
          kind: "command",
          callId,
          executable: node,
          argv,
          cwd: ".",
          why: "test",
          environment: {},
        },
        requestId: callId,
      });
    await expect(run("saved", saved)).resolves.toMatchObject({ status: "completed" });
    await expect(run("other", ["-e", "1"])).resolves.toMatchObject({ status: "denied" });
    expect(asked).toEqual(["other"]);
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
