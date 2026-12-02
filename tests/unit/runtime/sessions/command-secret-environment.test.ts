import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import type { CommandToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  RuntimeCommandExecutionOwner,
  type RuntimeCommandApprovalPrompt,
} from "../../../../packages/runtime/src/sessions/command-execution.ts";

const node = realpathSync(process.execPath);
const profileId = "profile-secret-env";
const secret = "supersecret";
const identity = { runtimeId: "rt-secret", historyId: "h-secret", sessionId: "s-secret" };
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function catalog(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: profileId,
    displayName: "Secret env",
    revision: "saved:secret-env",
    sections: { appearance: { local: { theme: "day" } } },
  };
  return new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([[profileId, { status: "available", definition }]]),
    schemas,
    builtin: {
      revision: "builtin:secret-env",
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

const call = (
  callId: string,
  secretEnvironment: Record<string, string>,
  tail = "",
): CommandToolCall => ({
  kind: "command",
  callId,
  executable: node,
  argv: [
    "-e",
    `require('node:fs').writeFileSync('seen.txt', process.env.FOO ?? 'missing');${tail}`,
  ],
  cwd: ".",
  secretEnvironment,
  why: "Launch the stored-secret server",
});

const stored = (key: string) => [{ key, value: "[stored]" }];

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(directory, entry.name)) : [join(directory, entry.name)],
  );
}

it("stored MCP environment values reach only the spawn", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-secret-env-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const prompts: RuntimeCommandApprovalPrompt[] = [];
  try {
    const runtime = new RuntimeFileExecutionOwner({
      workspaceRoot: workspace,
      profiles: catalog(),
      journal,
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
    });
    const admit = async (id: string) => {
      const result = await runtime.submit({
        scope: { identity, clientId: "client", submissionId: id },
        profileId,
        message: { text: "launch" },
      });
      if (result.status !== "admitted") throw new Error("admission failed");
      return startAdmitted(journal, result);
    };
    const owner = new RuntimeCommandExecutionOwner({
      workspaceRoot: workspace,
      originalsDirectory: join(temporary, "originals"),
      policy: {
        grants: [{ id: "node-command", executable: node, directory: "." }],
      },
    });
    const run = async (id: string, input: CommandToolCall) =>
      owner
        .createTurnExecutor({
          admitted: await admit(id),
          journal,
          approval: { mode: "always-ask" },
          requestUserApproval: (prompt) => {
            prompts.push(prompt);
            return { status: "approved", binding: prompt.bindings.decision };
          },
        })
        .execute({ call: input, requestId: `r-${id}` });

    assert.equal((await run("asked", call("c", { FOO: secret }))).status, "completed");
    assert.equal(readFileSync(join(workspace, "seen.txt"), "utf8"), secret);
    assert.equal(prompts.length, 1);

    const rotated = await run("rotated", call("c", { FOO: "rotated-value" }));
    const changed = await run("changed", call("c", { FOO: secret }, "/*x*/"));
    const renamed = await run("renamed", call("c", { BAR: secret }));
    assert.equal(rotated.status, "completed");
    assert.equal(changed.status, "completed");
    assert.equal(renamed.status, "completed");
    assert.deepEqual(
      prompts.map((prompt) => prompt.action["environment"]),
      [stored("FOO"), stored("FOO"), stored("FOO"), stored("BAR")],
    );

    const surface = JSON.stringify(prompts);
    assert.ok(surface.includes("[stored]"));
    assert.equal(surface.includes(secret), false);
    assert.equal(surface.includes("rotated-value"), false);
  } finally {
    await journal.close();
    const outside = filesUnder(temporary).filter((path) => !path.startsWith(workspace));
    assert.ok(outside.length > 0);
    for (const file of outside) {
      assert.equal(readFileSync(file).includes(secret), false, `${file} leaked the secret`);
    }
    rmSync(temporary, { recursive: true, force: true });
  }
}, 30_000);
