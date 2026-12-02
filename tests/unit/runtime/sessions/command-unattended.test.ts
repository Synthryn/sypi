import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { grantConsent } from "../../../helpers/grant-consent.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import type { CommandToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  commandConsentSelectors,
  createGrantService,
} from "../../../../packages/runtime/src/service/grants.ts";
import { restrictGrants } from "../../../../packages/runtime/src/service/unattended-grants.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { RuntimeCommandExecutionOwner } from "../../../../packages/runtime/src/sessions/command-execution.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";

const node = realpathSync(process.execPath);
const profileId = "profile-unattended-command";
const identity = { runtimeId: "r", historyId: "h", sessionId: "s" };

function catalog(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: profileId,
    displayName: "Unattended command",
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

const call = (callId: string, argv: readonly string[]): CommandToolCall => ({
  kind: "command",
  callId,
  executable: node,
  argv,
  cwd: ".",
  why: "scheduled run",
});

it("a pre-approved unattended run runs a listed command, refuses an unlisted one, and never prompts", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-unattended-command-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const service = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
  const execution = { profileId, runId: "seed", generation: "g", configRevision: "config" };
  const listedArgv = ["-e", "require('node:fs').appendFileSync('effect.txt','listed\\n')"];
  const unlistedArgv = ["-e", "require('node:fs').appendFileSync('effect.txt','unlisted\\n')"];
  try {
    // Both commands were approved earlier; only the first is on the scheduled run's list.
    const approve = async (argv: readonly string[]) => {
      const [selector] = commandConsentSelectors(
        { executable: node, argv, cwd: workspace, environment: {} },
        workspace,
      );
      if (!selector) throw new Error("selector missing");
      await grantConsent(service, execution, { argv }, selector);
    };
    await approve(listedArgv);
    const granted = (await service.read(profileId)).grants[0];
    if (!granted) throw new Error("grant missing");
    await approve(unlistedArgv);
    const runtime = new RuntimeFileExecutionOwner({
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
    const admitted = await runtime.submit({
      scope: { identity, clientId: "client", submissionId: "scheduled" },
      profileId,
      message: { text: "run" },
    });
    if (admitted.status !== "admitted") throw new Error("admission failed");
    let prompts = 0;
    const executor = new RuntimeCommandExecutionOwner({
      workspaceRoot: workspace,
      originalsDirectory: join(temporary, "originals"),
    }).createTurnExecutor({
      admitted: await startAdmitted(journal, admitted),
      journal,
      approval: { mode: "always-ask" },
      grants: restrictGrants(service.enforcement, new Set([granted.id])),
      requestUserApproval: (request) => {
        prompts++;
        return { status: "denied", binding: request.bindings.decision };
      },
    });
    const run = async (id: string, argv: readonly string[]) =>
      (await executor.execute({ call: call(id, argv), requestId: id })).status;
    expect(await run("a", listedArgv)).toBe("completed");
    expect(await run("b", unlistedArgv)).toBe("denied");
    expect(prompts).toBe(0);
    expect(readFileSync(join(workspace, "effect.txt"), "utf8")).toBe("listed\n");
  } finally {
    await journal.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
