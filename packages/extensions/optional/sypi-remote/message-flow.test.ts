import { EventEmitter } from "node:events";
import { webcrypto } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { createEventBus } from "../../../coding-agent/src/core/event-bus.ts";
import { RemoteCapabilityService } from "./src/server-capabilities.ts";
import { RemoteEventHub, type RemoteEvent } from "./src/events.ts";
import { RemoteRouteService } from "./src/server-routes.ts";
import { emptyMultiAgentAdapter } from "./src/capabilities.ts";
import { RemoteStore } from "./src/store.ts";
import type { RemoteRouteHost } from "./src/server-types.ts";
import { TerminalService } from "./src/terminal.ts";
import { matchesPersistedStreamMessage } from "./web/send-state.js";
import { canonicalRequest, createDevice, PairingTickets, RequestVerifier } from "./src/security.ts";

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

class SseResponse extends EventEmitter {
  readonly frames: string[] = [];
  destroyed = false;

  writeHead(): this {
    return this;
  }

  write(frame: string | Uint8Array): boolean {
    this.frames.push(typeof frame === "string" ? frame : Buffer.from(frame).toString("utf8"));
    return true;
  }

  destroy(): this {
    this.destroyed = true;
    this.emit("close");
    return this;
  }
}

class CapturingRemoteEventHub extends RemoteEventHub {
  private readonly captured: RemoteEvent[];

  constructor(
    captured: RemoteEvent[],
    options: { readonly now: () => string; readonly heartbeatMs: number },
  ) {
    super(options);
    this.captured = captured;
  }

  override publish(type: string, payload: unknown): RemoteEvent {
    const event = super.publish(type, payload);
    this.captured.push(event);
    return event;
  }
}

function routeFor(
  sessionId: string,
  events: RemoteEventHub,
  sendUserMessage: () => unknown,
): RemoteRouteService {
  const idempotency = new Set<string>();
  const api: RemoteRouteHost["api"] = {
    readRegistrationScopedSettings: () => undefined,
    on: (..._args: unknown[]) => {},
    registerTool: (..._args: unknown[]) => {},
    registerCommand: (..._args: unknown[]) => {},
    registerSettingsRoute: (..._args: unknown[]) => {},
    registerSettingsTab: (..._args: unknown[]) => {},
    registerSettingsRow: (..._args: unknown[]) => {},
    registerShortcut: (..._args: unknown[]) => {},
    registerFlag: (..._args: unknown[]) => {},
    getFlag: () => undefined,
    registerMessageRenderer: (..._args: unknown[]) => {},
    registerEntryRenderer: (..._args: unknown[]) => {},
    sendMessage: (..._args: unknown[]) => {},
    sendUserMessage,
    appendEntry: (..._args: unknown[]) => {},
    setSessionName: (..._args: unknown[]) => {},
    getSessionName: () => undefined,
    setLabel: (..._args: unknown[]) => {},
    exec: async () => {
      throw new Error("unused extension API method");
    },
    getActiveTools: () => [],
    getAllTools: () => [],
    setActiveTools: (..._args: unknown[]) => {},
    getCommands: () => [],
    setModel: async () => false,
    getThinkingLevel: () => "minimal",
    setThinkingLevel: (..._args: unknown[]) => {},
    registerProvider: (..._args: unknown[]) => {},
    unregisterProvider: (..._args: unknown[]) => {},
    events: createEventBus(),
  };
  const context = () =>
    ({
      sessionManager: { getSessionId: () => sessionId },
      prompt: () => sendUserMessage(),
    }) as unknown as ReturnType<RemoteRouteHost["context"]>;
  const push = {
    publicKey: () => "",
    subscribe: (..._args: unknown[]) => {},
    unsubscribe: (..._args: unknown[]) => {},
    revokeDevice: (..._args: unknown[]) => {},
    send: async (..._args: unknown[]) => {},
  } as RemoteRouteHost["push"];
  const terminal = new TerminalService(() => process.cwd(), events);
  const capabilities = new RemoteCapabilityService({
    api,
    push,
    terminal,
    multiAgent: emptyMultiAgentAdapter,
    context,
    bind: () => {},
    listManagedSessions: async () => [],
    snapshot: async () => ({}),
  });
  const host: RemoteRouteHost = {
    api,
    events,
    store: new RemoteStore(),
    verifier: new RequestVerifier(),
    push,
    terminal,
    capabilities,
    multiAgent: emptyMultiAgentAdapter,
    pending: new Map(),
    context,
    bind: () => {},
    listManagedSessions: async () => [],
    snapshot: async () => ({}),
    refreshResponder: () => {},
    releasePending: () => {},
    interactiveStreams: () => 0,
    incrementInteractiveStreams: () => {},
    decrementInteractiveStreams: () => {},
    hasIdempotency: (key: string) => idempotency.has(key),
    rememberIdempotency: (key: string) => {
      idempotency.add(key);
    },
    forgetIdempotency: (key: string) => {
      idempotency.delete(key);
    },
  };
  return new RemoteRouteService(host, "0.2");
}

