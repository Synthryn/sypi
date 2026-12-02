// A peer on a runtime's private socket: just enough to sign the fake model in over RPC. (The qualify
// helper `connect` also subscribes to plugin contributions; core scenarios have no plugins.)
import { join, resolve, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const dist = (file) => import(pathToFileURL(join(ROOT, "dist", file)).href);

export async function connectPeer(state) {
  const { connectPrivateLocalService } = await dist("packages/client/src/local-connection.js");
  const { createRemoteProfilePeer } = await dist("packages/client/src/remote-profile-peer.js");
  const { encodeRpcRequest, parseRpcEnvelope } = await dist(
    "packages/protocol/src/rpc-envelope.js",
  );
  const connection = await connectPrivateLocalService({
    socketPath: join(state, "runtime.sock"),
    credentialPath: join(state, "runtime-user.token"),
    clientInstanceId: "e2e-seed",
  });
  let serial = 0;
  const rpc = async (method, params) => {
    const reply = parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest(method, `e2e-${++serial}`, params)),
    );
    if (reply.kind !== "response" || !("result" in reply)) throw new Error(JSON.stringify(reply));
    return reply.result;
  };
  const peer = createRemoteProfilePeer(connection);
  const opened = await rpc("client.runtime.open", {});
  return { connection, peer, rpc, profileId: opened.profile.id };
}
