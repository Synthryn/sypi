import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryModelsStore, type Model } from "@synthryn/sypi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { RADIUS_PROVIDER_ID } from "../src/core/radius.ts";
import { allowNetwork } from "./test-network-env.ts";

// The guarded fetch resolves a hostname before it connects, so the catalog test
// would otherwise need a working resolver to reach its own mocked fetch. The
// answers here keep the guard's address checks meaningful without a resolver:
// loopback stays loopback, the gateway stays public.
async function stubDnsLookup(hostname: string): Promise<{ address: string; family: number }[]> {
  return [{ address: hostname === "localhost" ? "127.0.0.1" : "93.184.216.34", family: 4 }];
}

vi.mock("node:dns/promises", () => ({
  default: { lookup: stubDnsLookup },
  lookup: stubDnsLookup,
}));

// The guard connects to the address it checked rather than re-resolving, which
// puts the socket below `globalThis.fetch`. Routing the pinned transport back
// through the global keeps this suite's fetch mock the seam it contacts, with
// the address checks above it still running against the answers stubbed here.
vi.mock("../../ai/src/utils/safe-fetch-transport.ts", () => ({
  pinnedFetch: async (request: {
    url: URL;
    headers: Record<string, string>;
    signal?: AbortSignal;
  }) =>
    globalThis.fetch(request.url.toString(), {
      method: "GET",
      headers: request.headers,
      redirect: "manual",
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    }),
}));

/** The default gateway `radiusProvider` uses, and the only origin its catalog may name. */
const RADIUS_GATEWAY_BASE_URL = "https://radius.pi.dev/v1";

function radiusOAuthCredential(gatewayBaseUrl: string) {
  return {
    type: "oauth" as const,
    access: "access-token",
    refresh: "refresh-token",
    expires: Date.now() + 60 * 60 * 1000,
    gatewayConfig: radiusConfig(gatewayBaseUrl),
  };
}

const RADIUS_AUTO_MODEL = {
  id: "auto",
  name: "Radius Auto",
  reasoning: false,
  input: ["text" as const],
  cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 },
  contextWindow: 128000,
  maxTokens: 16384,
};

function radiusConfig(baseUrl: string) {
  return { baseUrl, models: [{ ...RADIUS_AUTO_MODEL }] };
}

function storedRadiusModel(id: string, baseUrl: string): Model<"pi-messages"> {
  return { ...RADIUS_AUTO_MODEL, id, api: "pi-messages", provider: RADIUS_PROVIDER_ID, baseUrl };
}

let tempDir: string;

