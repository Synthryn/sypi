import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach } from "vitest";
import { startAdmitted } from "../../../helpers/service-provider-rpc.ts";
import type { ActivityEvent } from "../../../../packages/protocol/src/event-contract.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  ProfileDefinition,
  ProfileEntry,
  SectionSchemas,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import { AgentRuntime } from "../../../../packages/runtime/src/providers/antigravity/agent.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import {
  createClientSubmitHandler,
  issueClientSelectionToken,
} from "../../../../packages/runtime/src/sessions/client-submit.ts";
import { openJournal, type OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { TodoStore } from "../../../../packages/runtime/src/tools/todo.ts";
import type { ManagedFileOwnerPort } from "../../../../packages/runtime/src/tools/managed-files/types.ts";
import type {
  CommandToolCall,
  CommandToolExecutor,
} from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { RunTools, configureRunTools } from "../../../../packages/runtime/src/agent/run-tools.ts";

const FAKE = fileURLToPath(new URL("../acp/fake-agent.fixture.mjs", import.meta.url));
const identity = { runtimeId: "runtime-acp", historyId: "history-acp" };
const execution: ExecutionIdentity = {
  profileId: "profile-acp",
  runId: "run-acp",
  generation: "generation-acp",
  configRevision: "revision-acp",
};
export const selection = {
  accountId: "agent-account",
  apiKey: "unused-placeholder",
  model: "gemini-test",
};
const schemas: SectionSchemas = {
  authReferences: { kind: "object", fields: {} },
  appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
  permissionRequests: { kind: "object", fields: {} },
  pluginConfiguration: { kind: "namespaces" },
};

function profiles(): ProfileDraftCatalog {
  const definition: ProfileDefinition = {
    id: execution.profileId,
    displayName: "Agent Profile",
    revision: "saved:1",
    sections: { appearance: { local: { theme: "day" } } },
  };
  return new ProfileDraftCatalog({
    profiles: new Map<string, ProfileEntry>([
      [execution.profileId, { status: "available", definition }],
    ]),
    schemas,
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

const roots: string[] = [];
const journals: OpenJournal[] = [];
const agents: AgentRuntime[] = [];
afterEach(async () => {
  for (const agent of agents.splice(0)) agent.closeAll();
  for (const journal of journals.splice(0)) await journal.close?.();
  // Windows keeps a running program's file until the process has gone.
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

/** A run with a real journal, a workspace and a fake agent installed the way the managed install would be. */
export async function setup(
  config: object | undefined,
  onEvent: (event: ActivityEvent) => void = () => undefined,
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-acp-turn-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "notes.txt"), "one\ntwo\n");
  const install = join(root, "agent");
  const agent = new AgentRuntime(install, "Google Antigravity", { fetcher: fetch });
  agents.push(agent);
  if (config !== undefined) {
    mkdirSync(join(install, "1.0.0"), { recursive: true });
    // Node itself under the agent's name: Windows runs no `#!` script.
    const name = process.platform === "win32" ? "agent.exe" : "agent";
    const program = join(install, "1.0.0", name);
    if (process.platform === "win32") copyFileSync(process.execPath, program);
    else symlinkSync(process.execPath, program);
    writeFileSync(
      join(install, "install.json"),
      JSON.stringify({
        version: "1.0.0",
        cmd: `./${name}`,
        args: [FAKE, JSON.stringify(config)],
        sha256: "0".repeat(64),
        sourceUrl: "https://dl.google.com/agent.zip",
      }),
    );
  }
  mkdirSync(join(root, "originals"), { recursive: true, mode: 0o700 });
  const journal = await openJournal(join(root, "journal.sqlite"));
  journals.push(journal);
  const tools = new RunTools({ todos: new TodoStore(join(root, "todos")), heartbeatMs: 0 });
  configureRunTools(journal, tools);
  const owner: ManagedFileOwnerPort = {
    requestEdit: async () => undefined,
    requestWrite: async () => undefined,
    isRevoked: () => false,
    isRevokedNow: () => false,
  };
  const runtime = new RuntimeFileExecutionOwner({
    workspaceRoot: workspace,
    policy: { grants: [{ id: "all", directory: ".", operations: ["read"] }] },
    originalsDirectory: join(root, "originals"),
    owner,
    profiles: profiles(),
    journal,
  });
  const submitted = await createClientSubmitHandler({
    runtime,
    trusted: {
      identity: { ...identity, sessionId: "session-acp" },
      clientId: "client-acp",
      execution,
    },
  })(
    encodeRpcRequest("client.session.submit", "submit-acp", {
      sequenceId: "acp-1",
      payload: { text: "Change the second line." },
      selectionRevision: issueClientSelectionToken({
        identity: { ...identity, sessionId: "session-acp" },
        clientId: "client-acp",
        execution,
      }),
    }),
  );
  if (!submitted.response || !submitted.admitted) throw new Error("submission was not admitted");
  if (parseRpcEnvelope(submitted.response).kind !== "response") throw new Error("not admitted");
  const admitted = await startAdmitted(journal, submitted.admitted);
  const events: ActivityEvent[] = [];
  tools.bind(admitted.admission.scope, (event) => {
    events.push(event);
    onEvent(event);
  });
  return { workspace, agent, journal, admitted, events };
}

export const chunk = (kind: string, text: string) => ({
  update: { sessionUpdate: kind, content: { type: "text", text } },
});
export const frame = (sessionUpdate: string, rest: Record<string, unknown>) => ({
  update: { sessionUpdate, ...rest },
});

export function commands(allow: boolean) {
  const asked: CommandToolCall[] = [];
  const executor: CommandToolExecutor = {
    execute: () => Promise.reject(new Error("the agent runs its own commands")),
    decide: ({ call }) => {
      asked.push(call);
      return Promise.resolve(allow);
    },
  };
  return { executor, asked };
}

export type BoxAdmitted = Awaited<ReturnType<typeof setup>>["admitted"];
