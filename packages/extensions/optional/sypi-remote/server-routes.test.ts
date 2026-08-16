import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RemoteRouteService } from "./src/server-routes.ts";
import type { RemoteRouteHost } from "./src/server-types.ts";
import type { RemoteDevice, RemoteDeviceRole, RemoteSettings } from "./src/store.ts";

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function remoteDevice(id: string, role: RemoteDeviceRole): RemoteDevice {
  return {
    id,
    name: id,
    role,
    publicKey: {
      kty: "EC",
      crv: "P-256",
      x: "CcW8C-v_qVJY117z-H4VOOqj4afCwwlEeCVoMnpzjfg",
      y: "BljVzz6oNjbsup6S2Ct23tzPVXaxHWUkRdmlVBcz39s",
      ext: true,
      key_ops: ["verify"],
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
  };
}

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
  readonly prompt: ReturnType<typeof vi.fn>;
} {
  const sendUserMessage = vi.fn<() => undefined>(() => undefined);
  const prompt = vi.fn<() => Promise<void>>(async () => {});
  const host = {
    api: { sendUserMessage },
    context: () => ({ sessionManager: { getSessionId: () => sessionId }, prompt }),
    events: { publish: vi.fn<(type: string, payload: unknown) => void>() },
    hasIdempotency: () => false,
    rememberIdempotency: () => undefined,
  } as unknown as RemoteRouteHost;
  return { route: new RemoteRouteService(host, "0.2"), sendUserMessage, prompt };
}

function commandSessionRoute(): {
  readonly route: RemoteRouteService;
  readonly setThinkingLevel: ReturnType<typeof vi.fn>;
  readonly compact: ReturnType<typeof vi.fn>;
  readonly abort: ReturnType<typeof vi.fn>;
} {
  const setThinkingLevel = vi.fn<(level: string) => void>();
  const compact = vi.fn<
    (options?: { onComplete?: (result: unknown) => void; onError?: (error: Error) => void }) => void
  >((options) => options?.onComplete?.({ compacted: true }));
  const abort = vi.fn<() => void>();
  const host = {
    api: { setThinkingLevel },
    context: () => ({ sessionManager: { getSessionId: () => "session-current" }, abort, compact }),
  } as unknown as RemoteRouteHost;
  return { route: new RemoteRouteService(host, "0.2"), setThinkingLevel, compact, abort };
}

function decisionRoute(): {
  readonly route: RemoteRouteService;
  readonly pending: Map<string, unknown>;
} {
  const pending = new Map();
  pending.set("decision-1", {
    request: { kind: "permission" },
    resolve: vi.fn<(value: unknown) => void>(),
    timeout: setTimeout(() => undefined, 1000),
  });
  const host = {
    context: () => ({ sessionManager: { getSessionId: () => "session-current" } }),
    pending,
    events: { publish: vi.fn<(type: string, payload: unknown) => void>() },
  } as unknown as RemoteRouteHost;
  return { route: new RemoteRouteService(host, "0.2"), pending };
}

async function postSessionCommand(
  route: RemoteRouteService,
  command: Record<string, unknown>,
): Promise<JsonResponse> {
  const response = new JsonResponse();
  await route.handle(
    { method: "POST" } as unknown as IncomingMessage,
    response as unknown as ServerResponse,
    new URL("http://127.0.0.1/api/sessions/session-current/commands"),
    { deviceId: "device", body: Buffer.from(JSON.stringify(command)) },
  );
  return response;
}

function deviceRoute(calls: string[], actorRole: RemoteDeviceRole = "admin"): RemoteRouteService {
  const host = {
    context: () => ({}),
    store: { devices: () => [remoteDevice("admin-device", actorRole)] },
    push: { revokeDevice: (id: string) => calls.push(`push:${id}`) },
    verifier: { dropDevice: (id: string) => calls.push(`verifier:${id}`) },
    events: { closeDevice: (id: string) => calls.push(`events:${id}`) },
  } as unknown as RemoteRouteHost;
  return new RemoteRouteService(host, "0.2");
}

const DEFAULT_SETTINGS: RemoteSettings = {
  port: 7337,
  exposure: "tailnet",
  notifyCompletedTurns: true,
  approvalRules: [],
};

function settingsRoute(role: RemoteDeviceRole): {
  readonly route: RemoteRouteService;
  readonly saveSettings: ReturnType<typeof vi.fn<(settings: RemoteSettings) => void>>;
} {
  const saveSettings = vi.fn<(settings: RemoteSettings) => void>();
  const host = {
    context: () => ({}),
    store: {
      devices: () => [remoteDevice("settings-device", role)],
      settings: () => DEFAULT_SETTINGS,
      saveSettings,
    },
  } as unknown as RemoteRouteHost;
  return { route: new RemoteRouteService(host, "0.2"), saveSettings };
}

