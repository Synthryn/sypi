import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { resolve as resolvePath } from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  emptyMultiAgentAdapter,
  type RemoteDecisionRequest,
  type RemoteDecisionResponse,
} from "./capabilities.ts";
import { RemoteEventHub } from "./events.ts";
import {
  applicationPath,
  json,
  publicHttpError,
  readBody,
  serveStaticFile,
  signedRoutePath,
  staticFile,
  urlFor,
} from "./http.ts";
import { PushService } from "./push.ts";
import {
  createDevice,
  PairingTickets,
  RequestVerifier,
  validateDevicePublicKey,
} from "./security.ts";
import { nextDeviceRole, RemoteStore } from "./store.ts";
import {
  prepareTailscale,
  tailscaleStatus,
  unexposeWithTailscale,
  type TailscaleCommandRunner,
} from "./tailscale.ts";
import { TerminalService } from "./terminal.ts";
import { matches, PairRequestSchema, parseJson } from "./protocol.ts";
import { RemoteCapabilityService } from "./server-capabilities.ts";
import { RemoteRouteService } from "./server-routes.ts";
import {
  DECISION_TIMEOUT_MS,
  type AuthenticatedRequest,
  ENTRY_WINDOW_SIZE,
  matchesRule,
  type ManagedSession,
  type PendingDecision,
  record,
  type RemoteAddress,
  type RemoteServerOptions,
} from "./server-types.ts";

export type { RemoteAddress, RemoteServerOptions };

export const REMOTE_PROTOCOL_VERSION = "0.2" as const;

function pendingDecisionView(request: RemoteDecisionRequest): Record<string, unknown> {
  const method = request.kind === "question" ? "input" : "confirm";
  return {
    ...request,
    decision: true,
    method,
    title: `${request.agentName} needs your input`,
    message: request.prompt,
  };
}

export class RemoteServer {
  readonly #api: ExtensionAPI;
  readonly #store: RemoteStore;
  readonly #events = new RemoteEventHub();
  readonly #tickets = new PairingTickets();
  readonly #verifier = new RequestVerifier();
  readonly #push: PushService;
  readonly #terminal: TerminalService;
  readonly #capabilities: RemoteCapabilityService;
  readonly #multiAgent: NonNullable<RemoteServerOptions["multiAgent"]>;
  readonly #routes: RemoteRouteService;
  readonly #pending = new Map<string, PendingDecision>();
  readonly #idempotency = new Set<string>();
  #server: Server | undefined;
  #ctx: ExtensionCommandContext;
  #address: RemoteAddress | undefined;
  #interactiveStreams = 0;
  #stopResponder: (() => void) | undefined;
  #stopQueueUpdates: (() => void) | undefined;
  #stopRegistry: (() => void) | undefined;
  readonly #tailscaleCommandRunner: TailscaleCommandRunner | undefined;
  #tailscalePathPort: number | undefined;
  #tailscalePathOwned = false;

