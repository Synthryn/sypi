import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseProviderAuthRequest,
  parseProviderAuthResult,
} from "../../../../../../packages/protocol/src/provider-auth-contract.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcCallEnvelope,
} from "../../../../../../packages/protocol/src/rpc-envelope.ts";
import { REGISTRY_URL } from "../../../../../../packages/runtime/src/providers/antigravity/binary.ts";
import { ProviderAccounts } from "../../../../../../packages/runtime/src/service/provider-accounts.ts";
import type { RuntimeContext } from "../../../../../../packages/runtime/src/service/application/context.ts";
import { handleProviderRequest } from "../../../../../../packages/runtime/src/service/application/dispatch/provider-requests.ts";

const ARCHIVE = "https://dl.google.com/agy/agent-1.5.2.zip";
const SHA = "ab".repeat(32);
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-agent-requests-"));
  roots.push(root);
  const state = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(workspace, { mode: 0o700 });
  const downloads: string[] = [];
  const fetcher: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === REGISTRY_URL)
      return Promise.resolve(
        Response.json({
          agents: [
            {
              id: "antigravity-acp",
              version: "1.5.2",
              distribution: {
                binary: {
                  "darwin-aarch64": { archive: ARCHIVE, cmd: "./agent", sha256: SHA },
                  "linux-x86_64": { archive: ARCHIVE, cmd: "./agent", sha256: SHA },
                  "linux-aarch64": { archive: ARCHIVE, cmd: "./agent", sha256: SHA },
                  "darwin-x86_64": { archive: ARCHIVE, cmd: "./agent", sha256: SHA },
                  "windows-aarch64": { archive: ARCHIVE, cmd: "./agent", sha256: SHA },
                  "windows-x86_64": { archive: ARCHIVE, cmd: "./agent", sha256: SHA },
                },
              },
            },
          ],
        }),
      );
    if (init?.method !== "HEAD") downloads.push(url);
    return Promise.resolve(new Response(null, { headers: { "content-length": "100" } }));
  };
  const accounts = new ProviderAccounts(state, workspace, fetcher, undefined, {});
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
  return { call, downloads };
}

const agent = (operation: string, version = "", sha256 = "") => ({
  action: "agent",
  provider: "antigravity",
  operation,
  version,
  sha256,
});

describe("the agent's install through the runtime", () => {
  it("shows the release and downloads nothing until it is approved", async () => {
    const { call, downloads } = setup();
    const status = await call(agent("status"));
    expect(status).toMatchObject({ result: { agent: { state: "missing" } } });

    const shown = await call(agent("disclose"));
    expect(shown).toMatchObject({
      result: { agent: { state: "missing", disclosure: { version: "1.5.2", sha256: SHA } } },
    });
    const refused = await call(agent("install"));
    expect(refused).toMatchObject({
      result: {
        agent: {
          state: "missing",
          reason: expect.stringContaining("needs your approval"),
          disclosure: { sourceUrl: ARCHIVE },
        },
      },
    });
    const stale = await call(agent("install", "1.5.2", "00".repeat(32)));
    expect(stale).toMatchObject({
      result: { agent: { state: "missing", reason: expect.stringContaining("changed") } },
    });
    expect(downloads).toEqual([]);
  });

  it("answers a sign-in without the agent with the install offer in words, and starts nothing", async () => {
    const { call, downloads } = setup();
    const reply = await call({
      action: "begin",
      account: { provider: "antigravity", accountId: "me", model: "default", optionsJson: "" },
    });
    expect(reply).toMatchObject({
      error: { message: expect.stringMatching(/not installed.*Approve its install/u) },
    });
    expect(downloads).toEqual([]);
  });

  it("lists Antigravity as a sign-in that runs the provider's own agent", async () => {
    const { call } = setup();
    const reply = await call({ action: "list" });
    if (reply.kind !== "response" || "error" in reply) throw new Error("list failed");
    const listed = parseProviderAuthResult(reply.result);
    expect(listed.catalogue?.find((entry) => entry.id === "antigravity")).toMatchObject({
      auth: "login",
      login: "agent",
      routable: true,
    });
  });
});

describe("the agent request format", () => {
  it("accepts the five operations and refuses any other", () => {
    for (const operation of ["status", "disclose", "install", "update", "remove"])
      expect(parseProviderAuthRequest(agent(operation)).action).toBe("agent");
    expect(() => parseProviderAuthRequest(agent("run"))).toThrow("Invalid login field");
    expect(() => parseProviderAuthRequest({ action: "agent", provider: "antigravity" })).toThrow(
      "Invalid login request",
    );
  });
});