async function signedRequest(
  key: CryptoKey,
  deviceId: string,
  path: string,
  body: Buffer,
): Promise<IncomingMessage> {
  const timestamp = "10000";
  const nonce = "message-flow-nonce";
  const signature = await webcrypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    Buffer.from(canonicalRequest("POST", path, timestamp, nonce, body), "utf8"),
  );
  return {
    method: "POST",
    url: path,
    headers: {
      "x-sypi-device": deviceId,
      "x-sypi-timestamp": timestamp,
      "x-sypi-nonce": nonce,
      "x-sypi-signature": Buffer.from(signature).toString("base64url"),
    },
  } as unknown as IncomingMessage;
}

function publish(events: RemoteEventHub, type: string, payload: unknown): RemoteEvent {
  return events.publish(type, payload);
}

describe("remote message flow", () => {
  it("pairs, authenticates, accepts, streams, reconnects, and reconciles concurrent sessions", async () => {
    const tickets = new PairingTickets();
    const ticket = tickets.issue(10_000);
    expect(tickets.consume(ticket.value, 10_000)).toBe(true);
    expect(tickets.consume(ticket.value, 10_000)).toBe(false);

    const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ]);
    const publicKey = await webcrypto.subtle.exportKey("jwk", pair.publicKey);
    const device = createDevice("browser", publicKey, new Date(10_000));
    const published: RemoteEvent[] = [];
    const events = new CapturingRemoteEventHub(published, {
      now: () => "2026-01-01T00:00:00.000Z",
      heartbeatMs: 0,
    });
    const acceptedRoute = routeFor("session-a", events, async () => undefined);
    const body = Buffer.from(
      JSON.stringify({ content: "hii", idempotencyKey: "message-flow-accepted" }),
    );
    const request = await signedRequest(pair.privateKey, device.id, "/api/messages", body);
    const verifier = new RequestVerifier();
    const verified = await verifier.verify(request, "/api/messages", body, [device], 10_000);
    expect(verified?.device.id).toBe(device.id);
    const response = new JsonResponse();
    await acceptedRoute.handle(
      request,
      response as unknown as ServerResponse,
      new URL("http://127.0.0.1/api/messages"),
      { deviceId: device.id, body },
    );
    expect(response.status).toBe(202);
    expect(JSON.parse(response.body)).toEqual({ accepted: true });

    const checkpoint = publish(events, "session.changed", { sessionId: "session-a" });
    const live = new SseResponse();
    events.open(live as unknown as ServerResponse, device.id, checkpoint.revision);
    const partial = {
      role: "assistant",
      content: [{ type: "text", text: "partial" }],
      stopReason: "pending",
    };
    const ended = {
      role: "assistant",
      content: [{ type: "text", text: "done" }],
      stopReason: "stop",
    };
    publish(events, "message.updated", { sessionId: "session-a", message: partial });
    const endedEvent = publish(events, "message.ended", {
      sessionId: "session-a",
      message: ended,
    });
    expect(live.frames.join("")).toContain('"type":"message.updated"');
    expect(live.frames.join("")).toContain('"type":"message.ended"');

    const reconnect = new SseResponse();
    events.open(reconnect as unknown as ServerResponse, device.id, checkpoint.revision);
    expect(reconnect.frames.join("")).not.toContain('"type":"message.updated"');
    expect(reconnect.frames.join("")).toContain('"type":"message.ended"');
    expect(endedEvent.payload).toMatchObject({ sessionId: "session-a", message: ended });

    const baselineIds = new Set(["entry-before-hii"]);
    expect(
      matchesPersistedStreamMessage(
        ended,
        { type: "message", id: "entry-after-hii", message: ended },
        baselineIds,
      ),
    ).toBe(true);

    const failingRoute = routeFor("session-b", events, async () =>
      Promise.reject(new Error("provider.response_failed (401) credential-sentinel")),
    );
    const failureBody = Buffer.from(
      JSON.stringify({ content: "hii", idempotencyKey: "message-flow-failure" }),
    );
    const failureResponse = new JsonResponse();
    await failingRoute.handle(
      request,
      failureResponse as unknown as ServerResponse,
      new URL("http://127.0.0.1/api/messages"),
      { deviceId: device.id, body: failureBody },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(failureResponse.status).toBe(202);
    const failure = published.at(-1);
    expect(failure?.type).toBe("message.ended");
    expect(failure?.payload).toMatchObject({
      sessionId: "session-b",
      message: {
        stopReason: "error",
        errorMessage: "authentication required; re-authenticate the configured provider",
      },
    });
    expect(JSON.stringify(failure)).not.toContain("credential-sentinel");

    const retryResponse = new JsonResponse();
    await failingRoute.handle(
      request,
      retryResponse as unknown as ServerResponse,
      new URL("http://127.0.0.1/api/messages"),
      { deviceId: device.id, body: failureBody },
    );
    expect(retryResponse.status).toBe(202);
    expect(JSON.parse(retryResponse.body)).toEqual({ accepted: true });

    const secondSession = publish(events, "message.ended", {
      sessionId: "session-b",
      message: { ...ended, content: [{ type: "text", text: "second session" }] },
    });
    const sessionIds = published
      .filter((event) => event.type === "message.ended")
      .map((event) => (event.payload as { readonly sessionId?: unknown }).sessionId);
    expect(sessionIds).toContain("session-a");
    expect(sessionIds).toContain("session-b");
    expect(secondSession.payload).toMatchObject({ sessionId: "session-b" });

    events.close();
  });
});