function fileRoute(root: string, role: RemoteDeviceRole): RemoteRouteService {
  const host = {
    context: () => ({ cwd: root }),
    store: { devices: () => [remoteDevice("file-device", role)] },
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

async function postRaw(
  route: RemoteRouteService,
  path: string,
  body: string,
): Promise<JsonResponse> {
  const response = new JsonResponse();
  await route.handle(
    { method: "POST" } as unknown as IncomingMessage,
    response as unknown as ServerResponse,
    new URL(`http://127.0.0.1${path}`),
    { deviceId: "device", body: Buffer.from(body) },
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

async function putSettings(
  route: RemoteRouteService,
  settings: RemoteSettings,
): Promise<JsonResponse> {
  const response = new JsonResponse();
  await route.handle(
    { method: "PUT" } as unknown as IncomingMessage,
    response as unknown as ServerResponse,
    new URL("http://127.0.0.1/api/settings"),
    { deviceId: "settings-device", body: Buffer.from(JSON.stringify(settings)) },
  );
  return response;
}

async function getFile(
  route: RemoteRouteService,
  acknowledgeSensitive: boolean,
): Promise<JsonResponse> {
  const response = new JsonResponse();
  const confirmation = acknowledgeSensitive ? "&acknowledgeSensitive=true" : "";
  await route.handle(
    { method: "GET" } as unknown as IncomingMessage,
    response as unknown as ServerResponse,
    new URL(`http://127.0.0.1/api/file?path=.env${confirmation}`),
    { deviceId: "file-device", body: Buffer.alloc(0) },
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

  it("rejects an agent command guarded by a stale session", async () => {
    const command = vi.fn<() => Promise<{ readonly ok: true; readonly reason: string }>>(
      async () => ({ ok: true, reason: "" }),
    );
    const response = await postAgent(agentRoute(command), {
      op: "use",
      name: "coder",
      sessionId: "session-stale",
    });

    expect(response.status).toBe(409);
    expect(JSON.parse(response.body)).toEqual({ error: "session changed; refresh and retry" });
    expect(command).not.toHaveBeenCalled();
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
    const { route, sendUserMessage, prompt } = messageSessionRoute();
    const response = await postMessageWithSession(route, "session-current");

    expect(response.status).toBe(202);
    expect(JSON.parse(response.body)).toMatchObject({ accepted: true });
    expect(prompt).toHaveBeenCalledOnce();
    expect(sendUserMessage).not.toHaveBeenCalled();
  });

  it("returns a client error for malformed message JSON", async () => {
    const response = await postRaw(messageSessionRoute().route, "/api/messages", "{");

    expect(response.status).toBe(400);
    expect(JSON.parse(response.body)).toEqual({ error: "invalid message" });
  });

  it("rejects oversized remote agent text before dispatch", async () => {
    const command = vi.fn<() => Promise<{ readonly ok: boolean; readonly reason: string }>>(
      async () => ({ ok: true, reason: "" }),
    );
    const response = await postAgent(agentRoute(command), {
      op: "send",
      agentId: "agent",
      text: "x".repeat(128_001),
    });

    expect(response.status).toBe(400);
    expect(JSON.parse(response.body)).toEqual({ error: "invalid agent command" });
    expect(command).not.toHaveBeenCalled();
  });

  it("uses the host command API for thinking level and abort", async () => {
    const { route, setThinkingLevel, abort } = commandSessionRoute();
    const thinking = await postSessionCommand(route, {
      type: "set_thinking_level",
      level: "high",
    });
    const stopped = await postSessionCommand(route, { type: "abort" });

    expect(thinking.status).toBe(200);
    expect(JSON.parse(thinking.body)).toEqual({
      type: "response",
      command: "set_thinking_level",
      success: true,
      sessionId: "session-current",
      thinkingLevel: "high",
    });
    expect(stopped.status).toBe(200);
    expect(JSON.parse(stopped.body)).toEqual({
      type: "response",
      command: "abort",
      success: true,
      sessionId: "session-current",
    });
    expect(setThinkingLevel).toHaveBeenCalledWith("high");
    expect(abort).toHaveBeenCalledOnce();
  });

  it("uses the host slash-command path for compaction", async () => {
    const { route, compact } = commandSessionRoute();
    const response = await postSessionCommand(route, { type: "compact" });

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({
      type: "compact",
      command: "compact",
      success: true,
      sessionId: "session-current",
      result: { compacted: true },
    });
    expect(compact).toHaveBeenCalledOnce();
  });

  it("rejects thinking levels outside the host RPC schema", async () => {
    const { route, setThinkingLevel } = commandSessionRoute();
    const response = await postSessionCommand(route, {
      type: "set_thinking_level",
      level: "turbo",
    });

    expect(response.status).toBe(400);
    expect(JSON.parse(response.body)).toEqual({
      error: "unsupported session command: set_thinking_level",
    });
    expect(setThinkingLevel).not.toHaveBeenCalled();
  });

  it("rejects a session command whose body session is stale", async () => {
    const { route, abort } = commandSessionRoute();
    const response = await postSessionCommand(route, {
      type: "abort",
      sessionId: "session-stale",
    });

    expect(response.status).toBe(409);
    expect(JSON.parse(response.body)).toEqual({ error: "session changed; refresh and retry" });
    expect(abort).not.toHaveBeenCalled();
  });

  it("resolves a multi-agent approval through the session command compatibility path", async () => {
    const { route, pending } = decisionRoute();
    const response = await postSessionCommand(route, {
      type: "extension_ui_response",
      id: "decision-1",
      confirmed: true,
    });

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ accepted: true });
    expect(pending.has("decision-1")).toBe(false);
  });

  it("revokes a device, its verifier state, and its event stream", async () => {
    const calls: string[] = [];
    const response = await deleteDevice(deviceRoute(calls), "device/target");

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ revoked: "device/target" });
    expect(calls).toEqual(["push:device/target", "verifier:device/target", "events:device/target"]);
  });

  it.each(["owner", "admin"] as const)(
    "allows a %s device to revoke another device",
    async (role) => {
      const calls: string[] = [];
      const response = await deleteDevice(deviceRoute(calls, role), "other-device");

      expect(response.status).toBe(200);
      expect(calls).toEqual(["push:other-device", "verifier:other-device", "events:other-device"]);
    },
  );

  it("prevents a member from revoking another device", async () => {
    const calls: string[] = [];
    const response = await deleteDevice(deviceRoute(calls, "member"), "other-device");

    expect(response.status).toBe(403);
    expect(JSON.parse(response.body)).toEqual({ error: "remote: owner or admin required" });
    expect(calls).toEqual([]);
  });

  it("allows a member to revoke itself", async () => {
    const calls: string[] = [];
    const response = new JsonResponse();
    const route = new RemoteRouteService(
      {
        context: () => ({}),
        store: { devices: () => [remoteDevice("member-device", "member")] },
        push: { revokeDevice: (id: string) => calls.push(`push:${id}`) },
        verifier: { dropDevice: (id: string) => calls.push(`verifier:${id}`) },
        events: { closeDevice: (id: string) => calls.push(`events:${id}`) },
      } as unknown as RemoteRouteHost,
      "0.2",
    );

    await route.handle(
      { method: "DELETE" } as unknown as IncomingMessage,
      response as unknown as ServerResponse,
      new URL("http://127.0.0.1/api/devices/member-device"),
      { deviceId: "member-device", body: Buffer.alloc(0) },
    );

    expect(response.status).toBe(200);
    expect(calls).toEqual(["push:member-device", "verifier:member-device", "events:member-device"]);
  });

  it("prevents members from changing administrative settings", async () => {
    const changes: readonly RemoteSettings[] = [
      { ...DEFAULT_SETTINGS, port: 7444 },
      { ...DEFAULT_SETTINGS, exposure: "local" },
      {
        ...DEFAULT_SETTINGS,
        approvalRules: [{ id: "rule", agent: "*", contains: "deploy", action: "deny" }],
      },
    ];

    for (const settings of changes) {
      const { route, saveSettings } = settingsRoute("member");
      const response = await putSettings(route, settings);
      expect(response.status).toBe(403);
      expect(saveSettings).not.toHaveBeenCalled();
    }
  });

  it.each(["owner", "admin"] as const)(
    "allows a %s device to change administrative settings",
    async (role) => {
      const { route, saveSettings } = settingsRoute(role);
      const settings = { ...DEFAULT_SETTINGS, port: 7444 };
      const response = await putSettings(route, settings);

      expect(response.status).toBe(200);
      expect(saveSettings).toHaveBeenCalledWith(settings);
    },
  );

  it("allows members to change only their non-administrative notification setting", async () => {
    const { route, saveSettings } = settingsRoute("member");
    const settings = { ...DEFAULT_SETTINGS, notifyCompletedTurns: false };
    const response = await putSettings(route, settings);

    expect(response.status).toBe(200);
    expect(saveSettings).toHaveBeenCalledWith(settings);
  });

  it("requires an explicit owner or admin confirmation to read a sensitive file", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-remote-route-files-"));
    temporaryRoots.push(root);
    writeFileSync(join(root, ".env"), "TOKEN=secret\n");

    const member = await getFile(fileRoute(root, "member"), true);
    const unconfirmedOwner = await getFile(fileRoute(root, "owner"), false);
    const confirmedOwner = await getFile(fileRoute(root, "owner"), true);
    const confirmedAdmin = await getFile(fileRoute(root, "admin"), true);

    expect(member.status).toBe(403);
    expect(unconfirmedOwner.status).toBe(403);
    expect(confirmedOwner.status).toBe(200);
    expect(confirmedAdmin.status).toBe(200);
    expect(JSON.parse(confirmedOwner.body)).toMatchObject({
      path: ".env",
      content: "TOKEN=secret\n",
      sensitive: true,
    });
  });
});
