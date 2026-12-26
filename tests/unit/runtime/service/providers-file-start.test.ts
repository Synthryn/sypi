import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";

it("lists the providers file's models before any client has sent its settings", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-file-start-"));
  const workspace = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspace);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const providersFile = join(root, "providers.json");
  writeFileSync(
    providersFile,
    JSON.stringify({
      providers: [
        {
          id: "my-gateway",
          baseUrl: "http://127.0.0.1:9/v1",
          api: "openai",
          models: [{ id: "my-model", contextWindow: 32_000 }],
        },
      ],
    }),
  );
  const application = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    tuning: { providersFile },
  });
  const client = await connectPrivateLocalService({
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  try {
    const reply = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest("client.provider.auth", "list", { action: "list" })),
    );
    expect(JSON.stringify(reply)).toContain("my-gateway");
  } finally {
    await client.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  }
});
