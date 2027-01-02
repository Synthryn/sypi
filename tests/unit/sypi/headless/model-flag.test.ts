import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";
import { runHeadless } from "../../../../apps/sypi/src/headless/index.ts";
import { defaultConfig } from "../../../../apps/sypi/src/config/schema.ts";
import { connectRuntime } from "../../../../apps/sypi/src/runtime/connect.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { io, sse } from "./harness.ts";

describe("--model", () => {
  it("applies to one run and leaves the saved choice working", async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-model-flag-"));
    const stateDirectory = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspace);
    const reply = await sse({ content: "ok" }, "stop").text();
    const asked: string[] = [];
    const server = createServer((request, response) => {
      if (request.url?.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: "model-one" }, { id: "model-two" }] }));
        return;
      }
      let body = "";
      request.on("data", (part) => (body += String(part)));
      request.on("end", () => {
        asked.push((JSON.parse(body) as { model: string }).model);
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(reply);
      });
    });
    await once(server.listen(0, "127.0.0.1"), "listening");
    const { port } = server.address() as AddressInfo;
    new ProviderAccounts(stateDirectory, workspace).saveCredential(
      {
        provider: "custom-endpoint",
        accountId: "mine",
        model: "model-one",
        optionsJson: JSON.stringify({
          route: { url: `http://127.0.0.1:${port}/v1/chat/completions`, confirm: "" },
        }),
      },
      "sk-test-0123456789",
    );
    const app = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory: workspace,
      commandPolicy: { grants: [] },
    });
    const open: Parameters<typeof runHeadless>[3] = async (_options, _env, client) =>
      Object.assign(
        await connectRuntime(
          { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user },
          workspace,
          client,
        ),
        { hostToolsEnabled: false, handoff: defaultConfig(root).handoff },
      );
    const run = async (argv: string[]) => {
      const streams = io();
      const code = await runHeadless(argv, streams, {}, open);
      return { code, err: streams.err, out: streams.out };
    };
    try {
      // The user's saved choice: model-one as the profile's default.
      const session = await connectRuntime(
        { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user },
        workspace,
        createClientStore(),
      );
      const listing = await session.models.models();
      if (!listing.ok) throw new Error(listing.reason);
      const one = listing.models.find((entry) => entry.model === "model-one");
      expect(await session.models.select(one as NonNullable<typeof one>, undefined, true)).toEqual({
        ok: true,
      });
      await session.close();

      expect(await run(["--print", "hi"])).toMatchObject({ code: 0 });
      expect(await run(["--model", "model-two", "--print", "hi"])).toMatchObject({ code: 0 });
      expect(await run(["--print", "hi"])).toMatchObject({ code: 0 });
      expect(asked.filter((model) => model !== "").slice(-3)).toEqual([
        "model-one",
        "model-two",
        "model-one",
      ]);
    } finally {
      await app.waitForActiveDispatches();
      await app.close();
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
