import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  parseProviderAuthRequest,
  parseProviderAuthResult,
} from "../../../../../../packages/protocol/src/provider-auth-contract.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcCallEnvelope,
} from "../../../../../../packages/protocol/src/rpc-envelope.ts";
import { setCustomProviders } from "../../../../../../packages/runtime/src/providers/custom-file/state.ts";
import { ProviderAccounts } from "../../../../../../packages/runtime/src/service/provider-accounts.ts";
import type { RuntimeContext } from "../../../../../../packages/runtime/src/service/application/context.ts";
import { handleProviderRequest } from "../../../../../../packages/runtime/src/service/application/dispatch/provider-requests.ts";

const roots: string[] = [];
afterEach(() => {
  setCustomProviders([], []);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-custom-requests-"));
  roots.push(root);
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  const accounts = new ProviderAccounts(
    join(root, "state"),
    join(root, "workspace"),
    fetch,
    undefined,
    {},
  );
  const ctx = {
    accounts,
    updateAccountBindings: () => undefined,
    providers: [],
    modelCatalogueControllers: new Set(),
  } as unknown as RuntimeContext;
  const call = async (params: unknown) => {
    const envelope = parseRpcEnvelope(
      encodeRpcRequest("client.provider.auth", "1", params as never),
    );
    const reply = await handleProviderRequest(ctx, {
      call: envelope as Extract<RpcCallEnvelope, { kind: "request" }>,
      connectionId: "ui",
    } as never);
    if (!(reply instanceof Uint8Array)) throw new Error("no reply");
    return parseRpcEnvelope(reply);
  };
  return { call, accounts, file: join(root, "config", "providers.json") };
}

const result = (envelope: unknown) => {
  const body = (envelope as { result?: unknown }).result;
  return parseProviderAuthResult(body);
};

it("opens the providers file empty, then reloads what the person wrote in it", async () => {
  const { call, accounts, file } = setup();
  accounts.customFile.configure(true, file);
  const opened = result(await call({ action: "custom-file", operation: "open" }));
  expect(opened.customFile).toEqual({ enabled: true, path: file, loaded: [], problems: [] });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ providers: [] });

  writeFileSync(
    file,
    JSON.stringify({
      providers: [
        {
          id: "local-llm",
          kind: "openai-compatible",
          url: "http://127.0.0.1:8080/v1/chat/completions",
          models: [{ id: "tiny" }],
        },
        { id: "broken", kind: "openai-compatible", url: "http://example.com/x", models: [] },
      ],
    }),
  );
  expect(
    result(await call({ action: "custom-file", operation: "status" })).customFile?.loaded,
  ).toEqual([]);
  const reloaded = result(await call({ action: "custom-file", operation: "reload" }));
  expect(reloaded.customFile?.loaded).toEqual(["local-llm"]);
  expect(reloaded.customFile?.problems).toHaveLength(1);
  expect(reloaded.providers).toContain("local-llm");
  expect(reloaded.catalogue?.some((entry) => entry.id === "local-llm")).toBe(true);
});

it("answers a plain refusal when the file is switched off, and rejects an unknown operation", async () => {
  const { call } = setup();
  const refused = await call({ action: "custom-file", operation: "open" });
  expect(JSON.stringify(refused)).toContain("Turn on providers.customFile first");
  expect(() => parseProviderAuthRequest({ action: "custom-file", operation: "delete" })).toThrow(
    /Invalid login field/u,
  );
  expect(parseProviderAuthRequest({ action: "custom-file", operation: "status" })).toEqual({
    action: "custom-file",
    operation: "status",
  });
});
