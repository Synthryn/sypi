import { createServer, type Server } from "node:http";
import { afterEach, expect, it } from "vitest";
import { askRoleChain } from "../../../../packages/runtime/src/service/application/role-fallback.ts";
import { parseTransportPolicy } from "../../../../packages/runtime/src/service/application/transport-policy.ts";
import {
  chainFor,
  localRoleMayUse,
  type ModelFallbackPolicy,
} from "../../../../packages/runtime/src/sessions/provider-fallback.ts";

const ref = (name: string) => ({
  credentialReference: `cred-${name}`,
  modelReference: `ref-${name}`,
});
const local = (endpoint: string) => ({
  kind: "chat-completions",
  service: "local",
  local: { endpoint },
  credentialReference: "cred-local",
  modelReference: "ref-local",
  selection: { model: "local" },
  fetcher: fetch,
});
const remote = { ...ref("paid"), selection: { model: "paid" }, fetcher: fetch };
const base: ModelFallbackPolicy = {
  chain: [ref("paid")],
  revert: "next-turn",
  on: "all",
  localRoles: ["fast"],
};

let server: Server | undefined;
afterEach(() => void server?.close());
const listen = async (handler: Parameters<typeof createServer>[1]): Promise<string> => {
  server = createServer(handler);
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/v1/chat/completions`;
};
const context = (policy: ModelFallbackPolicy, own: unknown) =>
  ({
    providerForRole: () => own,
    providers: [own, remote],
    requestTuning: undefined,
    accounts: { supportedWindow: () => undefined },
    modelFallback: { policy },
  }) as never;
const askEndpoint = async (provider: {
  local?: { endpoint: string };
  selection: { model: string };
}) => {
  if (!provider.local) return { status: "answered", text: "REMOTE" } as const;
  try {
    const response = await fetch(provider.local.endpoint, { method: "POST" });
    return { status: "answered", text: await response.text() } as const;
  } catch {
    return { status: "failed", reason: "connection refused" } as const;
  }
};

it("a role bound to a loopback server is answered by it", async () => {
  const endpoint = await listen((_req, res) => void res.end("from-stub"));
  const answer = await askRoleChain(
    context(base, local(endpoint)),
    {} as never,
    "fast",
    askEndpoint,
  );
  expect(answer).toEqual({ status: "answered", text: "from-stub" });
});

it("a down local server never falls back to the shared remote model", async () => {
  const endpoint = await listen((_req, res) => void res.end());
  server?.close();
  const answer = await askRoleChain(
    context(base, local(endpoint)),
    {} as never,
    "fast",
    askEndpoint,
  );
  expect(answer).toEqual({ status: "failed", reason: "connection refused" });
  expect(chainFor(base, "fast")).toEqual([]);
});

it("a fallback the user set for the local role is still followed", async () => {
  const endpoint = await listen((_req, res) => void res.end());
  server?.close();
  const policy = { ...base, roleChains: { fast: [ref("paid")] } } as ModelFallbackPolicy;
  const answer = await askRoleChain(
    context(policy, local(endpoint)),
    {} as never,
    "fast",
    askEndpoint,
  );
  expect(answer).toEqual({ status: "answered", text: "REMOTE" });
});

it("a non-local role keeps the shared chain", () => {
  expect(chainFor(base, "plan")).toEqual([ref("paid")]);
});

it("a local role refuses a non-loopback endpoint unless the user allowed it", () => {
  expect(localRoleMayUse(base, local("http://127.0.0.1:11434/v1/chat/completions"))).toBe(true);
  expect(localRoleMayUse(base, local("https://models.example.com/v1/chat/completions"))).toBe(
    false,
  );
  expect(localRoleMayUse(base, remote as never)).toBe(false);
  expect(
    localRoleMayUse(
      { ...base, localAllowRemote: true },
      local("https://models.example.com/v1/chat/completions"),
    ),
  ).toBe(true);
  expect(
    localRoleMayUse(
      { ...base, localAllowRemote: true },
      local("http://models.example.com/v1/chat/completions"),
    ),
  ).toBe(false);
  expect(
    localRoleMayUse(
      { ...base, localAllowRemote: true },
      local("http://127.0.0.1:11434/v1/chat/completions"),
    ),
  ).toBe(true);
});

it("the policy takes local roles and refuses an unknown role", () => {
  const raw = { chain: [], revert: "stay", on: "all" };
  expect(
    parseTransportPolicy({
      modelFallback: { ...raw, localRoles: ["fast"], localAllowRemote: false },
    }),
  ).toMatchObject({ modelFallback: { localRoles: ["fast"], localAllowRemote: false } });
  expect(parseTransportPolicy({ modelFallback: { ...raw, localRoles: ["nope"] } })).toBe(
    "invalid model fallback",
  );
});
