import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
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

it("added directories are saved with the session, reach the instructions and survive a restart", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-added-dirs-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  const added = join(directory, "added");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  mkdirSync(added);
  /** One runtime lifetime: connect, run `body` with the open profile id, shut down. */
  const lifetime = async (
    body: (connection: PrivateLocalConnection, profileId: string) => Promise<void>,
  ) => {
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
      const profileId = object((await rpc(user, "client.runtime.open", {}))["profile"])["id"];
      if (typeof profileId !== "string") throw new Error("missing profile");
      await body(user, profileId);
    } finally {
      await user.close();
      await application.close();
    }
  };
  const instructions = async (connection: PrivateLocalConnection, profileId: string) => {
    const text = (await rpc(connection, "client.profile.instructions.preview", { profileId }))[
      "instructions"
    ];
    if (typeof text !== "string") throw new Error("preview has no instructions");
    return text;
  };
  try {
    await lifetime(async (connection, profileId) => {
      await rpc(connection, "client.profile.instructions.set", { profileId, text: "Profile." });
      expect(await instructions(connection, profileId)).not.toContain(added);
      await rpc(connection, "client.profile.context.settings.set", {
        profileId,
        updates: { directories: JSON.stringify([added]) },
      });
      expect(await instructions(connection, profileId)).toContain(`- ${added}`);
      // A relative or damaged value never widens the agent's reach.
      for (const bad of [
        "not json",
        JSON.stringify(["relative/dir"]),
        JSON.stringify([added, added]),
      ])
        await expect(
          rpc(connection, "client.profile.context.settings.set", {
            profileId,
            updates: { directories: bad },
          }),
        ).rejects.toThrow(/invalid Context settings/);
      expect(
        object(await rpc(connection, "client.profile.save", { profileId }))["result"],
      ).toMatchObject({ status: "saved" });
    });
    await lifetime(async (connection, profileId) => {
      expect(await instructions(connection, profileId)).toContain(`- ${added}`);
      await rpc(connection, "client.profile.context.settings.set", {
        profileId,
        updates: { directories: "[]" },
      });
      await rpc(connection, "client.profile.save", { profileId });
    });
    await lifetime(async (connection, profileId) => {
      expect(await instructions(connection, profileId)).not.toContain(added);
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 20_000);
