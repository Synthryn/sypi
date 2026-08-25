import { once } from "node:events";
import { createServer, type RequestListener, type Server, type ServerResponse } from "node:http";
import type { AuthContext, AuthPrompt, ModelsStoreEntry } from "@synthryn/sypi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { builtInExtensions } from "../src/extensions/index.ts";
import {
  createLocalRuntimeProvider,
  LOCAL_RUNTIME_PROVIDERS,
} from "../src/extensions/local-runtime/provider.ts";

const servers: Server[] = [];

async function listen(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (typeof address !== "object" || address === null)
    throw new Error("Server did not bind to TCP");
  return `http://127.0.0.1:${address.port}`;
}

function json(response: ServerResponse, value: unknown): void {
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    ),
  );
});

describe("local runtime providers", () => {
  it("registers Ollama, LM Studio, and vLLM without catalog declarations", () => {
    expect(builtInExtensions.map((extension) => extension.name)).toEqual(
      expect.arrayContaining(["ollama", "lm-studio", "vllm"]),
    );
  });

  it.each(LOCAL_RUNTIME_PROVIDERS)(
    "uses $name default endpoint only after explicit login",
    async (descriptor) => {
      // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
      const { auth, baseUrl, getModels } = createLocalRuntimeProvider(descriptor);
      expect(baseUrl).toBe(`${descriptor.defaultServerUrl}/v1`);
      expect(descriptor.compat).toMatchObject({
        supportsStore: false,
        supportsDeveloperRole: false,
        maxTokensField: "max_tokens",
      });
      expect(getModels()).toEqual([]);
      const context: AuthContext = { env: async () => undefined, fileExists: async () => false };
      expect(await auth.apiKey?.check?.({ ctx: context })).toBeUndefined();
      expect(await auth.apiKey?.resolve({ ctx: context })).toBeUndefined();
    },
  );

  it.each(LOCAL_RUNTIME_PROVIDERS)("discovers $name models with no API key", async (descriptor) => {
    let cached: ModelsStoreEntry | undefined;
    const url = await listen((request, response) => {
      expect(request.url).toBe("/v1/models");
      expect(request.headers.authorization).toBeUndefined();
      json(response, { data: [{ id: "local-model" }] });
    });
    const provider = createLocalRuntimeProvider(descriptor);
    const credential = { type: "api_key" as const, env: { [descriptor.envName]: url } };
    await provider.refreshModels?.({
      credential,
      allowNetwork: false,
      store: {
        read: async () => cached,
        write: async (entry) => {
          cached = structuredClone(entry);
        },
        delete: async () => {
          cached = undefined;
        },
      },
    });
    expect(provider.getModels()).toEqual([]);
    await provider.refreshModels?.({
      credential,
      allowNetwork: true,
      store: {
        read: async () => cached,
        write: async (entry) => {
          cached = structuredClone(entry);
        },
        delete: async () => {
          cached = undefined;
        },
      },
    });
    expect(provider.getModels()).toEqual([
      expect.objectContaining({
        id: "local-model",
        baseUrl: `${url}/v1`,
        compat: descriptor.compat,
      }),
    ]);
    expect(cached?.models).toHaveLength(1);
  });

  it("gives one-line local remedy when runtime is absent", async () => {
    const provider = createLocalRuntimeProvider(LOCAL_RUNTIME_PROVIDERS[0]);
    const auth = provider.auth.apiKey;
    if (!auth?.login) throw new Error("Local runtime login is unavailable");
    await expect(
      auth.login({
        prompt: async (prompt: AuthPrompt) => (prompt.type === "text" ? "http://127.0.0.1:1" : ""),
        notify: () => {},
      }),
    ).rejects.toThrow(
      "Ollama unavailable at http://127.0.0.1:1; start it, then retry /login ollama",
    );
  });
});
