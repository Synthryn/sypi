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

function agentRoute(
  command: () => Promise<{ readonly ok: boolean; readonly reason: string }>,
): RemoteRouteService {
  const host = {
    api: {},
    context: () => ({ sessionManager: { getSessionId: () => "session" } }),
    multiAgent: {
      provider: () => ({ command }),
      snapshots: () => [],
      subscribe: () => () => {},
      registerResponder: () => () => {},
    },
  } as unknown as RemoteRouteHost;
  return new RemoteRouteService(host, "0.2");
}

function pushRoute(unsubscribe: (endpoint: string, deviceId: string) => void): RemoteRouteService {
  const host = {
    context: () => ({ sessionManager: { getSessionId: () => "session" } }),
    push: { unsubscribe },
  } as unknown as RemoteRouteHost;
  return new RemoteRouteService(host, "0.2");
}

interface SessionRouteContext {
  readonly sessionManager: { getSessionId(): string };
  readonly switchSession: (
    path: string,
    options: { withSession: (next: SessionRouteContext) => Promise<void> },
  ) => Promise<{ cancelled: boolean }>;
}

function sessionRoute(): RemoteRouteService {
  let current: SessionRouteContext = {
    sessionManager: { getSessionId: () => "session-old" },
    switchSession: async (
      _path: string,
      options: { withSession: (next: SessionRouteContext) => Promise<void> },
    ) => {
      await options.withSession({
        sessionManager: { getSessionId: () => "session-target" },
        switchSession: current.switchSession,
      });
      return { cancelled: false };
    },
  };
  const host = {
    context: () => current,
    bind: (next: SessionRouteContext) => {
      current = next;
    },
    listManagedSessions: async () => [{ path: "/tmp/target.jsonl", id: "session-target" }],
  } as unknown as RemoteRouteHost;
  return new RemoteRouteService(host, "0.2");
}

function messageSessionRoute(sessionId = "session-current"): {
  readonly route: RemoteRouteService;
  readonly sendUserMessage: ReturnType<typeof vi.fn>;
} {
  const sendUserMessage = vi.fn<() => undefined>(() => undefined);
  const host = {
    api: { sendUserMessage },
    context: () => ({ sessionManager: { getSessionId: () => sessionId } }),
    hasIdempotency: () => false,
    rememberIdempotency: () => undefined,
  } as unknown as RemoteRouteHost;
  return { route: new RemoteRouteService(host, "0.2"), sendUserMessage };
}

function deviceRoute(calls: string[]): RemoteRouteService {
  const host = {
    context: () => ({}),
    push: { revokeDevice: (id: string) => calls.push(`push:${id}`) },
    verifier: { dropDevice: (id: string) => calls.push(`verifier:${id}`) },
    events: { closeDevice: (id: string) => calls.push(`events:${id}`) },
  } as unknown as RemoteRouteHost;
  return new RemoteRouteService(host, "0.2");
}

async function postAgent(
  route: RemoteRouteService,
  command: Record<string, unknown>,
): Promise<JsonResponse> {
  const response = new JsonResponse();
  await route.handle(
    { method: "POST" } as unknown as IncomingMessage,
    response as unknown as ServerResponse,
    new URL("http://127.0.0.1/api/agents"),
    { deviceId: "device", body: Buffer.from(JSON.stringify(command)) },
  );
  return response;
}

async function deletePush(
  route: RemoteRouteService,
  body: Record<string, unknown>,
): Promise<JsonResponse> {
  const response = new JsonResponse();
  await route.handle(
    { method: "DELETE" } as unknown as IncomingMessage,
    response as unknown as ServerResponse,
    new URL("http://127.0.0.1/api/push"),
    { deviceId: "device", body: Buffer.from(JSON.stringify(body)) },
  );
  return response;
}

async function switchSession(route: RemoteRouteService, path: string): Promise<JsonResponse> {
  const response = new JsonResponse();
  await route.handle(
    { method: "POST" } as unknown as IncomingMessage,
    response as unknown as ServerResponse,
    new URL("http://127.0.0.1/api/sessions/switch"),
    { deviceId: "device", body: Buffer.from(JSON.stringify({ path })) },
  );
  return response;
}

async function switchSessionWithId(
  route: RemoteRouteService,
  path: string,
  sessionId: string,
): Promise<JsonResponse> {
  const response = new JsonResponse();
  await route.handle(
    { method: "POST" } as unknown as IncomingMessage,
    response as unknown as ServerResponse,
    new URL("http://127.0.0.1/api/sessions/switch"),
    { deviceId: "device", body: Buffer.from(JSON.stringify({ path, sessionId })) },
  );
  return response;
}

