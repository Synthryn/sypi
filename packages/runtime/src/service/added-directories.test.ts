import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeer,
} from "../../../client/src/remote-profile-peer.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "./application.ts";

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

it("added directories belong to one session: never another session, workspace or copy", async () => {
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
      await expect(peer.sessionDirectories("add", added)).resolves.toEqual({
        ok: true,
        directories: [added],
      });
      expect(await instructions(connection, sessionA)).toContain(`- ${added}`);

      // Another session on the same state directory never sees session A's roots.
      const created = await peer.createProfile("Session B");
      if (created.status !== "created") throw new Error("session B was not created");
      const sessionB = created.profile.id;
      expect(await instructions(connection, sessionB)).not.toContain(added);
      await peer.selectProfile(sessionB);
      await expect(peer.sessionDirectories("list")).resolves.toEqual({ ok: true, directories: [] });
      await peer.selectProfile(sessionA);
      await expect(peer.sessionDirectories("list")).resolves.toEqual({
        ok: true,
        directories: [added],
      });
      // A copy of the profile (a fork or handoff target) starts with none.
      const copy = await peer.saveDraftAsCopy(sessionA, "Copy of A");
      if (copy.status !== "copied") throw new Error("copy failed");
      expect(await instructions(connection, copy.profile.id)).not.toContain(added);
    });
    // Another workspace on the same state directory never sees them either, and a restart keeps them.
    await lifetime(otherWorkspace, async (peer, connection) => {
      expect(await instructions(connection, sessionA)).not.toContain(added);
      await servedId(connection);
      await expect(peer.sessionDirectories("add", added)).resolves.toMatchObject({ ok: true });
    });
    await lifetime(workspaceDirectory, async (peer, connection) => {
      expect(await instructions(connection, sessionA)).toContain(`- ${added}`);
      await peer.selectProfile(sessionA);
      await expect(peer.sessionDirectories("remove", added)).resolves.toEqual({
        ok: true,
        directories: [],
      });
      await expect(peer.sessionDirectories("remove", added)).resolves.toMatchObject({ ok: false });
      expect(await instructions(connection, sessionA)).not.toContain(added);
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 40_000);

it("refuses roots that hold the workspace, SyPi's state or the system", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-added-refuse-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  const home = join(directory, "sypi-home");
  const linkToState = join(directory, "link-to-state");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  mkdirSync(home);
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
    await rpc(user, "client.runtime.open", {});
    const refused: [string, RegExp][] = [
      ["/", /filesystem root/],
      [homedir(), /home directory/],
      [dirname(workspaceDirectory), /contains the workspace/],
      [workspaceDirectory, /part of the workspace/],
      [stateDirectory, /SyPi's own state/],
      [linkToState, /SyPi's own state/],
      [dirname(stateDirectory), /contains the workspace/],
      [home, /SyPi's own state/],
      [join(homedir(), ".sypi"), /SyPi's own state|does not exist/],
      ["/etc", /system directory/],
      ["/usr", /system directory/],
    ];
    for (const [path, reason] of refused) {
      const result = await peer.sessionDirectories("add", path);
      expect(result, path).toMatchObject({ ok: false });
      expect(result.ok ? "" : result.reason, path).toMatch(reason);
    }
    await expect(peer.sessionDirectories("list")).resolves.toEqual({ ok: true, directories: [] });
  } finally {
    await user.close();
    await application.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);
