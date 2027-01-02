import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import { parseProviderAuthResult } from "../../../../packages/protocol/src/provider-auth-contract.ts";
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
          kind: "openai-compatible",
          url: "http://127.0.0.1:9/v1/chat/completions",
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
  const auth = async (params: { action: "list" } | { action: "models"; credentialId: string }) => {
    const reply = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest("client.provider.auth", params.action, params)),
    );
    return parseProviderAuthResult("result" in reply ? reply.result : undefined);
  };
  try {
    const listed = await auth({ action: "list" });
    expect(listed.customFile).toEqual({
      enabled: true,
      path: providersFile,
      loaded: ["my-gateway"],
      problems: [],
    });
    expect(listed.providers).toContain("my-gateway");
    expect(listed.accounts).toMatchObject([{ provider: "my-gateway", model: "my-model" }]);
    const { models } = await auth({
      action: "models",
      credentialId: listed.accounts[0]?.id ?? "",
    });
    expect(models).toMatchObject([{ id: "my-model", contextWindow: 32_000 }]);
  } finally {
    await client.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  }
});
