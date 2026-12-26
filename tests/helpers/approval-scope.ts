import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteWorkspaceSnapshot,
} from "../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcEnvelope,
} from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../packages/runtime/src/service/application/types.ts";
import { seam } from "./reset-probe.ts";
import { notification, result } from "./service-provider-rpc.ts";

/** Appears only in the edit the model asks for, so any frame carrying it shows the call's arguments. */
export const MARKER = "ARGUMENT-MARKER-7f3a91";
const before = "alpha\nbeta\n";
const after = `alpha\n${MARKER}\n`;
const revision = `sha256:${createHash("sha256").update(before).digest("hex")}`;

const event = (value: ControlObject): string => `data: ${JSON.stringify(value)}\n\n`;
const stream = (delta: ControlObject, finish: string): Response =>
  new Response(
    [
      event({
        id: "chatcmpl-scope",
        object: "chat.completion.chunk",
        created: 1_800_000_053,
        model: "alias",
        choices: [{ index: 0, delta, finish_reason: finish }],
      }),
      "data: [DONE]\n\n",
    ].join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

export type Call = (method: string, params?: ControlObject) => Promise<RpcEnvelope>;

export type Approval = NonNullable<RemoteWorkspaceSnapshot["pendingApproval"]>;

/** Every frame a connection receives, as text. */
export function record(connection: Pick<PrivateLocalConnection, "onFrame">): string[] {
  const frames: string[] = [];
  connection.onFrame((frame) => frames.push(new TextDecoder().decode(frame)));
  return frames;
}

/** A runtime whose model asks to edit `allowed/notes.txt`, which waits for an approval. */
export async function startEditRun() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-approval-scope-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspaceDirectory, "allowed"), { recursive: true, mode: 0o700 });
  const file = join(workspaceDirectory, "allowed/notes.txt");
  writeFileSync(file, before);
  let requests = 0;
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
    label: "Private Chat Completions",
    credentialReference: "scope-credential",
    modelReference: "scope-model",
    selection: { accountId: "scope-account", apiKey: "scope-key", model: "scope-model" },
    fetcher: async () =>
      ++requests === 1
        ? stream(
            {
              tool_calls: [
                {
                  index: 0,
                  id: "scope-edit-call",
                  type: "function",
                  function: {
                    name: "edit",
                    arguments: JSON.stringify({
                      path: "allowed/notes.txt",
                      expectedRevision: revision,
                      replacement: after,
                    }),
                  },
                },
              ],
            },
            "tool_calls",
          )
        : stream({ role: "assistant", content: "Done." }, "stop"),
  };
  const start = () =>
    startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      provider,
      grants: [{ id: "edit-note", directory: "allowed", operations: ["read", "edit"] }],
    });
  let application = await start();
  const connections: PrivateLocalConnection[] = [];
  /** A user-credential connection, the way the TUI, headless and ACP clients connect. */
  const connect = async (clientInstanceId: string) => {
    const connection = await connectPrivateLocalService({
      clientInstanceId,
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    connections.push(connection);
    let sequence = 0;
    const call: Call = async (method, params = {}) =>
      parseRpcEnvelope(
        await connection.sendFrame(
          encodeRpcRequest(method, `${clientInstanceId}-${++sequence}`, params),
        ),
      );
    return {
      connection,
      call,
      frames: record(connection),
      peer: createRemoteProfilePeer(connection),
    };
  };
  return {
    get application() {
      return application;
    },
    ctx: seam.ctx,
    connect,
    submit: submitEdit,
    send: sendEdit,
    file: () => readFileSync(file, "utf8"),
    initial: before,
    edited: after,
    /** Stops the runtime and starts it again on the same state, as closing and reopening does. */
    async restart() {
      await Promise.allSettled(connections.splice(0).map((connection) => connection.close()));
      await application.close();
      application = await start();
    },
    async close() {
      await Promise.allSettled(connections.map((connection) => connection.close()));
      await application.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Submits the edit request from `window`; resolves once the runtime accepted it. */
async function sendEdit(window: { call: Call }): Promise<void> {
  const opened = result(await window.call("client.runtime.open", {})) as ControlObject;
  await window.call("client.session.submit", {
    sequenceId: "scope-submission",
    payload: { text: "Edit the notes." },
    selectionRevision: opened["selectionRevision"],
  });
}

/** Submits the edit request from `window`; resolves with the turn's terminal notice. */
async function submitEdit(window: {
  call: Call;
  connection: PrivateLocalConnection;
}): Promise<ControlObject> {
  const terminal = notification(window.connection, "runtime.session.terminal");
  await sendEdit(window);
  return terminal;
}

/** The approval a window's open snapshot shows, or a failure naming that it showed none. */
export async function shownApproval(window: {
  peer: { openWorkspace(): Promise<RemoteWorkspaceSnapshot> };
}): Promise<Approval> {
  const { pendingApproval } = await window.peer.openWorkspace();
  if (!pendingApproval) throw new Error("the window's open snapshot shows no pending approval");
  return pendingApproval;
}