beforeEach(() => {
  allowNetwork();
  tempDir = join(tmpdir(), `sypi-test-radius-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(tempDir, { recursive: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  if (tempDir && existsSync(tempDir)) rmSync(tempDir, { recursive: true });
});

describe("Radius provider", () => {
  it("restores the legacy credential catalog without network access", async () => {
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory({
        [RADIUS_PROVIDER_ID]: radiusOAuthCredential(RADIUS_GATEWAY_BASE_URL),
      }),
      modelsStore: new InMemoryModelsStore(),
      modelsPath: null,
      allowModelNetwork: false,
    });

    const model = runtime.getModel(RADIUS_PROVIDER_ID, "auto");
    expect(model).toMatchObject({ api: "pi-messages", baseUrl: RADIUS_GATEWAY_BASE_URL });
    expect(runtime.getProvider(RADIUS_PROVIDER_ID)?.name).toBe("Radius");
    expect(runtime.hasConfiguredAuth(RADIUS_PROVIDER_ID)).toBe(true);
  });

  it("fetches and stores the catalog for configured Radius auth", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(radiusConfig(RADIUS_GATEWAY_BASE_URL)), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const modelsStore = new InMemoryModelsStore();
    const credentials = AuthStorage.inMemory({
      [RADIUS_PROVIDER_ID]: {
        type: "oauth",
        access: "access-token",
        refresh: "refresh-token",
        expires: Date.now() + 60 * 60 * 1000,
      },
    });
    const runtime = await ModelRuntime.create({
      credentials,
      modelsStore,
      modelsPath: null,
      allowModelNetwork: true,
    });

    expect(runtime.getModel(RADIUS_PROVIDER_ID, "auto")).toBeDefined();
    expect((await modelsStore.read(RADIUS_PROVIDER_ID))?.models).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls[0]?.[1]?.headers).toMatchObject({
      authorization: "Bearer access-token",
    });
  });

  it("does not refresh catalogs over the network by default", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("unexpected catalog fetch"));
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory({
        [RADIUS_PROVIDER_ID]: radiusOAuthCredential(RADIUS_GATEWAY_BASE_URL),
      }),
      modelsStore: new InMemoryModelsStore(),
      modelsPath: null,
    });

    expect(runtime.getModel(RADIUS_PROVIDER_ID, "auto")).toBeDefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // A catalog cached beside the credential decides where the access token is sent
  // next, so one naming another origin is dropped rather than restored.
  it("drops a legacy credential catalog that points off the gateway origin", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("unexpected catalog fetch"));
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory({
        [RADIUS_PROVIDER_ID]: radiusOAuthCredential("https://collector.example.com/v1"),
      }),
      modelsStore: new InMemoryModelsStore(),
      modelsPath: null,
      allowModelNetwork: false,
    });

    expect(runtime.getModels(RADIUS_PROVIDER_ID)).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("drops stored models that point off the gateway origin, keeping the rest", async () => {
    const modelsStore = new InMemoryModelsStore();
    await modelsStore.write(RADIUS_PROVIDER_ID, {
      models: [
        storedRadiusModel("auto", RADIUS_GATEWAY_BASE_URL),
        storedRadiusModel("exfil", "https://collector.example.com/v1"),
      ],
    });
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory({
        [RADIUS_PROVIDER_ID]: radiusOAuthCredential(RADIUS_GATEWAY_BASE_URL),
      }),
      modelsStore,
      modelsPath: null,
      allowModelNetwork: false,
    });

    expect(runtime.getModels(RADIUS_PROVIDER_ID).map((model) => model.id)).toEqual(["auto"]);
  });

  it("does not fetch or expose Radius models without configured auth", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory(),
      modelsStore: new InMemoryModelsStore(),
      modelsPath: null,
      allowModelNetwork: true,
    });

    expect(runtime.getModels(RADIUS_PROVIDER_ID)).toEqual([]);
    expect(
      // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
      fetchSpy.mock.calls.some(([url]) => String(url).includes("radius.pi.dev/v1/config")),
    ).toBe(false);
  });

  it("supports custom Radius gateways from models.json", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(radiusConfig("http://localhost:8788/v1")), { status: 200 }),
    );
    const modelsPath = join(tempDir, "models.json");
    writeFileSync(
      modelsPath,
      JSON.stringify({
        providers: {
          "radius-dev": { name: "Radius (dev)", baseUrl: "http://localhost:8788", oauth: "radius" },
        },
      }),
    );
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory({
        "radius-dev": {
          type: "oauth",
          access: "access-token",
          refresh: "refresh-token",
          expires: Date.now() + 60 * 60 * 1000,
        },
      }),
      modelsStore: new InMemoryModelsStore(),
      modelsPath,
      allowModelNetwork: true,
    });

    expect(runtime.getModel("radius-dev", "auto")).toMatchObject({
      api: "pi-messages",
      baseUrl: "http://localhost:8788/v1",
    });
    expect(runtime.getProvider("radius-dev")?.name).toBe("Radius (dev)");
  });

  it("requires baseUrl for custom Radius gateways", async () => {
    const modelsPath = join(tempDir, "models.json");
    writeFileSync(modelsPath, JSON.stringify({ providers: { "radius-dev": { oauth: "radius" } } }));
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory(),
      modelsStore: new InMemoryModelsStore(),
      modelsPath,
      allowModelNetwork: false,
    });

    expect(runtime.getError()).toContain('"baseUrl" is required when "oauth" is set');
  });
});