async function postMessageWithSession(
  route: RemoteRouteService,
  sessionId: string,
): Promise<JsonResponse> {
  const response = new JsonResponse();
  await route.handle(
    { method: "POST" } as unknown as IncomingMessage,
    response as unknown as ServerResponse,
    new URL("http://127.0.0.1/api/messages"),
    {
      deviceId: "device",
      body: Buffer.from(
        JSON.stringify({ content: "hii", sessionId, idempotencyKey: "message-test-key" }),
      ),
    },
  );
  return response;
}

async function deleteDevice(route: RemoteRouteService, id: string): Promise<JsonResponse> {
  const response = new JsonResponse();
  await route.handle(
    { method: "DELETE" } as unknown as IncomingMessage,
    response as unknown as ServerResponse,
    new URL(`http://127.0.0.1/api/devices/${encodeURIComponent(id)}`),
    { deviceId: "admin-device", body: Buffer.alloc(0) },
  );
  return response;
}

describe("remote routes", () => {
  it("returns the provider reason as a safe agent error", async () => {
    const route = agentRoute(async () => ({ ok: false, reason: "agent capacity is full" }));
    const response = await postAgent(route, {
      op: "spawn",
      name: "coder",
      task: "Review the pending changes",
      worktree: true,
    });

    expect(response.status).toBe(409);
    expect(JSON.parse(response.body)).toEqual({
      ok: false,
      reason: "agent capacity is full",
      error: "agent capacity is full",
    });
  });

  it("revokes one authenticated push endpoint without exposing subscription data", async () => {
    const unsubscribe = vi.fn<(endpoint: string) => void>();
    const response = await deletePush(pushRoute(unsubscribe), {
      endpoint: "https://push.example.test/subscription",
    });

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ revoked: true });
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledWith("https://push.example.test/subscription", "device");
    expect(response.body).not.toContain("auth");
  });

  it("rejects malformed push revocation bodies", async () => {
    const unsubscribe = vi.fn<(endpoint: string) => void>();
    const response = await deletePush(pushRoute(unsubscribe), { endpoint: "http://example.test" });

    expect(response.status).toBe(400);
    expect(JSON.parse(response.body)).toEqual({ error: "invalid push endpoint" });
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it("passes the authenticated device scope without revealing endpoint ownership", async () => {
    const unsubscribe = vi.fn<(endpoint: string, deviceId: string) => void>();
    const response = await deletePush(pushRoute(unsubscribe), {
      endpoint: "https://push.example.test/another-device",
    });

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ revoked: true });
    expect(unsubscribe).toHaveBeenCalledWith("https://push.example.test/another-device", "device");
  });

  it("returns the switched session id for client-side state handoff", async () => {
    const response = await switchSession(sessionRoute(), "/tmp/target.jsonl");

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ cancelled: false, sessionId: "session-target" });
  });

  it("rejects a stale session switch before changing the host binding", async () => {
    const response = await switchSessionWithId(
      sessionRoute(),
      "/tmp/target.jsonl",
      "session-stale",
    );

    expect(response.status).toBe(409);
    expect(JSON.parse(response.body)).toEqual({ error: "session changed; refresh and retry" });
  });

  it("rejects a send that belongs to a session already left by the client", async () => {
    const { route, sendUserMessage } = messageSessionRoute();
    const response = await postMessageWithSession(route, "session-stale");

    expect(response.status).toBe(409);
    expect(JSON.parse(response.body)).toEqual({ error: "session changed; refresh and retry" });
    expect(sendUserMessage).not.toHaveBeenCalled();
  });

  it("accepts a send guarded by the currently bound session", async () => {
    const { route, sendUserMessage } = messageSessionRoute();
    const response = await postMessageWithSession(route, "session-current");

    expect(response.status).toBe(202);
    expect(JSON.parse(response.body)).toMatchObject({ accepted: true });
    expect(sendUserMessage).toHaveBeenCalledOnce();
  });

  it("revokes a device, its verifier state, and its event stream", async () => {
    const calls: string[] = [];
    const response = await deleteDevice(deviceRoute(calls), "device/target");

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ revoked: "device/target" });
    expect(calls).toEqual(["push:device/target", "verifier:device/target", "events:device/target"]);
  });
});