  constructor(
    api: ExtensionAPI,
    ctx: ExtensionCommandContext,
    store = new RemoteStore(),
    options: RemoteServerOptions = {},
  ) {
    this.#api = api;
    this.#ctx = ctx;
    this.#tailscaleCommandRunner = options.tailscaleCommandRunner;
    this.#store = store;
    this.#push = new PushService(store);
    this.#terminal = new TerminalService(() => this.#ctx.cwd, this.#events);
    this.#multiAgent = options.multiAgent ?? emptyMultiAgentAdapter;
    this.#capabilities = new RemoteCapabilityService({
      api: this.#api,
      push: this.#push,
      terminal: this.#terminal,
      multiAgent: this.#multiAgent,
      context: () => this.#ctx,
      bind: (next) => this.bind(next),
      listManagedSessions: () => this.#listManagedSessions(),
      snapshot: () => this.#snapshot(),
    });
    this.#routes = new RemoteRouteService(
      {
        api: this.#api,
        events: this.#events,
        store: this.#store,
        verifier: this.#verifier,
        push: this.#push,
        terminal: this.#terminal,
        capabilities: this.#capabilities,
        multiAgent: this.#multiAgent,
        pending: this.#pending,
        context: () => this.#ctx,
        bind: (next) => this.bind(next),
        listManagedSessions: () => this.#listManagedSessions(),
        snapshot: () => this.#snapshot(),
        refreshResponder: () => this.#refreshResponder(),
        releasePending: () => this.#releasePending(),
        interactiveStreams: () => this.#interactiveStreams,
        incrementInteractiveStreams: () => {
          this.#interactiveStreams += 1;
        },
        decrementInteractiveStreams: () => {
          this.#interactiveStreams = Math.max(0, this.#interactiveStreams - 1);
        },
        hasIdempotency: (key) => this.#idempotency.has(key),
        rememberIdempotency: (key) => this.#rememberIdempotency(key),
        forgetIdempotency: (key) => {
          this.#idempotency.delete(key);
        },
      },
      REMOTE_PROTOCOL_VERSION,
    );
    this.#installCapabilities();
  }

  bind(ctx: ExtensionCommandContext): void {
    this.#stopQueueUpdates?.();
    this.#stopQueueUpdates = undefined;
    this.#ctx = ctx;
    if (ctx.subscribeQueueUpdates !== undefined) {
      this.#stopQueueUpdates = ctx.subscribeQueueUpdates((event) => {
        this.#events.publish("queue.updated", {
          ...event,
          sessionId: ctx.sessionManager.getSessionId(),
        });
      });
    }
    this.#installCapabilities();
    this.#refreshResponder();
    this.#events.publish("session.changed", this.#sessionSummary());
  }

  async start(): Promise<RemoteAddress> {
    if (this.#address !== undefined) return this.#address;
    const settings = this.#store.settings();
    this.#server = createServer((request, response) => {
      void this.#handle(request, response).catch((error: unknown) => {
        const failure = publicHttpError(error);
        if (!response.headersSent) json(response, failure.status, { error: failure.message });
        else response.destroy(new Error(failure.message));
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.#server?.once("error", reject);
      this.#server?.listen(settings.port, "127.0.0.1", () => resolve());
    });
    this.#stopRegistry = this.#multiAgent.subscribe((event) => {
      this.#events.publish(`agents.${event.type}`, this.#multiAgent.snapshots());
    });
    const exposure = await prepareTailscale(
      settings.port,
      settings.exposure,
      this.#tailscaleCommandRunner,
    );
    this.#tailscalePathPort = exposure.ownsPath ? settings.port : undefined;
    this.#tailscalePathOwned = exposure.ownsPath;
    const ticket = this.#tickets.issue();
    const localUrl = `http://127.0.0.1:${settings.port}`;
    const remoteUrl =
      settings.exposure === "local" || !exposure.status.connected ? undefined : exposure.status.url;
    const base = remoteUrl ?? localUrl;
    this.#address = {
      localUrl,
      ...(remoteUrl === undefined ? {} : { remoteUrl }),
      pairUrl: `${base}#pair=${ticket.value}`,
      expiresAt: ticket.expiresAt,
      tailscale: exposure.status,
    };
    return this.#address;
  }

  address(): RemoteAddress | undefined {
    return this.#address;
  }

  issuePairUrl(): string {
    const address = this.#address;
    if (address === undefined) throw new Error("remote server is not running");
    const ticket = this.#tickets.issue();
    const base = address.remoteUrl ?? address.localUrl;
    return `${base}#pair=${ticket.value}`;
  }

  publish(type: string, payload: unknown): void {
    this.#events.publish(type, payload);
  }

  async notifyCompletedTurn(body: string): Promise<void> {
    if (!this.#store.settings().notifyCompletedTurns) return;
    await this.#push.send({
      title: "SyPi finished",
      body: body.slice(0, 180),
      path: "./#work",
      tag: "turn",
    });
  }

  async stop(): Promise<void> {
    this.#stopResponder?.();
    this.#stopResponder = undefined;
    this.#stopQueueUpdates?.();
    this.#stopQueueUpdates = undefined;
    this.#stopRegistry?.();
    this.#stopRegistry = undefined;
    this.#releasePending();
    this.#terminal.close();
    this.#events.close();
    await new Promise<void>((resolve) => {
      if (this.#server === undefined) {
        resolve();
        return;
      }
      this.#server.close(() => resolve());
      this.#server.closeAllConnections();
    });
    if (this.#tailscalePathPort !== undefined) {
      await unexposeWithTailscale(
        this.#tailscalePathPort,
        "tailnet",
        this.#tailscalePathOwned,
        this.#tailscaleCommandRunner,
      );
    }
    this.#tailscalePathPort = undefined;
    this.#tailscalePathOwned = false;
    this.#server = undefined;
    this.#address = undefined;
  }

  async respond(request: RemoteDecisionRequest): Promise<RemoteDecisionResponse | undefined> {
    const rule = this.#store
      .settings()
      .approvalRules.find((candidate) => matchesRule(candidate, request));
    if (rule !== undefined) return { requestId: request.id, value: rule.action };
    if (this.#interactiveStreams === 0) return undefined;
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.#pending.delete(request.id);
        resolve(undefined);
      }, DECISION_TIMEOUT_MS);
      timeout.unref?.();
      this.#pending.set(request.id, { request, resolve, timeout });
      this.#events.publish("decision.requested", pendingDecisionView(request));
      void this.#push.send({
        title: `${request.agentName} needs you`,
        body: request.prompt,
        path: "./#work",
        tag: request.id,
      });
    });
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = urlFor(request);
    if (request.method === "GET") {
      const file = staticFile(applicationPath(url.pathname));
      if (file !== undefined) {
        serveStaticFile(file, response);
        return;
      }
    }
    const body = await readBody(request);
    if (applicationPath(url.pathname) === "/api/pair" && request.method === "POST") {
      await this.#pair(body, response);
      return;
    }
    const authenticated = await this.#authenticate(request, body);
    if (authenticated === undefined) {
      json(response, 401, { error: "device signature required" });
      return;
    }
    await this.#route(request, response, url, authenticated);
  }

  async #pair(body: Uint8Array, response: ServerResponse): Promise<void> {
    let value: unknown;
    try {
      value = parseJson(body);
    } catch {
      json(response, 400, { error: "invalid JSON" });
      return;
    }
    if (!matches(PairRequestSchema, value)) {
      json(response, 400, { error: "invalid pairing request" });
      return;
    }
    if (!this.#tickets.consume(value.ticket)) {
      json(response, 401, { error: "pairing link is invalid or expired" });
      return;
    }
    const publicKey = await validateDevicePublicKey(value.publicKey);
    if (publicKey === undefined) {
      json(response, 400, { error: "invalid pairing public key" });
      return;
    }
    const device = createDevice(
      value.name,
      publicKey,
      new Date(),
      nextDeviceRole(this.#store.devices()),
    );
    this.#store.saveDevice(device);
    json(response, 201, {
      protocolVersion: REMOTE_PROTOCOL_VERSION,
      device,
      vapidPublicKey: this.#push.publicKey(),
    });
  }

  async #authenticate(
    request: IncomingMessage,
    body: Uint8Array,
  ): Promise<AuthenticatedRequest | undefined> {
    const verified = await this.#verifier.verify(
      request,
      signedRoutePath(request),
      body,
      this.#store.devices(),
    );
    if (verified === undefined) return undefined;
    this.#store.touchDevice(verified.device.id, new Date().toISOString());
    return { deviceId: verified.device.id, body };
  }

  async #route(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    authenticated: AuthenticatedRequest,
  ): Promise<void> {
    const pathname = applicationPath(url.pathname);
    if (
      (pathname === "/api/capabilities" || pathname === "/api/capabilities/invoke") &&
      request.method === "POST"
    ) {
      await this.invokeCapability(response, authenticated.body, undefined, authenticated.deviceId);
      return;
    }
    await this.#routes.handle(request, response, url, authenticated);
  }

  #installCapabilities(): void {
    this.#capabilities.install();
  }

  async invokeCapability(
    response: ServerResponse,
    body: Uint8Array,
    route?: { readonly module: string; readonly action: string },
    deviceId?: string,
  ): Promise<void> {
    await this.#capabilities.invoke(response, body, route, deviceId);
  }

  async #listManagedSessions(): Promise<ManagedSession[]> {
    const manager = this.#ctx.sessionManager as unknown as {
      readonly listManagedSessions?: () => Promise<readonly unknown[]> | readonly unknown[];
    };
    const listed = await manager.listManagedSessions?.();
    if (listed !== undefined) {
      return listed.flatMap((value) => {
        const row = record(value);
        const path = row?.["path"];
        const id = row?.["id"];
        if (typeof path !== "string" || typeof id !== "string") return [];
        const name = row?.["name"];
        return [{ path, id, ...(typeof name === "string" ? { name } : {}) }];
      });
    }
    const path = this.#ctx.sessionManager.getSessionFile();
    if (path === undefined) return [];
    const name = this.#ctx.sessionManager.getSessionName();
    return [
      {
        path,
        id: this.#ctx.sessionManager.getSessionId(),
        ...(name === undefined ? {} : { name }),
      },
    ];
  }

  #legacyCapabilities(): Record<string, boolean> {
    const module = (id: string) => this.#capabilities.module(id);
    return {
      multiAgent: module("multi-agent")?.status === "available",
      notifications: module("notifications")?.status === "available",
      fileEditor: module("files")?.status !== "unavailable",
      diffs: module("diff")?.status === "available",
      voiceInput: true,
      deviceTts: true,
      offlineMutations: true,
      terminal: module("terminal")?.status === "available",
    };
  }

  async #snapshot(): Promise<unknown> {
    const entries = this.#ctx.sessionManager.getEntries();
    const total = entries.length;
    const start = Math.max(0, total - ENTRY_WINDOW_SIZE);
    return {
      protocolVersion: REMOTE_PROTOCOL_VERSION,
      session: {
        ...this.#sessionSummary(),
        entries: entries.slice(start),
        entryWindow: { start, total },
        sessions: await this.#listManagedSessions(),
      },
      commands: this.#api.getCommands(),
      agents: this.#multiAgent.snapshots(),
      pendingDecisions: [...this.#pending.values()].map((pending) =>
        pendingDecisionView(pending.request),
      ),
      devices: this.#store.devices().map(({ publicKey: _publicKey, ...device }) => device),
      settings: this.#store.settings(),
      tailscale: await tailscaleStatus(),
      vapidPublicKey: this.#push.publicKey(),
      capabilities: {
        ...this.#legacyCapabilities(),
        manifest: this.#capabilities.manifest(REMOTE_PROTOCOL_VERSION),
      },
    };
  }

  #sessionSummary(): Record<string, unknown> {
    return {
      id: this.#ctx.sessionManager.getSessionId(),
      name: this.#ctx.sessionManager.getSessionName(),
      cwd: resolvePath(this.#ctx.cwd),
      idle: this.#ctx.isIdle(),
      trusted: this.#ctx.isProjectTrusted(),
      model:
        this.#ctx.model === undefined
          ? undefined
          : { provider: this.#ctx.model.provider, id: this.#ctx.model.id },
      thinkingLevel: this.#ctx.thinkingLevel,
      usage: this.#ctx.getContextUsage(),
    };
  }

  #refreshResponder(): void {
    this.#stopResponder?.();
    this.#stopResponder = undefined;
    if (this.#interactiveStreams === 0) return;
    this.#stopResponder = this.#multiAgent.registerResponder({
      sessionId: this.#ctx.sessionManager.getSessionId(),
      respond: (request) => this.respond(request),
    });
  }

  #releasePending(): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timeout);
      pending.resolve(undefined);
    }
    this.#pending.clear();
  }

  #rememberIdempotency(key: string): void {
    this.#idempotency.add(key);
    if (this.#idempotency.size <= 1_000) return;
    const oldest = this.#idempotency.values().next().value;
    if (typeof oldest === "string") this.#idempotency.delete(oldest);
  }
}
