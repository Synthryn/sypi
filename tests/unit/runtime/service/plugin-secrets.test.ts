import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";

const params = { origin: "local:db", packageId: "database", secretId: "password", name: "app" };

it("only the user's connection may set plugin secrets, and only for a secret an installed package declares", async () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-plugin-secret-")));
  mkdirSync(join(root, "workspace"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  const app = await startPrivateRuntimeApplication({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
  });
  const connections = [];
  try {
    for (const principal of ["plugin", "model", "user"] as const) {
      const connection = await connectPrivateLocalService({
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths[principal],
      });
      connections.push(connection);
      for (const [method, extra] of [
        ["client.plugin.secret.set", { value: "hunter2!" }],
        ["client.plugin.secret.status", {}],
        ["client.plugin.secret.clear", {}],
      ] as const) {
        const reply = parseRpcEnvelope(
          await connection.sendFrame(encodeRpcRequest(method, method, { ...params, ...extra })),
        );
        // The user is let in, but no package declares the secret.
        expect(reply).toMatchObject({
          error:
            principal === "user"
              ? { code: -32602, message: "invalid plugin secret" }
              : { code: -32001 },
        });
      }
    }
  } finally {
    for (const connection of connections) await connection.close();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});
