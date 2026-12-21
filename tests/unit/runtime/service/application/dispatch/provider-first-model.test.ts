import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { parseProviderAuthResult } from "../../../../../../packages/protocol/src/provider-auth-contract.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcCallEnvelope,
} from "../../../../../../packages/protocol/src/rpc-envelope.ts";
import { chatProvider } from "../../../../../../packages/runtime/src/providers/registry.ts";
import { ProviderAccounts } from "../../../../../../packages/runtime/src/service/provider-accounts.ts";
import type { RuntimeContext } from "../../../../../../packages/runtime/src/service/application/context.ts";
import { handleProviderRequest } from "../../../../../../packages/runtime/src/service/application/dispatch/provider-requests.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function addDeepseek(listed: string[]) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-first-model-"));
  roots.push(root);
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  const fetcher = (() =>
    Promise.resolve(
      Response.json({ object: "list", data: listed.map((id) => ({ id })) }),
    )) as typeof fetch;
  const accounts = new ProviderAccounts(
    join(root, "state"),
    join(root, "workspace"),
    fetcher,
    undefined,
    {},
  );
  const ctx = {
    accounts,
    updateAccountBindings: () => undefined,
    providers: [],
    modelCatalogueControllers: new Set(),
  } as unknown as RuntimeContext;
  const envelope = parseRpcEnvelope(
    encodeRpcRequest("client.provider.auth", "1", {
      action: "api-key",
      account: { provider: "deepseek", accountId: "main", model: "", optionsJson: "" },
      apiKey: "sk-live-0123456789",
    }),
  );
  const reply = await handleProviderRequest(ctx, {
    call: envelope as Extract<RpcCallEnvelope, { kind: "request" }>,
    connectionId: "ui",
  } as never);
  if (!(reply instanceof Uint8Array)) throw new Error("no reply");
  const result = parseProviderAuthResult((parseRpcEnvelope(reply) as { result?: unknown }).result);
  return { result, models: accounts.auth.store.identities().map(({ binding }) => binding.model) };
}

it("starts a new account on the first model its provider lists, not the descriptor default", async () => {
  const fallback = chatProvider("deepseek")?.defaultModel;
  expect(fallback).toBe("deepseek-v4-pro");
  const { result, models } = await addDeepseek(["deepseek-chat", "deepseek-v4-pro"]);
  expect(models).toEqual(["deepseek-chat"]);
  expect(result.models?.map((model) => model.id)).toEqual(["deepseek-chat", "deepseek-v4-pro"]);
  expect(result.models?.[0]?.contextWindow).toBe(1_000_000);
});
