import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import type * as runner from "../../../../packages/runtime/src/commands/process-runner.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import type { CommandToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { createGrantService } from "../../../../packages/runtime/src/service/grants.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { RuntimeCommandExecutionOwner } from "../../../../packages/runtime/src/sessions/command-execution.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";

/** What each command was launched with. */
const launched = vi.hoisted((): runner.OwnedCommandInput[] => []);
vi.mock("../../../../packages/runtime/src/commands/process-runner.ts", async (original) => {
  const real = await original<typeof runner>();
  return {
    ...real,
    runOwnedCommand: (input: runner.OwnedCommandInput) => {
      launched.push(input);
      return real.runOwnedCommand(input);
    },
  };
});

const touch = realpathSync("/usr/bin/touch");
const profileId = "profile-command-cwd";
const identity = { runtimeId: "r", historyId: "h", sessionId: "s" };

function catalog(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: profileId,
    displayName: "Command cwd",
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

/** A workspace under /tmp (a symlink to /private/tmp on macOS) whose runs may use `touch` anywhere in it. */
async function harness() {
  const temporary = mkdtempSync(join(realpathSync("/tmp"), "sypi-command-cwd-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(join(workspace, "sub"), { recursive: true });
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const service = createGrantService({
    store: journal.grants,
    workspaceId: workspace,
    notify() {},
  });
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
    scope: { identity, clientId: "client", submissionId: "cwd" },
    profileId,
    message: { text: "run" },
  });
  if (admitted.status !== "admitted") throw new Error("admission failed");
  const owner = new RuntimeCommandExecutionOwner({
    workspaceRoot: workspace,
    originalsDirectory: join(temporary, "originals"),
    policy: { grants: [{ id: "touch", executable: touch, directory: "." }] },
  });
  const executor = owner.createTurnExecutor({
    admitted: await startAdmitted(journal, admitted),
    journal,
    approval: { mode: "approve-all" },
    requestUserApproval: (request) => ({ status: "denied", binding: request.bindings.decision }),
  });
  let count = 0;
  return {
    temporary,
    workspace,
    touch: (cwd: string, file: string) => {
      const id = `call-${++count}`;
      const call: CommandToolCall = {
        kind: "command",
        callId: id,
        executable: touch,
        argv: [file],
        cwd,
        why: "test",
        environment: { PATH: dirname(touch) },
      };
      return executor.execute({ call, requestId: id });
    },
    close: async () => {
      await journal.close();
      rmSync(temporary, { recursive: true, force: true });
    },
  };
}

it("runs a command whose working directory is the workspace's absolute path, in either spelling", async () => {
  const h = await harness();
  try {
    expect((await h.touch(h.workspace, "real.txt")).status).toBe("completed");
    expect(existsSync(join(h.workspace, "real.txt"))).toBe(true);
    const viaSymlink = h.workspace.replace(/^\/private\/tmp\//u, "/tmp/");
    expect((await h.touch(join(viaSymlink, "sub"), "linked.txt")).status).toBe("completed");
    expect(existsSync(join(h.workspace, "sub", "linked.txt"))).toBe(true);
    // The relative spelling the tool asks for still works.
    expect((await h.touch(".", "relative.txt")).status).toBe("completed");
  } finally {
    await h.close();
  }
});

it("never lets an agent's own command start a batch file", async () => {
  const h = await harness();
  try {
    launched.length = 0;
    expect((await h.touch(".", "own.txt")).status).toBe("completed");
    // Only servers a person configured may: cmd.exe would read an agent's arguments as commands.
    expect(launched).toHaveLength(1);
    expect(launched[0]?.batchFiles).toBeUndefined();
  } finally {
    await h.close();
  }
});

it("refuses a working directory outside the workspace or missing, saying why, and runs nothing", async () => {
  const h = await harness();
  try {
    const cases = [
      [h.temporary, "is outside the workspace"],
      [join(h.workspace, ".."), "is outside the workspace"],
      ["../", "is outside the workspace"],
      [join(h.workspace, "gone"), "does not exist"],
    ] as const;
    for (const [cwd, why] of cases) {
      const refused = await h.touch(cwd, "escaped.txt");
      expect(refused).toMatchObject({
        status: "denied",
        reason: "policy",
        detail: `The working directory ${cwd} ${why}; use a workspace-relative directory such as ".".`,
      });
    }
    expect(existsSync(join(h.temporary, "escaped.txt"))).toBe(false);
    expect(existsSync(join(h.workspace, "escaped.txt"))).toBe(false);
  } finally {
    await h.close();
  }
});
