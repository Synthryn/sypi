import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { RuntimeStatus } from "../state/app-state.ts";
import type { RuntimeEndpoint } from "./attach.ts";

export interface RuntimeSession {
  readonly status: RuntimeStatus;
  close(): Promise<void>;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Authenticate to the runtime and open the workspace; the reply names the active profile. */
export async function connectRuntime(
  endpoint: RuntimeEndpoint,
  workspace: string,
): Promise<RuntimeSession> {
  const connection = await connectPrivateLocalService({
    socketPath: endpoint.socketPath,
    credentialPath: endpoint.userCredentialPath,
  });
  try {
    const reply = parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest("client.runtime.open", "open-1", {})),
    );
    if (reply.kind !== "response" || !("result" in reply)) {
      throw new Error("the runtime refused to open the workspace");
    }
    const profile = record(record(reply.result)?.["profile"]);
    const id = profile?.["id"];
    if (typeof id !== "string") throw new Error("the runtime returned no active profile");
    const label = profile?.["displayName"] ?? profile?.["label"] ?? profile?.["name"];
    return {
      status: { profile: typeof label === "string" ? label : id, workspace },
      close: () => connection.close(),
    };
  } catch (error) {
    await connection.close();
    throw error;
  }
}
