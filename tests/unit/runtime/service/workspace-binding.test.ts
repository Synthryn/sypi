import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { withShortStateDirectory } from "../../../helpers/plugin-activation.ts";

type Reply = { result: ControlObject } | { error: { code: number; message: string } };

interface Fixture {
  root: string;
  folders: { a: string; b: string; c: string };
  window: (clientInstanceId: string) => Promise<Rpc>;
}

type Rpc = (method: string, params?: ControlObject) => Promise<Reply>;

// The root goes even when the runtime fails to start or to close.
async function withRuntime(run: (f: Fixture) => Promise<void>): Promise<void> {
  await withShortStateDirectory("sypi-workspace-binding-", async (state) => {
    const root = realpathSync(state);
    const stateDirectory = join(root, "state");
    const folders = { a: join(root, "a"), b: join(root, "b"), c: join(root, "c") };
    mkdirSync(stateDirectory, { mode: 0o700 });
    for (const folder of Object.values(folders)) mkdirSync(folder);
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: folders.a,
      provider: {
        kind: "messages",
        label: "Offline binding",
        credentialReference: "binding-credential",
        modelReference: "binding-model",
        selection: {
          accountId: "binding-account",
          apiKey: "synthetic-key",
          model: "synthetic-model",
        },
        maxOutputTokens: 32,
        fetcher: async () => new Response("unused", { status: 500 }),
      },
    });
    const connections: PrivateLocalConnection[] = [];
    let serial = 0;
    async function window(clientInstanceId: string): Promise<Rpc> {
      const connection = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths.user,
        clientInstanceId,
      });
      connections.push(connection);
      return async (method, params = {}) => {
        const reply = parseRpcEnvelope(
          await connection.sendFrame(encodeRpcRequest(method, `b-${++serial}`, params)),
        );
        if (reply.kind !== "response") throw new Error("expected a response");
        return "error" in reply
          ? { error: { code: reply.error.code, message: reply.error.message } }
          : { result: reply.result as ControlObject };
      };
    }
    try {
      await run({ root, folders, window });
    } finally {
      await Promise.all(connections.map(async (connection) => connection.close()));
      await application.close();
    }
  });
}

const profileOf = (reply: Reply): string => {
  if (!("result" in reply)) throw new Error(JSON.stringify(reply));
  return (reply.result["profile"] as ControlObject)["id"] as string;
};

it("binds a window to the folder its first open names and refuses another one later", async () => {
  await withRuntime(async (f) => {
    const rpc = await f.window("binding-window");
    const profileId = profileOf(await rpc("client.runtime.open", { workspace: f.folders.b }));
    const refusal = {
      error: { code: -32004, message: `this window already works in ${f.folders.b}` },
    };
    expect(await rpc("client.runtime.open", { workspace: f.folders.c })).toEqual(refusal);
    // A new chat keeps the window in its folder.
    expect(await rpc("client.session.create", { profileId })).toHaveProperty("result");
    expect(await rpc("client.runtime.open", { workspace: f.folders.c })).toEqual(refusal);
    expect(await rpc("client.runtime.open")).toHaveProperty("result");
    expect(await rpc("client.runtime.open", { workspace: f.folders.b })).toHaveProperty("result");
    // Another window may still choose any folder.
    const other = await f.window("other-window");
    expect(await other("client.runtime.open", { workspace: f.folders.c })).toHaveProperty("result");
  });
});

it("keeps a window in its folder when the profile it shows is deleted", async () => {
  await withRuntime(async (f) => {
    const rpc = await f.window("binding-window");
    expect(await rpc("client.runtime.open", { workspace: f.folders.b })).toHaveProperty("result");
    const created = await rpc("client.profile.create", { displayName: "Doomed" });
    if (!("result" in created)) throw new Error(JSON.stringify(created));
    const doomed = ((created.result["result"] as ControlObject)["profile"] as ControlObject)["id"];
    expect(await rpc("client.profile.select", { profileId: doomed })).toHaveProperty("result");
    const other = await f.window("other-window");
    expect(await other("client.profile.delete", { profileId: doomed })).toHaveProperty("result");
    expect(profileOf(await rpc("client.runtime.open"))).not.toBe(doomed);
    expect(await rpc("client.runtime.open", { workspace: f.folders.c })).toEqual({
      error: { code: -32004, message: `this window already works in ${f.folders.b}` },
    });
  });
});

it("refuses a workspace that is not an existing folder", async () => {
  await withRuntime(async (f) => {
    const file = join(f.root, "file.txt");
    writeFileSync(file, "x");
    const rpc = await f.window("binding-window");
    for (const workspace of [file, join(f.root, "missing"), "relative/folder"])
      expect(await rpc("client.runtime.open", { workspace })).toEqual({
        error: { code: -32602, message: `no folder at ${workspace}` },
      });
    expect(await rpc("client.runtime.open", { workspace: f.folders.b })).toHaveProperty("result");
  });
});

it("refuses a folder that holds the runtime's own state and says where to go instead", async () => {
  await withRuntime(async (f) => {
    const rpc = await f.window("binding-window");
    expect(await rpc("client.runtime.open", { workspace: f.root })).toEqual({
      error: {
        code: -32013,
        message: `SyPi cannot work in ${f.root} because that folder holds its own data (${join(f.root, "state")}); go into a project folder and start it there`,
      },
    });
    expect(await rpc("client.runtime.open", { workspace: f.folders.b })).toHaveProperty("result");
  });
});

const changed = { error: { code: -32004, message: "runtime workspace identity changed" } };
const answered = (reply: Reply) => expect(reply).toHaveProperty("result");
const contextRefusal = "MCP context profile or workspace is unavailable";

// One request per guard site that checks the folder of the window asking: what a window whose folder
// was removed gets, and what a window whose folder is unchanged gets.
const guards: [
  string,
  string,
  (profileId: string) => ControlObject,
  Reply,
  (reply: Reply) => void,
][] = [
  ["skills", "client.skills.settings.get", (profileId) => ({ profileId }), changed, answered],
  ["mcp", "client.mcp.connection.list", (profileId) => ({ profileId }), changed, answered],
  [
    "mcp-context",
    "client.mcp.context.page",
    (profileId) => ({ profileId, serverId: "absent" }),
    { error: { code: -32004, message: contextRefusal } },
    // Past the folder check, the absent server is the next refusal.
    (reply) =>
      expect(reply).toEqual({ error: expect.not.objectContaining({ message: contextRefusal }) }),
  ],
  [
    "mcp-project-file",
    "client.mcp.projectFile.list",
    (profileId) => ({ profileId }),
    changed,
    answered,
  ],
  [
    "profile-edit",
    "client.profile.instructions.preview",
    (profileId) => ({ profileId }),
    { result: { status: "unavailable" } },
    (reply) =>
      expect(reply).toEqual({ result: expect.not.objectContaining({ status: "unavailable" }) }),
  ],
];

it.each(guards)(
  "checks the asking window's own folder at the %s guard",
  async (_site, method, params, refused, passed) => {
    await withRuntime(async (f) => {
      const inA = await f.window("window-a");
      const inB = await f.window("window-b");
      const profileId = profileOf(await inA("client.runtime.open", { workspace: f.folders.a }));
      expect(await inB("client.runtime.open", { workspace: f.folders.b })).toHaveProperty("result");
      rmSync(f.folders.b, { recursive: true });
      expect(await inB(method, params(profileId))).toEqual(refused);
      passed(await inA(method, params(profileId)));
    });
  },
);
