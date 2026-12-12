import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";
import {
  openJournal,
  type JournalScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import { createManagedFileTools } from "../../../../packages/runtime/src/tools/managed-files.ts";
import type { ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import { createAddressRuntime } from "../../../../packages/runtime/src/addresses/index.ts";
import { createArtifactStore } from "../../../../packages/runtime/src/addresses/kinds-runtime.ts";
import { AgentInbox } from "../../../../packages/runtime/src/addresses/kinds-session.ts";
import type { AddressRun } from "../../../../packages/runtime/src/addresses/types.ts";

const owner: ManagedFileOwnerPort = {
  isRevoked: () => false,
  isRevokedNow: () => false,
  requestEdit: async () => undefined,
  requestWrite: async (request) => ({
    approvalId: "a",
    approvalBinding: request.approvalBinding,
  }),
};

async function open(writes: boolean) {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-address-tools-"));
  const workspace = join(temporary, "workspace");
  mkdirSync(workspace);
  // A file called like a kind: only @./agents reaches it.
  writeFileSync(join(workspace, "agents"), "a plain file\n");
  mkdirSync(join(workspace, "@scope"));
  writeFileSync(join(workspace, "@scope", "pkg.txt"), "scoped\n");
  const store = join(temporary, "artifacts");
  mkdirSync(store, { mode: 0o700 });
  chmodSync(store, 0o700);
  const journal = await openJournal(join(temporary, "journal.sqlite"));
  const scope: JournalScope = {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "sub",
  };
  await journal.admit({ scope, payload: { text: "go" } });
  const runtime = createAddressRuntime({
    jobs: new JobManager(),
    artifacts: createArtifactStore(() => store),
    docsDirectory: undefined,
    inbox: new AgentInbox(),
    agents: {
      children: () => [],
      peers: () => [],
      clients: () => [],
      retarget: () => "",
      childAgents: () => true,
      stop: () => false,
      wake: async () => "refused" as const,
    },
    sessions: {
      list: () => [],
      transcript: async () => undefined,
      search: async () => ({
        hits: [],
        sessions: 0,
        byTool: {},
        byDay: {},
        byModel: {},
        byProject: {},
        truncated: false,
      }),
    },
    history: {
      list: async () => [],
      transcript: async () => undefined,
      own: async () => undefined,
    },
    attachments: { list: async () => undefined },
    plugins: () => [],
  });
  const run = {
    sessionKey: "k",
    sessionId: "s",
    runId: "run",
    profileId: "p",
    writes,
    workspaceRoot: workspace,
    settings: [{ key: "ask.enabled", value: "true", source: "client settings" }],
    outputs: { list: async () => [], read: async () => undefined },
  } as unknown as AddressRun;
  const tools = await createManagedFileTools({
    root: workspace,
    execution: { profileId: "p", runId: "run", generation: "g", configRevision: "c" },
    scope,
    journal,
    owner,
    policy: { grants: [{ id: "all", directory: ".", operations: ["read", "write"] }] },
    addresses: { runtime, run },
  });
  return {
    tools,
    journal,
    scope,
    close: async () => {
      await journal.close();
      rmSync(temporary, { recursive: true, force: true });
    },
  };
}

it("read and search take addresses, and @./name still reaches the file of that name", async () => {
  const { tools, journal, scope, close } = await open(false);
  try {
    expect(await tools.read({ callId: "r1", path: "@settings/ask.enabled" })).toMatchObject({
      status: "completed",
      operation: "read-range",
      text: "ask.enabled = true\nsource: client settings",
    });
    expect(await tools.read({ callId: "r2", path: "@./agents" })).toMatchObject({
      status: "completed",
      operation: "read",
      text: "a plain file\n",
    });
    for (const path of ["@scope/pkg.txt", "@./@scope/pkg.txt"])
      expect(await tools.read({ callId: `r-${path}`, path })).toMatchObject({
        status: "completed",
        operation: "read",
        text: "scoped\n",
      });
    expect(
      await tools.search({
        callId: "s1",
        path: "@settings/ask.enabled",
        query: "true",
        range: { offset: 0, length: 64 },
        maxResults: 5,
      }),
    ).toMatchObject({ status: "completed", operation: "search", matches: [14] });
    expect(await tools.read({ callId: "r3", path: "@nowhere/x" })).toMatchObject({
      status: "rejected",
      reason: expect.stringContaining("unknown address kind") as string,
    });
    const effects = (await journal.readSubmission(scope))?.effects ?? [];
    expect(effects.filter((e) => ["r1", "s1"].includes(e.effectId))).toHaveLength(2);
    expect(effects.length).toBeGreaterThanOrEqual(2);
    expect(effects.every((e) => e.outcome !== null)).toBe(true);
  } finally {
    await close();
  }
});

it("the write tool reaches an artifact only when the admitted run allows model writes", async () => {
  const refused = await open(false);
  try {
    expect(
      await refused.tools.write?.({
        callId: "w1",
        path: "@out/n.md",
        mode: "create",
        expectedRevision: null,
        content: "x",
      }),
    ).toMatchObject({ status: "rejected" });
  } finally {
    await refused.close();
  }
  const allowed = await open(true);
  try {
    expect(
      await allowed.tools.write?.({
        callId: "w2",
        path: "@out/n.md",
        mode: "create",
        expectedRevision: null,
        content: "kept",
      }),
    ).toMatchObject({ status: "completed", operation: "write" });
    expect(await allowed.tools.read({ callId: "r4", path: "@out/n.md" })).toMatchObject({
      text: "kept",
    });
    // A real file is still written by the file path, never an address.
    expect(
      await allowed.tools.write?.({
        callId: "w3",
        path: "plain.txt",
        mode: "create",
        expectedRevision: null,
        content: "p",
      }),
    ).toMatchObject({ status: "completed", operation: "write" });
  } finally {
    await allowed.close();
  }
});
