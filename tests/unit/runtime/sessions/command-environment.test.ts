import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it } from "vitest";
import type { CommandToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import {
  DirenvEnvironment,
  setCommandEnvSettings,
} from "../../../../packages/runtime/src/commands/command-env.ts";
import { setCommandEnvironmentPass } from "../../../../packages/runtime/src/sessions/command-policy.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { RuntimeCommandExecutionOwner } from "../../../../packages/runtime/src/sessions/command-execution.ts";

const node = realpathSync(process.execPath);
const profileId = "profile-command-env";
const identity = { runtimeId: "rt-cenv", historyId: "h-cenv", sessionId: "s-cenv" };
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};
const savedPath = process.env["PATH"];
const savedPager = process.env["PAGER"];

afterEach(() => {
  process.env["PATH"] = savedPath;
  if (savedPager === undefined) delete process.env["PAGER"];
  else process.env["PAGER"] = savedPager;
  setCommandEnvironmentPass([]);
  setCommandEnvSettings({ nonInteractive: true, direnv: false });
});

function catalog(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: profileId,
    displayName: "Command env",
    revision: "saved:cenv",
    sections: { appearance: { local: { theme: "day" } } },
  };
  return new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([[profileId, { status: "available", definition }]]),
    schemas,
    builtin: {
      revision: "builtin:cenv",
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

const probe = (callId: string, extra: Partial<CommandToolCall> = {}): CommandToolCall => ({
  kind: "command",
  callId,
  executable: node,
  argv: [
    "-e",
    "const e=process.env;require('node:fs').writeFileSync('seen.json',JSON.stringify({pager:e.PAGER??null,prompt:e.GIT_TERMINAL_PROMPT??null,rc:e.FROM_ENVRC??null}))",
  ],
  cwd: ".",
  why: "Show the environment",
  ...extra,
});

it("agent commands start without a pager or prompt, and a user's value or a call's choice wins", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-cmdenv-exec-"));
  const workspace = join(temporary, "workspace");
  const bin = join(temporary, "bin");
  mkdirSync(workspace);
  mkdirSync(bin);
  writeFileSync(
    join(bin, "direnv"),
    `#!/bin/sh\nprintf '{"FROM_ENVRC":"loaded","PAGER":"from-envrc"}'\n`,
  );
  chmodSync(join(bin, "direnv"), 0o755);
  writeFileSync(join(workspace, ".envrc"), "export FROM_ENVRC=loaded");
  const journal = await openJournal(join(temporary, "journal.sqlite"));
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
    const owner = new RuntimeCommandExecutionOwner({
      workspaceRoot: workspace,
      originalsDirectory: join(temporary, "originals"),
      policy: { grants: [{ id: "node-command", executable: node, directory: "." }] },
    });
    let asked = 0;
    const direnvState = new DirenvEnvironment();
    const run = async (id: string, call: CommandToolCall, agent = true) => {
      const result = await runtime.submit({
        scope: { identity, clientId: "client", submissionId: id },
        profileId,
        message: { text: "run" },
      });
      if (result.status !== "admitted") throw new Error("admission failed");
      const outcome = await owner
        .createTurnExecutor({
          admitted: await startAdmitted(journal, result),
          journal,
          approval: { mode: "always-ask" },
          requestUserApproval: (prompt) => ({
            status: "approved",
            binding: prompt.bindings.decision,
          }),
          ...(agent
            ? {
                agentEnvironment: {
                  environment: direnvState,
                  consent: async () => (asked++, true),
                  inform: () => undefined,
                },
              }
            : {}),
        })
        .execute({ call, requestId: `r-${id}` });
      assert.equal(outcome.status, "completed");
      return JSON.parse(readFileSync(join(workspace, "seen.json"), "utf8")) as Record<
        string,
        unknown
      >;
    };

    assert.deepEqual(await run("defaults", probe("c1")), { pager: "cat", prompt: "0", rc: null });
    assert.deepEqual(await run("off", probe("c2", { nonInteractive: false })), {
      pager: null,
      prompt: null,
      rc: null,
    });
    setCommandEnvSettings({ nonInteractive: false });
    assert.equal((await run("setting-off", probe("c3")))["pager"], null);
    assert.equal((await run("call-on", probe("c4", { nonInteractive: true })))["pager"], "cat");
    setCommandEnvSettings({ nonInteractive: true });

    process.env["PAGER"] = "less";
    setCommandEnvironmentPass(["PAGER"]);
    assert.equal((await run("user", probe("c5")))["pager"], "less");
    setCommandEnvironmentPass([]);

    process.env["PATH"] = `${bin}:${savedPath}`;
    assert.equal((await run("direnv-off", probe("c6")))["rc"], null);
    setCommandEnvSettings({ direnv: true });
    assert.deepEqual(await run("direnv-on", probe("c7")), {
      pager: "from-envrc",
      prompt: "0",
      rc: "loaded",
    });
    assert.equal(asked, 1);
    assert.equal((await run("not-agent", probe("c8"), false))["rc"], null);
  } finally {
    await journal.close?.();
    rmSync(temporary, { recursive: true, force: true });
  }
});
