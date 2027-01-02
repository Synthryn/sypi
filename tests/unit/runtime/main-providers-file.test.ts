import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { connectPrivateLocalService } from "../../../packages/client/src/local-connection.ts";
import { parseProviderAuthResult } from "../../../packages/protocol/src/provider-auth-contract.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../packages/protocol/src/rpc-envelope.ts";
// The test runner tracks imports, not spawned scripts: this ties the CLI's sources to this file, and
// transforms them while collecting. Awaited because the lint refuses an import that is not assigned.
await import("../../../packages/runtime/src/main.ts");

const mainPath = fileURLToPath(new URL("../../../packages/runtime/src/main.ts", import.meta.url));

it("a runtime started with a providers file in --tuning knows its providers before any client sends settings", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-main-file-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace);
  const providersFile = join(root, "providers.json");
  writeFileSync(
    providersFile,
    JSON.stringify({
      providers: [
        {
          id: "my-gateway",
          kind: "openai-compatible",
          url: "http://127.0.0.1:9/v1/chat/completions",
          models: [{ id: "my-model" }],
        },
        { id: "broken", kind: "openai-compatible", url: "http://127.0.0.1:9/v1", models: [] },
      ],
    }),
  );
  const child = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      mainPath,
      "--state-directory",
      state,
      "--workspace",
      workspace,
      "--tuning",
      JSON.stringify({ providersFile }),
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const closed = once(child, "close");
  onTestFinished(async () => {
    child.kill("SIGKILL");
    await closed;
  });
  let socketPath = "";
  let credentialPath = "";
  for await (const line of createInterface({ input: child.stdout })) {
    if (line.startsWith("Socket: ")) socketPath = line.slice("Socket: ".length);
    if (line.startsWith("User credential: ")) {
      credentialPath = line.slice("User credential: ".length);
      break;
    }
  }
  const client = await connectPrivateLocalService({ socketPath, credentialPath });
  onTestFinished(() => client.close());

  const reply = parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest("client.provider.auth", "list", { action: "list" })),
  );
  const listed = parseProviderAuthResult("result" in reply ? reply.result : undefined);
  expect(listed.customFile).toMatchObject({
    path: providersFile,
    loaded: ["my-gateway"],
    problems: [expect.stringContaining("broken")],
  });
  expect(listed.accounts).toMatchObject([{ provider: "my-gateway", model: "my-model" }]);
});
