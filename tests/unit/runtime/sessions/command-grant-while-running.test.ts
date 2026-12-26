import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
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
const profileId = "profile-command-grant";
const identity = { runtimeId: "r", historyId: "h", sessionId: "s" };
// Says it started, then ends once the test has changed the permissions.
const script = `const fs = require("node:fs");
fs.writeFileSync("started", "");
setInterval(() => { if (fs.existsSync("finish")) process.exit(0); }, 10);`;

function catalog(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: profileId,
    displayName: "Command grant",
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

it.each([
  { change: "saving another permission keeps", expected: { status: "completed" } },
  {
    change: "revoking its permission withholds",
    expected: { status: "reconcile", reason: "prior-effect" },
  },
])("$change a running command's result", async ({ expected }) => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-command-grant-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const service = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const execution = { profileId, runId: "seed", generation: "g", configRevision: "config" };
  const argv = ["-e", script];
  try {
    const selector = commandConsentSelectors(
      { executable: node, argv, cwd: workspace, environment: {} },
      workspace,
    )[0];
    if (!selector) throw new Error("exact selector missing");
    await grantConsent(service, execution, { binding: "seed" }, selector);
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
      scope: { identity, clientId: "client", submissionId: "grant" },
      profileId,
      message: { text: "run" },
    });
    if (admitted.status !== "admitted") throw new Error("admission failed");
    const executor = new RuntimeCommandExecutionOwner({
      workspaceRoot: workspace,
      originalsDirectory: join(temporary, "originals"),
    }).createTurnExecutor({
      admitted: await startAdmitted(journal, admitted),
      journal,
      approval: { mode: "always-ask" },
      grants: service.enforcement,
      requestUserApproval: (request) => ({ status: "denied", binding: request.bindings.decision }),
    });
    const running = executor.execute({
      call: {
        kind: "command",
        callId: "run",
        executable: node,
        argv,
        cwd: ".",
        why: "test",
        environment: {},
      },
      requestId: "run",
    });
    try {
      await eventually(() => {
        expect(existsSync(join(workspace, "started"))).toBe(true);
      });
      if (expected.status === "completed") {
        await grantConsent(
          service,
          execution,
          { binding: "other" },
          {
            family: "file",
            operations: ["read"],
            resource: { kind: "exact", path: "notes.txt" },
          },
        );
      } else {
        const authority = await service.read(profileId);
        const grant = authority.grants[0];
        if (!grant) throw new Error("saved command permission missing");
        await service.revoke({
          profileId,
          incarnation: authority.incarnation,
          expectedEpoch: authority.epoch,
          grantId: grant.id,
          expectedRevision: grant.revision,
          revokedAt: "2026-10-22",
        });
      }
    } finally {
      writeFileSync(join(workspace, "finish"), "");
    }
    expect(await running).toMatchObject(expected);
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
