import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

interface Runtime {
  rpc(method: string, params?: ControlObject): Promise<ControlObject>;
  /** The error code of a call that must be refused. */
  fail(method: string, params?: ControlObject): Promise<number>;
  close(): Promise<void>;
}

/** One state directory that a test can start runtimes on, and seed between restarts. */
export async function withState(
  run: (state: { stateDirectory: string; start: () => Promise<Runtime> }) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-stored-session-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  try {
    await run({
      stateDirectory,
      async start() {
        const application = await startPrivateRuntimeApplication({
          stateDirectory,
          workspaceDirectory,
        });
        const client = await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
        });
        let serial = 0;
        const call = async (method: string, params: ControlObject = {}) =>
          parseRpcEnvelope(
            await client.sendFrame(encodeRpcRequest(method, `s-${++serial}`, params)),
          );
        return {
          async rpc(method, params) {
            const reply = await call(method, params);
            if (reply.kind !== "response" || "error" in reply)
              throw new Error(JSON.stringify(reply));
            return reply.result as ControlObject;
          },
          async fail(method, params) {
            const reply = await call(method, params);
            if (reply.kind !== "response" || !("error" in reply))
              throw new Error(`expected a refusal: ${JSON.stringify(reply)}`);
            return reply.error.code;
          },
          async close() {
            await client.close();
            await application.close();
          },
        };
      },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const field = (value: unknown, key: string): string =>
  (value as Record<string, string>)[key] as string;
