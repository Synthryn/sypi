import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  RuntimeCommandExecutionOwner,
  type RuntimeCommandApprovalPrompt,
  type RuntimeCommandPolicy,
} from "../../../../packages/runtime/src/sessions/command-execution.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import { openJournal, type OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";

// Distributions reach common programs through links (merged-usr `/bin/sh` -> `usr/bin/dash`), so a
// grant or a model call naming a link must work, and must be judged by the program it reaches.
const node = realpathSync(process.execPath);
const sh = realpathSync("/bin/sh");
const profileId = "profile-command-links";

let temporary = "";
let journal: OpenJournal | undefined;
let journals = 0;
afterEach(async () => {
  await journal?.close();
  journal = undefined;
  rmSync(temporary, { recursive: true, force: true });
});

function workspaceWithLinks() {
  temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-command-links-"));
  const workspace = join(temporary, "workspace");
  const bin = join(temporary, "bin");
  mkdirSync(workspace);
  mkdirSync(bin);
  const plain = join(bin, "plain");
  writeFileSync(plain, "#!/bin/sh\necho ran > effect.txt\n", { mode: 0o644 });
  const link = (name: string, target: string) => {
    symlinkSync(target, join(bin, name));
    return join(bin, name);
  };
  return {
    workspace,
    nodeLink: link("node-link", node),
    shLink: link("sh-link", sh),
    missingLink: link("missing-link", join(temporary, "gone")),
    directoryLink: link("directory-link", workspace),
    plain,
    plainLink: link("plain-link", plain),
  };
}

function owner(workspace: string, grants: NonNullable<RuntimeCommandPolicy["grants"]>) {
  return new RuntimeCommandExecutionOwner({
    workspaceRoot: workspace,
    originalsDirectory: join(temporary, "originals"),
    policy: { grants },
  });
}

/** Runs one model command call through `commands`, approving and recording any question. */
async function call(commands: RuntimeCommandExecutionOwner, workspace: string, executable: string) {
  const opened = await openJournal(join(temporary, `journal-${++journals}.sqlite`));
  journal = opened;
  const profiles = new ProfileDraftCatalog({
    profiles: new Map([
      [
        profileId,
        {
          status: "available",
          definition: {
            id: profileId,
            displayName: "Links",
            revision: "saved:links",
            sections: { appearance: { local: { theme: "day" } } },
          },
        },
      ],
    ]),
    schemas: {
      authReferences: { kind: "object", fields: {} },
      appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
      permissionRequests: { kind: "object", fields: {} },
      pluginConfiguration: { kind: "namespaces" },
    },
    builtin: {
      revision: "builtin:links",
      sections: {
        authReferences: {},
        appearance: { theme: "default" },
        permissionRequests: {},
        pluginConfiguration: {},
      },
    },
    bindings: { credential: new Set(), model: new Set() },
  });
  const files = new RuntimeFileExecutionOwner({
    workspaceRoot: workspace,
    profiles,
    journal: opened,
    policy: { grants: [] },
    owner: {
      requestEdit: async () => undefined,
      isRevoked: () => false,
      isRevokedNow: () => false,
    },
  });
  const submitted = await files.submit({
    scope: {
      identity: { runtimeId: "runtime-links", historyId: "history-links", sessionId: "s" },
      clientId: "client",
      submissionId: "links",
    },
    profileId,
    message: { text: "run the command" },
  });
  if (submitted.status !== "admitted") throw new Error("command admission failed");
  const prompts: RuntimeCommandApprovalPrompt[] = [];
  const executor = commands.createTurnExecutor({
    admitted: await startAdmitted(opened, submitted),
    journal: opened,
    approval: { mode: "always-ask" },
    requestUserApproval: (prompt) => {
      prompts.push(prompt);
      return { status: "approved", binding: prompt.bindings.decision };
    },
  });
  const argv =
    executable.endsWith("sh-link") || executable === sh
      ? ["-c", "echo ran > effect.txt"]
      : ["-e", "require('node:fs').writeFileSync('effect.txt','ran')"];
  const result = await executor.execute({
    call: { kind: "command", callId: "call", executable, argv, cwd: ".", why: "Write the effect" },
    requestId: "request",
  });
  return { result, prompts, ran: existsSync(join(workspace, "effect.txt")) };
}

it("a configured grant naming a link starts the runtime and is kept as the program it reaches", () => {
  const { workspace, nodeLink } = workspaceWithLinks();
  const commands = owner(workspace, [{ id: "node", executable: nodeLink, directory: "." }]);
  expect(commands.settingsSummary({ mode: "always-ask" }).grants).toEqual([
    { id: "node", executable: node, directory: ".", requireUserApproval: false, revoked: false },
  ]);
});

it("a model call through a link is asked about as the real program and runs once allowed", async () => {
  const { workspace, nodeLink } = workspaceWithLinks();
  const commands = owner(workspace, [{ id: "node", executable: node, directory: "." }]);
  const { result, prompts, ran } = await call(commands, workspace, nodeLink);
  expect(prompts.map((prompt) => prompt.action["executable"])).toEqual([node]);
  expect(result.status).toBe("completed");
  expect(ran).toBe(true);
});

it("a grant or call through a link to nothing, or to a directory, is refused with the reason", async () => {
  const { workspace, missingLink, directoryLink } = workspaceWithLinks();
  expect(() => owner(workspace, [{ id: "x", executable: missingLink, directory: "." }])).toThrow(
    `command executable ${missingLink} does not exist`,
  );
  expect(() => owner(workspace, [{ id: "x", executable: directoryLink, directory: "." }])).toThrow(
    `command executable ${directoryLink} is not a file`,
  );
  const commands = owner(workspace, [{ id: "node", executable: node, directory: "." }]);
  const { result, prompts } = await call(commands, workspace, missingLink);
  expect(result).toEqual({
    status: "denied",
    reason: "policy",
    detail: `The executable ${missingLink} does not exist.`,
  });
  expect(prompts).toEqual([]);
});

it("a grant reached through one link does not allow another program reached through another", async () => {
  const { workspace, nodeLink, shLink } = workspaceWithLinks();
  const commands = owner(workspace, [{ id: "node", executable: nodeLink, directory: "." }]);
  const { result, prompts, ran } = await call(commands, workspace, shLink);
  expect(result.status).toBe("denied");
  expect(prompts).toEqual([]);
  expect(ran).toBe(false);
});

it("a grant naming a file nobody may run, directly or through a link, stops the start with the reason", () => {
  const { workspace, plain, plainLink } = workspaceWithLinks();
  for (const executable of [plain, plainLink])
    expect(() => owner(workspace, [{ id: "x", executable, directory: "." }])).toThrow(
      `command executable ${executable} is not executable`,
    );
});

it("a model call to a file nobody may run, directly or through a link, is refused unasked with the reason", async () => {
  const { workspace, plain, plainLink } = workspaceWithLinks();
  const commands = owner(workspace, [{ id: "node", executable: node, directory: "." }]);
  for (const executable of [plain, plainLink]) {
    const { result, prompts, ran } = await call(commands, workspace, executable);
    expect(result).toEqual({
      status: "denied",
      reason: "policy",
      detail: `The executable ${executable} is not executable.`,
    });
    expect(prompts).toEqual([]);
    expect(ran).toBe(false);
    await journal?.close();
    journal = undefined;
  }
});
