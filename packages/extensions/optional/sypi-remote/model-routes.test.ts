import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { RemoteRouteService } from "./src/server-routes.ts";
import type { RemoteRouteHost } from "./src/server-types.ts";

class JsonResponse {
  status = 0;
  body = "";

  writeHead(status: number): void {
    this.status = status;
  }

  end(body?: string): void {
    this.body = body ?? "";
  }
}

const openRouterModel = {
  provider: "openrouter",
  id: "deepseek/deepseek-chat-v3-0324",
  name: "DeepSeek V3",
  input: ["text", "image"],
};

const deepSeekModel = {
  provider: "deepseek",
  id: "deepseek-chat",
  name: "DeepSeek Chat",
  input: ["text"],
};

function modelRoute(options: {
  readonly configured: readonly string[];
  readonly available?: readonly (typeof openRouterModel)[];
  readonly active?: typeof openRouterModel;
  readonly sessionId?: string;
  readonly setModel?: (model: unknown) => Promise<boolean>;
}): { route: RemoteRouteService; setModel: ReturnType<typeof vi.fn> } {
  const setModel = vi.fn<(model: unknown) => Promise<boolean>>(
    options.setModel ?? (async () => true),
  );
  const models = [openRouterModel, deepSeekModel];
  const configured = new Set(options.configured);
  const sessionId = options.sessionId ?? "session-current";
  const host = {
    api: { setModel },
    context: () => ({
      model: options.active,
      sessionManager: { getSessionId: () => sessionId },
      modelRegistry: {
        getAll: () => models,
        getAvailable: () =>
          options.available ?? models.filter((model) => configured.has(model.provider)),
        getProviderAuthStatus: (provider: string) => ({ configured: configured.has(provider) }),
        getProviderDisplayName: (provider: string) =>
          provider === "openrouter" ? "OpenRouter" : "DeepSeek",
      },
    }),
  } as unknown as RemoteRouteHost;
  return { route: new RemoteRouteService(host, "0.2"), setModel };
}

async function request(
  route: RemoteRouteService,
  method: "GET" | "POST",
  path: string,
  body: unknown = {},
): Promise<JsonResponse> {
  const response = new JsonResponse();
  await route.handle(
    { method } as IncomingMessage,
    response as unknown as ServerResponse,
    new URL(`http://127.0.0.1${path}`),
    { deviceId: "paired-device", body: Buffer.from(JSON.stringify(body)) },
  );
  return response;
}

describe("remote model routes", () => {
  it("returns the host catalog with safe configured guidance and no credentials", async () => {
    const { route } = modelRoute({ configured: ["openrouter"], active: openRouterModel });

    const response = await request(route, "GET", "/api/models");

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      sessionId: "session-current",
      active: { provider: "openrouter", id: "deepseek/deepseek-chat-v3-0324" },
      providers: [
        {
          id: "deepseek",
          name: "DeepSeek",
          configured: false,
          available: false,
          reason: "configure on host",
          models: [
            { id: "deepseek-chat", name: "DeepSeek Chat", input: ["text"], available: false },
          ],
        },
        {
          id: "openrouter",
          name: "OpenRouter",
          configured: true,
          available: true,
          reason: "available",
          models: [
            {
              id: "deepseek/deepseek-chat-v3-0324",
              name: "DeepSeek V3",
              input: ["text", "image"],
              available: true,
            },
          ],
        },
      ],
    });
    expect(response.body).not.toMatch(/api.?key|token|oauth|secret|sk-/iu);
  });

  it("selects only a configured available model for the bound session", async () => {
    const { route, setModel } = modelRoute({ configured: ["openrouter"] });

    const response = await request(route, "POST", "/api/models/select", {
      sessionId: "session-current",
      provider: "openrouter",
      id: "deepseek/deepseek-chat-v3-0324",
    });

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      sessionId: "session-current",
      active: { provider: "openrouter", id: "deepseek/deepseek-chat-v3-0324" },
    });
    expect(setModel).toHaveBeenCalledWith(openRouterModel);
  });

  it("keeps a configured provider visible when its models are unavailable", async () => {
    const { route } = modelRoute({ configured: ["openrouter"], available: [] });

    const response = await request(route, "GET", "/api/models");
    const payload = JSON.parse(response.body) as {
      providers: readonly { id: string; configured: boolean; available: boolean; reason: string }[];
    };

    expect(payload.providers.find((provider) => provider.id === "openrouter")).toEqual({
      id: "openrouter",
      name: "OpenRouter",
      configured: true,
      available: false,
      reason: "unavailable on host",
      models: [
        {
          id: "deepseek/deepseek-chat-v3-0324",
          name: "DeepSeek V3",
          input: ["text", "image"],
          available: false,
        },
      ],
    });
  });

  it("rejects malformed, stale, unconfigured, unavailable, and failed selection safely", async () => {
    const { route, setModel } = modelRoute({ configured: ["openrouter"], available: [] });
    const malformed = await request(route, "POST", "/api/models/select", {
      provider: "openrouter",
    });
    const stale = await request(route, "POST", "/api/models/select", {
      sessionId: "session-old",
      provider: "openrouter",
      id: openRouterModel.id,
    });
    const unconfigured = await request(route, "POST", "/api/models/select", {
      sessionId: "session-current",
      provider: "deepseek",
      id: deepSeekModel.id,
    });
    const unavailable = await request(route, "POST", "/api/models/select", {
      sessionId: "session-current",
      provider: "openrouter",
      id: openRouterModel.id,
    });

    expect(malformed.status).toBe(400);
    expect(stale.status).toBe(409);
    expect(JSON.parse(stale.body)).toEqual({ error: "session changed; refresh models and retry" });
    expect(unconfigured.status).toBe(409);
    expect(JSON.parse(unconfigured.body)).toEqual({ error: "model is not configured on host" });
    expect(unavailable.status).toBe(409);
    expect(JSON.parse(unavailable.body)).toEqual({ error: "model is not configured on host" });
    expect(setModel).not.toHaveBeenCalled();
  });

  it("never returns a host provider failure", async () => {
    const { route } = modelRoute({
      configured: ["openrouter"],
      setModel: async () => {
        throw new Error("provider rejected host-token-secret");
      },
    });

    const response = await request(route, "POST", "/api/models/select", {
      sessionId: "session-current",
      provider: "openrouter",
      id: openRouterModel.id,
    });

    expect(response.status).toBe(409);
    expect(response.body).toBe('{"error":"model is not available on host"}');
  });
});
