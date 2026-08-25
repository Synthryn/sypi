import { once } from "node:events";
import { createServer, type RequestListener, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { AuthContext, AuthPrompt, ModelsStoreEntry } from "@synthryn/sypi-ai";
import {
  type Component,
  type PointerPolicy,
  type RenderContext,
  type RenderedRegion,
  type TUI,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it } from "vitest";
import { createEventBus } from "../src/core/event-bus.ts";
import { createExtensionRuntime, loadExtensionFromFactory } from "../src/core/extensions/loader.ts";
import {
  LlamaClient,
  type LlamaProgress,
  normalizeLlamaServerUrl,
} from "../src/extensions/llama/client.ts";
import { findHuggingFaceToken, HuggingFaceClient } from "../src/extensions/llama/huggingface.ts";
import llamaExtension, { formatLlamaActionError } from "../src/extensions/llama/index.ts";
import { createLlamaProvider, LLAMA_PROVIDER_ID } from "../src/extensions/llama/provider.ts";
import { HuggingFaceSearch } from "../src/extensions/llama/search-ui.ts";
import { type LlamaManagerAction, type LlamaUi, showLlamaUi } from "../src/extensions/llama/ui.ts";
import type { KeybindingsManager } from "../src/core/keybindings.ts";
import type { Theme } from "../src/modes/interactive/theme/theme.ts";

const servers: Server[] = [];

interface TestLlamaView extends Component {
  readonly pointerPolicy?: PointerPolicy;
  handleInput(data: string): void;
}

function regionsInto(regions: RenderedRegion[], rows = 0, columns = 0): RenderContext {
  return {
    publish(region): void {
      regions.push({ ...region, row: region.row + rows, column: region.column + columns });
    },
    offset(moreRows, moreColumns = 0): RenderContext {
      return regionsInto(regions, rows + moreRows, columns + moreColumns);
    },
  };
}

async function captureLlamaView(run: (ui: LlamaUi) => Promise<void>): Promise<TestLlamaView> {
  let component: TestLlamaView | undefined;
  const ctx = {
    ui: {
      custom: async (factory: unknown): Promise<void> => {
        component = (
          factory as (
            tui: { requestRender(): void },
            theme: unknown,
            keybindings: unknown,
            done: () => void,
          ) => TestLlamaView
        )(
          { requestRender: () => {} },
          {
            fg: (_role: string, text: string) => text,
            bg: (_role: string, text: string) => text,
            bold: (text: string) => text,
          },
          {
            matches: (data: string, action: string) => {
              if (action === "tui.select.up") return data === "\x1b[A";
              if (action === "tui.select.down") return data === "\x1b[B";
              if (action === "tui.select.confirm") return data === "\r" || data === "\n";
              if (action === "tui.select.cancel") return data === "\x1b" || data === "q";
              return false;
            },
          },
          () => {},
        );
      },
      notify: () => {},
    },
  } as unknown as Parameters<typeof showLlamaUi>[0];

  await showLlamaUi(ctx, run);
  if (component === undefined) throw new Error("expected llama view");
  return component;
}

async function listen(handler: RequestListener): Promise<{ server: Server; url: string }> {
  const server = createServer(handler);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${address.port}` };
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

describe("llama.cpp extension", () => {
  it("registers a native provider and /llama command", async () => {
    const runtime = createExtensionRuntime();
    const extension = await loadExtensionFromFactory(
      llamaExtension,
      process.cwd(),
      createEventBus(),
      runtime,
      "<inline:llama.cpp>",
    );

    expect(extension.commands.get("llama")?.description).toBe("Manage llama.cpp router models");
    expect(runtime.pendingNativeProviderRegistrations.map((entry) => entry.provider.id)).toEqual([
      LLAMA_PROVIDER_ID,
    ]);
  });

  it("opens the model manager in a centered modal", async () => {
    let component: { readonly pointerPolicy?: string } | undefined;
    let options:
      | {
          readonly overlay?: boolean;
          readonly overlayOptions?: unknown;
        }
      | undefined;
    const ctx = {
      ui: {
        custom: async (factory: unknown, received: typeof options): Promise<void> => {
          options = received;
          component = (
            factory as (
              tui: { requestRender(): void },
              theme: unknown,
              keybindings: unknown,
              done: () => void,
            ) => { readonly pointerPolicy?: string }
          )(
            { requestRender: () => {} },
            {
              fg: (_role: string, text: string) => text,
              bold: (text: string) => text,
            },
            {},
            () => {},
          );
        },
      },
    } as unknown as Parameters<typeof showLlamaUi>[0];

    await showLlamaUi(ctx, async () => {});

    expect(options?.overlay).toBe(true);
    const overlayOptions = options?.overlayOptions;
    const resolved = typeof overlayOptions === "function" ? overlayOptions() : overlayOptions;
    expect(resolved).toMatchObject({ anchor: "center", dimBackground: true });
    expect(component?.pointerPolicy).toBe("full");
  });

  it("filters shared model rows without changing pointer ids or narrow-width safety", async () => {
    let actionPromise: Promise<LlamaManagerAction> | undefined;
    const view = await captureLlamaView(async (ui) => {
      actionPromise = ui.showModels("http://127.0.0.1:8080", [
        { id: "alpha-model", status: { value: "unloaded" } },
        { id: "beta-model", status: { value: "loaded" }, meta: { n_ctx: 32_000 } },
      ]);
      await actionPromise;
    });

    view.handleInput("a");
    view.handleInput("l");
    view.handleInput("p");
    const regions: RenderedRegion[] = [];
    const rendered = view.render(20, regionsInto(regions));

    expect(rendered.every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(rendered.join("\n")).toContain("alpha-mod");
    expect(rendered.join("\n")).not.toContain("beta-mod");
    expect(regions.map((region) => region.id)).toContain("select-item-0");

    view.handleInput("\r");
    if (actionPromise === undefined) throw new Error("expected model action promise");
    await expect(actionPromise).resolves.toMatchObject({
      type: "model",
      model: { id: "alpha-model" },
    });
  });

  it("uses the shared text prompt for Hugging Face query submission", async () => {
    let searchPromise: Promise<string | undefined> | undefined;
    const view = await captureLlamaView(async (ui) => {
      searchPromise = ui.searchModels(async () => []);
      await searchPromise;
    });

    for (const character of "owner/model") view.handleInput(character);
    const regions: RenderedRegion[] = [];
    view.render(40, regionsInto(regions));

    expect(regions.map((region) => region.id)).toContain("llama-search-input");
    view.handleInput("\r");
    if (searchPromise === undefined) throw new Error("expected search promise");
    await expect(searchPromise).resolves.toBe("owner/model");
  });

  it("does not activate a stale Hugging Face row after results change", async () => {
    let selected: string | undefined;
    const keybindings = {
      matches: (data: string, action: string): boolean => {
        if (action === "tui.select.up") return data === "\x1b[A";
        if (action === "tui.select.down") return data === "\x1b[B";
        if (action === "tui.select.confirm") return data === "\r" || data === "\n";
        if (action === "tui.select.cancel") return data === "\x1b" || data === "q";
        return false;
      },
    } as unknown as KeybindingsManager;
    const cache = new Map<string, Array<{ id: string; downloads: number }>>([
      ["ab", [{ id: "ab/model", downloads: 10 }]],
      ["abc", [{ id: "abc/model", downloads: 20 }]],
    ]);
    const component = new HuggingFaceSearch(
      { requestRender: () => {} } as unknown as TUI,
      {
        fg: (_role: string, text: string) => text,
        bg: (_role: string, text: string) => text,
        bold: (text: string) => text,
      } as unknown as Theme,
      keybindings,
      async () => [],
      cache,
      (model) => {
        selected = model;
      },
    );

    component.handleInput("a");
    component.handleInput("b");
    const regions: RenderedRegion[] = [];
    component.render(80, regionsInto(regions));
    expect(regions.map((region) => region.id)).toContain("llama-search:ab/model");
    const stale = regions.find((region) => region.id === "llama-search:ab/model");

    component.handleInput("c");
    stale?.handlePointer({ kind: "activate", column: 0, row: 0 });

    expect(selected).toBeUndefined();
    component.handleInput("\x1b");
  });

  it("uses the shared confirmation while preserving yes/no pointer ids and default", async () => {
    let confirmation: Promise<boolean> | undefined;
    const view = await captureLlamaView(async (ui) => {
      confirmation = ui.confirm("Unload model?", "alpha-model");
      await confirmation;
    });
    const regions: RenderedRegion[] = [];
    const rendered = view.render(20, regionsInto(regions));

    expect(rendered.every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(regions.map((region) => region.id)).toEqual(
      expect.arrayContaining(["select-item-0", "select-item-1"]),
    );
    expect(regions.map((region) => region.id)).not.toContain("confirm-dialog-action-confirm");

    view.handleInput("\r");
    if (confirmation === undefined) throw new Error("expected confirmation promise");
    await expect(confirmation).resolves.toBe(true);
  });

  it("normalizes management and inference URLs", () => {
    expect(normalizeLlamaServerUrl("http://127.0.0.1:8080/v1/")).toBe("http://127.0.0.1:8080");
    expect(normalizeLlamaServerUrl("https://example.com/prefix/v1")).toBe(
      "https://example.com/prefix",
    );
    expect(() => normalizeLlamaServerUrl("file:///tmp/llama")).toThrow("http or https");
  });

  it("renders non-Error action failures without unsafe JSON serialization", () => {
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;

    expect(formatLlamaActionError(circular)).toBe("[object Object]");
    expect(formatLlamaActionError(42n)).toBe("42");
    expect(formatLlamaActionError(undefined)).toBe("undefined");
  });

  it("exposes only loaded models with router metadata", () => {
    const controller = createLlamaProvider();
    controller.setCatalog(
      [
        {
          id: "loaded",
          status: { value: "loaded", args: ["llama-server", "--n-gpu-layers", "999"] },
          architecture: { input_modalities: ["text", "image"] },
          meta: { n_ctx: 65536, n_ctx_train: 131072 },
        },
        { id: "unloaded", status: { value: "unloaded" } },
        { id: "loading", status: { value: "loading" } },
      ],
      "http://localhost:8080",
    );

    expect(controller.provider.getModels()).toEqual([
      expect.objectContaining({
        id: "loaded",
        baseUrl: "http://localhost:8080/v1",
        contextWindow: 65536,
        maxTokens: 65536,
        input: ["text", "image"],
      }),
    ]);
  });

  it("persists and restores loaded models for cache-only startup refreshes", async () => {
    let cachedEntry: ModelsStoreEntry | undefined;
    const store = {
      read: async () => cachedEntry,
      write: async (entry: ModelsStoreEntry) => {
        cachedEntry = structuredClone(entry);
      },
      delete: async () => {
        cachedEntry = undefined;
      },
    };
    const { url } = await listen((request, response) => {
      if (request.url === "/models") {
        json(response, {
          data: [
            { id: "loaded", status: { value: "loaded" }, meta: { n_ctx: 32768 } },
            { id: "unloaded", status: { value: "unloaded" } },
          ],
        });
        return;
      }
      response.writeHead(404).end();
    });

    const first = createLlamaProvider();
    await first.provider.refreshModels?.({
      credential: { type: "api_key", key: "local", env: { LLAMA_BASE_URL: url } },
      store,
      allowNetwork: true,
    });
    expect(first.provider.getModels().map((model) => model.id)).toEqual(["loaded"]);
    expect(cachedEntry?.models.map((model) => model.id)).toEqual(["loaded"]);

    const second = createLlamaProvider();
    await second.provider.refreshModels?.({
      credential: { type: "api_key", key: "local", env: { LLAMA_BASE_URL: url } },
      store,
      allowNetwork: false,
    });
    expect(second.provider.getModels()).toEqual([
      expect.objectContaining({ id: "loaded", baseUrl: `${url}/v1`, contextWindow: 32768 }),
    ]);
  });

  it("stays dormant until configured and stores URL plus optional key", async () => {
    const { provider } = createLlamaProvider();
    if (!provider.auth.apiKey) {
      throw new Error("expected an apiKey auth provider");
    }
    const auth = provider.auth.apiKey;
    const emptyContext: AuthContext = {
      env: async () => undefined,
      fileExists: async () => false,
    };
    expect(await auth.check?.({ ctx: emptyContext })).toBeUndefined();
    expect(await auth.resolve({ ctx: emptyContext })).toBeUndefined();

    const { url } = await listen((request, response) => {
      expect(request.headers.authorization).toBe("Bearer secret");
      json(response, { data: [] });
    });
    const answers = [url, "secret"];
    if (!auth.login) {
      throw new Error("expected a login method");
    }
    const credential = await auth.login({
      prompt: async (_prompt: AuthPrompt) => {
        const answer = answers.shift();
        if (answer === undefined) {
          throw new Error("no answer available");
        }
        return answer;
      },
      notify: () => {},
    });
    expect(credential).toEqual({
      type: "api_key",
      key: "secret",
      env: { LLAMA_BASE_URL: url },
    });
    expect(await auth.resolve({ ctx: emptyContext, credential })).toEqual({
      auth: { apiKey: "secret", baseUrl: `${url}/v1` },
      env: { LLAMA_BASE_URL: url },
      source: "stored credential",
    });
  });

  it("searches Hugging Face and reads quantizations plus access requirements", async () => {
    const searchParams: string[] = [];
    const { url } = await listen((request, response) => {
      expect(request.headers.authorization).toBe("Bearer hf-secret");
      const requestUrl = request.url ? new URL(request.url, "http://localhost") : undefined;
      if (!requestUrl) {
        throw new Error("expected a request url");
      }
      if (requestUrl.pathname === "/api/models") {
        searchParams.push(
          `search=${requestUrl.searchParams.get("search")}`,
          `filter=${requestUrl.searchParams.get("filter")}`,
          `sort=${requestUrl.searchParams.get("sort")}`,
        );
        json(response, [{ id: "owner/model-GGUF", downloads: 1200 }]);
        return;
      }
      if (requestUrl.pathname === "/api/models/owner/model-GGUF") {
        json(response, {
          id: "owner/model-GGUF",
          gated: "manual",
          siblings: [
            { rfilename: "model-Q5_K_M.gguf", size: 6000 },
            { rfilename: "model-Q4_K_M-00001-of-00002.gguf", size: 2000 },
            { rfilename: "model-Q4_K_M-00002-of-00002.gguf", size: 3000 },
            { rfilename: "mmproj-F16.gguf", size: 1000 },
          ],
        });
        return;
      }
      response.writeHead(404).end();
    });
    const client = new HuggingFaceClient("hf-secret", url);

    expect(await client.search("qwen coder")).toEqual([
      { id: "owner/model-GGUF", downloads: 1200 },
    ]);
    expect(searchParams).toEqual(["search=qwen coder", "filter=gguf", "sort=downloads"]);
    expect(await client.details("owner/model-GGUF")).toEqual({
      id: "owner/model-GGUF",
      gated: "manual",
      quantizations: [
        { name: "Q4_K_M", size: 5000 },
        { name: "Q5_K_M", size: 6000 },
      ],
    });
    expect(await findHuggingFaceToken({ HF_TOKEN: " hf-secret " })).toBe("hf-secret");
  });

  it("loads with SSE progress and waits for the loaded catalog state", async () => {
    let status: "unloaded" | "loading" | "loaded" = "unloaded";
    const streams = new Set<ServerResponse>();
    const send = (event: unknown) => {
      for (const response of streams) response.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    const { url } = await listen((request, response) => {
      if (request.url === "/models/sse") {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        streams.add(response);
        request.on("close", () => streams.delete(response));
        return;
      }
      if (request.url === "/models/load" && request.method === "POST") {
        status = "loading";
        json(response, { success: true });
        setTimeout(() => {
          send({
            model: "test-model",
            event: "status_change",
            data: {
              status: "loading",
              progress: {
                stages: ["text_model", "mmproj_model"],
                current: "text_model",
                value: 0.5,
              },
            },
          });
          status = "loaded";
          send({ model: "test-model", event: "status_change", data: { status: "loaded" } });
        }, 20);
        return;
      }
      if (request.url === "/models") {
        json(response, { data: [{ id: "test-model", status: { value: status } }] });
        return;
      }
      response.writeHead(404).end();
    });

    const progress: string[] = [];
    const model = await new LlamaClient(url).loadAndWait("test-model", (entry) =>
      progress.push(entry.message),
    );
    expect(model.status.value).toBe("loaded");
    expect(progress).toContain("Loading text model");
  });

  it("downloads with byte progress and returns the refreshed catalog", async () => {
    let status: "missing" | "downloading" | "unloaded" = "missing";
    const streams = new Set<ServerResponse>();
    const send = (event: unknown) => {
      for (const response of streams) response.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    const { url } = await listen((request, response) => {
      if (request.url === "/models/sse") {
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        streams.add(response);
        request.on("close", () => streams.delete(response));
        return;
      }
      if (request.url === "/models" && request.method === "POST") {
        status = "downloading";
        json(response, { success: true });
        setTimeout(() => {
          send({
            model: "owner/repo:Q4_K_M",
            event: "download_progress",
            data: { progress: { "https://example/model.gguf": { done: 512, total: 1024 } } },
          });
          status = "unloaded";
          send({ model: "owner/repo:Q4_K_M", event: "download_finished", data: {} });
        }, 20);
        return;
      }
      if (request.url?.startsWith("/models")) {
        json(response, {
          data:
            status === "missing" ? [] : [{ id: "owner/repo:Q4_K_M", status: { value: status } }],
        });
        return;
      }
      response.writeHead(404).end();
    });

    const progress: LlamaProgress[] = [];
    const models = await new LlamaClient(url).downloadAndWait("owner/repo:Q4_K_M", (entry) =>
      progress.push(entry),
    );
    expect(models).toEqual([{ id: "owner/repo:Q4_K_M", status: { value: "unloaded" } }]);
    expect(progress).toContainEqual({
      message: "Downloading model",
      ratio: 0.5,
      detail: "512 B / 1.00 KiB",
    });
  });
});
