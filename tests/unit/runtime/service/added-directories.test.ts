import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, parse } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

function object(value: unknown): ControlObject {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected object");
  return value as ControlObject;
}
let nextId = 0;
async function rpc(connection: PrivateLocalConnection, method: string, params: ControlObject) {
  const reply = parseRpcEnvelope(
    await connection.sendFrame(encodeRpcRequest(method, `dirs-${++nextId}`, params)),
  );
  if (reply.kind !== "response" || "error" in reply)
    throw new Error(`request failed: ${JSON.stringify(reply)}`);
  return object(reply.result);
}

const sypiHome = process.env["SYPI_HOME"];
afterEach(() => {
  if (sypiHome === undefined) delete process.env["SYPI_HOME"];
  else process.env["SYPI_HOME"] = sypiHome;
});

const ok = (directories: readonly string[], warnings: readonly object[] = []) => ({
  ok: true,
  directories,
  warnings,
});

it("added directories belong to the workspace: every session there, never another workspace", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-added-dirs-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  const otherWorkspace = join(directory, "other-workspace");
  const added = join(directory, "added");
  mkdirSync(stateDirectory, { mode: 0o700 });
  for (const folder of [workspaceDirectory, otherWorkspace, added]) mkdirSync(folder);
  /** One runtime lifetime in `workspace`: connect, run `body`, shut down. */
  const lifetime = async (
    workspace: string,
    body: (peer: RemoteProfilePeer, connection: PrivateLocalConnection) => Promise<void>,
  ) => {
    const application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
    });
    const user = await connectPrivateLocalService({
      clientInstanceId: "private-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    try {
      await body(createRemoteProfilePeer(user), user);
    } finally {
      await user.close();
      await application.close();
    }
  };
  const servedId = async (connection: PrivateLocalConnection) => {
    const id = object((await rpc(connection, "client.runtime.open", {}))["profile"])["id"];
    if (typeof id !== "string") throw new Error("missing profile");
    return id;
  };
  const instructions = async (connection: PrivateLocalConnection, profileId: string) => {
    const text = (await rpc(connection, "client.profile.instructions.preview", { profileId }))[
      "instructions"
    ];
    if (typeof text !== "string") throw new Error("preview has no instructions");
    return text;
  };
  let sessionA = "";
  try {
    await lifetime(workspaceDirectory, async (peer, connection) => {
      sessionA = await servedId(connection);
      await expect(peer.workspaceDirectories("add", added)).resolves.toEqual(ok([added]));
      expect(await instructions(connection, sessionA)).toContain(`- ${added}`);

      // A session on another profile of the same workspace sees the roots too.
      const created = await peer.createProfile("Session B");
      if (created.status !== "created") throw new Error("session B was not created");
      const sessionB = created.profile.id;
      expect(await instructions(connection, sessionB)).toContain(`- ${added}`);
      await peer.selectProfile(sessionB);
      await expect(peer.workspaceDirectories("list")).resolves.toEqual(ok([added]));
      // So does a copy of the profile (a fork or handoff target).
      const copy = await peer.saveDraftAsCopy(sessionA, "Copy of A");
      if (copy.status !== "copied") throw new Error("copy failed");
      expect(await instructions(connection, copy.profile.id)).toContain(`- ${added}`);
    });
    // Another workspace on the same state directory never sees them.
    await lifetime(otherWorkspace, async (peer, connection) => {
      expect(await instructions(connection, sessionA)).not.toContain(added);
      await servedId(connection);
      await expect(peer.workspaceDirectories("list")).resolves.toEqual(ok([]));
    });
    // A restart keeps them, for any session; removal ends them for all.
    await lifetime(workspaceDirectory, async (peer, connection) => {
      expect(await instructions(connection, sessionA)).toContain(`- ${added}`);
      await servedId(connection);
      await expect(peer.workspaceDirectories("remove", added)).resolves.toEqual(ok([]));
      await expect(peer.workspaceDirectories("remove", added)).resolves.toMatchObject({
        ok: false,
      });
      expect(await instructions(connection, sessionA)).not.toContain(added);
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("refuses the workspace and SyPi's state, allows broad roots with a warning, drops swapped roots", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-added-refuse-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  const home = join(directory, "sypi-home");
  const linkToState = join(directory, "link-to-state");
  const added = join(directory, "added");
  mkdirSync(stateDirectory, { mode: 0o700 });
  for (const folder of [workspaceDirectory, home, added, join(workspaceDirectory, "inner")])
    mkdirSync(folder);
  symlinkSync(stateDirectory, linkToState);
  process.env["SYPI_HOME"] = home;
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory,
  });
  const user = await connectPrivateLocalService({
    clientInstanceId: "private-user",
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  try {
    const peer = createRemoteProfilePeer(user);
    const profileId = object((await rpc(user, "client.runtime.open", {}))["profile"])["id"];
    const refused: [string, RegExp][] = [
      [workspaceDirectory, /part of the workspace/],
      [join(workspaceDirectory, "inner"), /part of the workspace/],
      [stateDirectory, /SyPi's own state/],
      [linkToState, /SyPi's own state/],
      [home, /SyPi's own state/],
      [join(stateDirectory, "directories"), /SyPi's own state/],
    ];
    for (const [path, reason] of refused) {
      const result = await peer.workspaceDirectories("add", path);
      expect(result, path).toMatchObject({ ok: false });
      expect(result.ok ? "" : result.reason, path).toMatch(reason);
    }
    await expect(peer.workspaceDirectories("list")).resolves.toEqual(ok([]));

    const broad: [string, RegExp][] = [
      [parse(directory).root, /filesystem root/],
      [homedir(), /home directory/],
      [directory, /contains the workspace/],
      [
        process.platform === "win32" ? (process.env["SystemRoot"] ?? "") : "/etc",
        /system directory/,
      ],
    ];
    for (const [path, reason] of broad) {
      const result = await peer.workspaceDirectories("add", path);
      expect(result, path).toMatchObject({ ok: true });
      const physical = realpathSync(path);
      expect(result.ok ? result.warnings : [], path).toContainEqual({
        path: physical,
        reason: expect.stringMatching(reason),
      });
      await peer.workspaceDirectories("remove", physical);
    }
    await expect(peer.workspaceDirectories("add", added)).resolves.toEqual(ok([added]));

    // A stored root later replaced by a link to the state directory is dropped when resolved.
    const preview = async () =>
      object(await rpc(user, "client.profile.instructions.preview", { profileId }))["instructions"];
    expect(await preview()).toContain(`- ${added}`);
    rmSync(added, { recursive: true });
    symlinkSync(stateDirectory, added);
    expect(await preview()).not.toContain(`- ${added}`);
  } finally {
    await user.close();
    await application.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("keeps the directories user-only: an agent-side principal is refused", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-added-principal-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  const added = join(directory, "added");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  mkdirSync(added);
  const application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
  const connect = (credentialPath: string) =>
    connectPrivateLocalService({
      clientInstanceId: "private-other",
      socketPath: application.socketPath,
      credentialPath,
    });
  const model = await connect(application.credentialPaths.model);
  const user = await connect(application.credentialPaths.user);
  try {
    const refused = parseRpcEnvelope(
      await model.sendFrame(
        encodeRpcRequest("client.workspace.directories", "dirs-model", {
          action: "add",
          path: added,
        }),
      ),
    );
    expect(refused).toMatchObject({ kind: "response", error: { code: -32001 } });
    await expect(createRemoteProfilePeer(user).workspaceDirectories("list")).resolves.toEqual(
      ok([]),
    );
  } finally {
    await model.close();
    await user.close();
    await application.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
