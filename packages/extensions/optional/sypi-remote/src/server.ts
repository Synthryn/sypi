import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  type ExtensionAPI,
  type ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  CapabilityError,
  CapabilityRegistry,
  CapabilityInvocationSchema,
  createCoreCapabilityModules,
  emptyMultiAgentAdapter,
  inspectExtensions,
  type ExtensionCapabilityMetadata,
  type RemoteDecisionRequest,
  type RemoteDecisionResponse,
  type RemoteMultiAgentAdapter,
} from "./capabilities.ts";
import { RemoteEventHub } from "./events.ts";
import { listFiles, projectDiff, readProjectFile, writeProjectFile } from "./files.ts";
import {
  applicationPath,
  errorText,
  json,
  readBody,
  serveStaticFile,
  signedRoutePath,
  staticFile,
  urlFor,
} from "./http.ts";
import {
  AgentCommandSchema,
  DecisionResponseSchema,
  FileWriteRequestSchema,
  matches,
  MessageRequestSchema,
  PairRequestSchema,
  parseJson,
  PushSubscriptionSchema,
  SettingsSchema,
  TerminalCommandSchema,
} from "./protocol.ts";
import { PushService } from "./push.ts";
import { createDevice, PairingTickets, RequestVerifier } from "./security.ts";
import { type ApprovalRule, RemoteStore } from "./store.ts";
import { exposeWithTailscale, tailscaleStatus, type TailscaleStatus } from "./tailscale.ts";
import { TerminalService } from "./terminal.ts";

export const REMOTE_PROTOCOL_VERSION = "0.2" as const;
const DECISION_TIMEOUT_MS = 5 * 60_000;
const ENTRY_WINDOW_SIZE = 240;

interface PendingDecision {
  readonly request: RemoteDecisionRequest;
  readonly resolve: (response: RemoteDecisionResponse | undefined) => void;
  readonly timeout: ReturnType<typeof setTimeout>;
}

interface AuthenticatedRequest {
  readonly deviceId: string;
  readonly body: Uint8Array;
}

export interface RemoteAddress {
  readonly localUrl: string;
  readonly remoteUrl?: string;
  readonly pairUrl: string;
  readonly expiresAt: number;
  readonly tailscale: TailscaleStatus;
}

export interface RemoteServerOptions {
  readonly multiAgent?: RemoteMultiAgentAdapter;
}

interface ManagedSession {
  readonly path: string;
  readonly id: string;
  readonly name?: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function clampedInteger(
  value: string | null,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === null) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.trunc(parsed)));
}

function matchesRule(rule: ApprovalRule, request: RemoteDecisionRequest): boolean {
  const agent = rule.agent.trim().toLocaleLowerCase();
  return (
    request.kind === "permission" &&
    (agent === "*" || agent === request.agentName.toLocaleLowerCase()) &&
    request.prompt.toLocaleLowerCase().includes(rule.contains.toLocaleLowerCase())
  );
}

export class RemoteServer {
  readonly #api: ExtensionAPI;
  readonly #store: RemoteStore;
  readonly #events = new RemoteEventHub();
  readonly #tickets = new PairingTickets();
  readonly #verifier = new RequestVerifier();
  readonly #push: PushService;
  readonly #terminal: TerminalService;
  readonly #capabilities = new CapabilityRegistry();
  readonly #multiAgent: RemoteMultiAgentAdapter;
  readonly #pending = new Map<string, PendingDecision>();
  readonly #idempotency = new Set<string>();
  #server: Server | undefined;
  #ctx: ExtensionCommandContext;
  #address: RemoteAddress | undefined;
  #interactiveStreams = 0;
  #stopResponder: (() => void) | undefined;
  #stopRegistry: (() => void) | undefined;

  constructor(
    api: ExtensionAPI,
    ctx: ExtensionCommandContext,
    store = new RemoteStore(),
    options: RemoteServerOptions = {},
  ) {
    this.#api = api;
    this.#ctx = ctx;
    this.#store = store;
    this.#push = new PushService(store);
    this.#terminal = new TerminalService(() => this.#ctx.cwd, this.#events);
    this.#multiAgent = options.multiAgent ?? emptyMultiAgentAdapter;
    this.#installCapabilities();
  }

  bind(ctx: ExtensionCommandContext): void {
    this.#ctx = ctx;
    this.#installCapabilities();
    this.#refreshResponder();
    this.#events.publish("session.changed", this.#sessionSummary());
  }

  async start(): Promise<RemoteAddress> {
    if (this.#address !== undefined) return this.#address;
    const settings = this.#store.settings();
    this.#server = createServer((request, response) => {
      void this.#handle(request, response).catch((error: unknown) => {
        if (!response.headersSent) json(response, 500, { error: errorText(error) });
        else response.destroy(error instanceof Error ? error : new Error(String(error)));
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.#server?.once("error", reject);
      this.#server?.listen(settings.port, "127.0.0.1", () => resolve());
    });
    this.#stopRegistry = this.#multiAgent.subscribe((event) => {
      this.#events.publish(`agents.${event.type}`, this.#multiAgent.snapshots());
    });
    const tailscale = await exposeWithTailscale(settings.port, settings.exposure);
    const ticket = this.#tickets.issue();
    const localUrl = `http://127.0.0.1:${settings.port}`;
    const remoteUrl = settings.exposure === "local" ? undefined : tailscale.url;
    const base = remoteUrl ?? localUrl;
    this.#address = {
      localUrl,
      ...(remoteUrl === undefined ? {} : { remoteUrl }),
      pairUrl: `${base}#pair=${ticket.value}`,
      expiresAt: ticket.expiresAt,
      tailscale,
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
      this.#events.publish("decision.requested", request);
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
      this.#pair(body, response);
      return;
    }
    const authenticated = await this.#authenticate(request, body);
    if (authenticated === undefined) {
      json(response, 401, { error: "device signature required" });
      return;
    }
    await this.#route(request, response, url, authenticated);
  }

  #pair(body: Uint8Array, response: ServerResponse): void {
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
    const device = createDevice(value.name, value.publicKey, new Date());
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
    if (pathname === "/api/events" && request.method === "GET") {
      const after = Number(url.searchParams.get("after") ?? "0");
      this.#interactiveStreams += 1;
      this.#refreshResponder();
      const close = this.#events.open(
        response,
        authenticated.deviceId,
        Number.isFinite(after) ? after : 0,
      );
      response.once("close", () => {
        close();
        this.#interactiveStreams = Math.max(0, this.#interactiveStreams - 1);
        this.#refreshResponder();
        if (this.#interactiveStreams === 0) this.#releasePending();
      });
      return;
    }
    if (pathname === "/api/snapshot" && request.method === "GET") {
      json(response, 200, await this.#snapshot());
      return;
    }
    if (
      (pathname === "/api/capabilities" || pathname === "/api/capability") &&
      request.method === "GET"
    ) {
      json(response, 200, this.#capabilities.manifest(REMOTE_PROTOCOL_VERSION));
      return;
    }
    if (
      (pathname === "/api/capabilities" || pathname === "/api/capabilities/invoke") &&
      request.method === "POST"
    ) {
      await this.invokeCapability(response, authenticated.body, undefined, authenticated.deviceId);
      return;
    }
    if (pathname.startsWith("/api/capabilities/") && request.method === "GET") {
      const module = pathname.slice("/api/capabilities/".length);
      const descriptor = this.#capabilities.module(module);
      if (descriptor === undefined) {
        json(response, 404, { error: `unknown capability module: ${module}` });
        return;
      }
      json(response, 200, descriptor);
      return;
    }
    if (pathname === "/api/entries" && request.method === "GET") {
      const entries = this.#ctx.sessionManager.getEntries();
      const total = entries.length;
      const before = clampedInteger(url.searchParams.get("before"), total, 0, total);
      const limit = clampedInteger(
        url.searchParams.get("limit"),
        ENTRY_WINDOW_SIZE,
        0,
        ENTRY_WINDOW_SIZE,
      );
      const start = Math.max(0, before - limit);
      json(response, 200, { entries: entries.slice(start, before), start, total });
      return;
    }
    if (pathname === "/api/messages" && request.method === "POST") {
      const value = parseJson(authenticated.body);
      if (!matches(MessageRequestSchema, value)) {
        json(response, 400, { error: "invalid message" });
        return;
      }
      if (value.content.trim() === "" && (value.attachments?.length ?? 0) === 0) {
        json(response, 400, { error: "message text or an attachment is required" });
        return;
      }
      if (this.#idempotency.has(value.idempotencyKey)) {
        json(response, 200, { accepted: true, duplicate: true });
        return;
      }
      this.#rememberIdempotency(value.idempotencyKey);
      const textAttachments = (value.attachments ?? [])
        .filter((attachment) => !attachment.mediaType.startsWith("image/"))
        .map((attachment) => {
          const text = Buffer.from(attachment.data, "base64").toString("utf8");
          return `\n\n<file name="${attachment.name}">\n${text}\n</file>`;
        })
        .join("");
      const imageAttachments = (value.attachments ?? [])
        .filter((attachment) => attachment.mediaType.startsWith("image/"))
        .map((attachment) => ({
          type: "image" as const,
          data: attachment.data,
          mimeType: attachment.mediaType,
        }));
      this.#api.sendUserMessage(
        imageAttachments.length === 0
          ? `${value.content}${textAttachments}`
          : [
              { type: "text" as const, text: `${value.content}${textAttachments}` },
              ...imageAttachments,
            ],
        value.deliverAs === undefined ? undefined : { deliverAs: value.deliverAs },
      );
      json(response, 202, { accepted: true });
      return;
    }
    if (pathname === "/api/agents" && request.method === "POST") {
      const value = parseJson(authenticated.body);
      if (!matches(AgentCommandSchema, value)) {
        json(response, 400, { error: "invalid agent command" });
        return;
      }
      const provider = this.#multiAgent.provider(this.#ctx.sessionManager.getSessionId());
      if (provider === undefined) {
        json(response, 409, { error: "multi-agent manager is not active" });
        return;
      }
      const result = await provider.command(value);
      json(response, result.ok ? 200 : 409, result);
      return;
    }
    if (pathname === "/api/decisions" && request.method === "POST") {
      const value = parseJson(authenticated.body);
      if (!matches(DecisionResponseSchema, value)) {
        json(response, 400, { error: "invalid decision response" });
        return;
      }
      const pending = this.#pending.get(value.requestId);
      if (pending === undefined) {
        json(response, 409, { error: "decision is no longer pending" });
        return;
      }
      clearTimeout(pending.timeout);
      this.#pending.delete(value.requestId);
      pending.resolve(value);
      this.#events.publish("decision.resolved", { requestId: value.requestId });
      json(response, 200, { accepted: true });
      return;
    }
    if (pathname === "/api/sessions/new" && request.method === "POST") {
      const result = await this.#ctx.newSession({ withSession: async (next) => this.bind(next) });
      json(response, result.cancelled ? 409 : 201, result);
      return;
    }
    if (pathname === "/api/sessions/switch" && request.method === "POST") {
      const path = record(parseJson(authenticated.body))?.["path"];
      if (typeof path !== "string") {
        json(response, 400, { error: "session path is required" });
        return;
      }
      const sessions = await this.#listManagedSessions();
      if (!sessions.some((session) => session.path === path)) {
        json(response, 404, { error: "session is not in this project" });
        return;
      }
      const result = await this.#ctx.switchSession(path, {
        withSession: async (next) => this.bind(next),
      });
      json(response, result.cancelled ? 409 : 200, result);
      return;
    }
    if (pathname === "/api/files" && request.method === "GET") {
      json(response, 200, {
        files: listFiles(this.#ctx.cwd, url.searchParams.get("path") ?? ""),
      });
      return;
    }
    if (pathname === "/api/file" && request.method === "GET") {
      const path = url.searchParams.get("path");
      if (path === null) {
        json(response, 400, { error: "file path is required" });
        return;
      }
      json(response, 200, readProjectFile(this.#ctx.cwd, path));
      return;
    }
    if (pathname === "/api/file" && request.method === "PUT") {
      if (!this.#ctx.isProjectTrusted()) {
        json(response, 403, { error: "file writes require a trusted project" });
        return;
      }
      const value = parseJson(authenticated.body);
      if (!matches(FileWriteRequestSchema, value)) {
        json(response, 400, { error: "invalid file write" });
        return;
      }
      json(
        response,
        200,
        writeProjectFile(
          this.#ctx.cwd,
          value.path,
          value.content,
          value.expectedEtag,
          value.acknowledgeSensitive === true,
        ),
      );
      return;
    }
    if (pathname === "/api/diff" && request.method === "GET") {
      json(response, 200, {
        diff: await projectDiff(this.#ctx.cwd, url.searchParams.get("path") ?? undefined),
      });
      return;
    }
    if (pathname === "/api/terminal" && request.method === "POST") {
      if (!this.#ctx.isProjectTrusted()) {
        json(response, 403, { error: "terminal access requires a trusted project" });
        return;
      }
      const value = parseJson(authenticated.body);
      if (!matches(TerminalCommandSchema, value)) {
        json(response, 400, { error: "invalid terminal command" });
        return;
      }
      if (value.op === "start") {
        json(response, 201, await this.#terminal.start(value.columns, value.rows));
        return;
      }
      const ok =
        value.op === "write"
          ? this.#terminal.write(value.id, value.text)
          : value.op === "resize"
            ? this.#terminal.resize(value.id, value.columns, value.rows)
            : this.#terminal.stop(value.id);
      json(response, ok ? 200 : 404, { ok });
      return;
    }
    if (pathname === "/api/push" && request.method === "POST") {
      const value = parseJson(authenticated.body);
      if (!matches(PushSubscriptionSchema, value)) {
        json(response, 400, { error: "invalid push subscription" });
        return;
      }
      this.#push.subscribe({ deviceId: authenticated.deviceId, ...value });
      json(response, 201, { accepted: true });
      return;
    }
    if (pathname === "/api/settings" && request.method === "PUT") {
      const value = parseJson(authenticated.body);
      if (!matches(SettingsSchema, value)) {
        json(response, 400, { error: "invalid settings" });
        return;
      }
      const previous = this.#store.settings();
      this.#store.saveSettings(value);
      if (previous.exposure !== value.exposure) {
        await exposeWithTailscale(value.port, value.exposure);
      }
      json(response, 200, {
        settings: value,
        restartRequired: previous.port !== value.port,
      });
      return;
    }
    if (pathname.startsWith("/api/devices/") && request.method === "DELETE") {
      const id = decodeURIComponent(pathname.slice("/api/devices/".length));
      this.#store.revokeDevice(id);
      this.#verifier.dropDevice(id);
      this.#events.closeDevice(id);
      json(response, 200, { revoked: id });
      return;
    }
    json(response, 404, { error: "route not found" });
  }

  #installCapabilities(): void {
    this.#capabilities.clear();
    const extensions = inspectExtensions(this.#api);
    const modules = createCoreCapabilityModules({
      multiAgent: this.#multiAgent !== emptyMultiAgentAdapter,
      terminal: true,
      notifications: true,
      projectTrusted: this.#ctx.isProjectTrusted(),
      extensions,
    });
    for (const module of modules) {
      this.#capabilities.register({
        module,
        invoke: (input) => this.#invokeCapabilityAction(module.id, input),
      });
    }
  }

  async invokeCapability(
    response: ServerResponse,
    body: Uint8Array,
    route?: { readonly module: string; readonly action: string },
    deviceId?: string,
  ): Promise<void> {
    let parsed: unknown;
    try {
      parsed = parseJson(body);
    } catch {
      json(response, 400, { error: "invalid JSON" });
      return;
    }
    if (route !== undefined) {
      parsed = { module: route.module, action: route.action, input: parsed };
    }
    if (!matches(CapabilityInvocationSchema, parsed)) {
      json(response, 400, { error: "invalid capability invocation" });
      return;
    }
    try {
      const data =
        parsed.module === "notifications" && parsed.action === "subscribe"
          ? this.#subscribePush(parsed.input, deviceId)
          : await this.#capabilities.invoke(parsed.module, parsed.action, {
              action: parsed.action,
              value: parsed.input,
            });
      json(response, 200, {
        ok: true,
        module: parsed.module,
        action: parsed.action,
        data,
      });
    } catch (error) {
      if (error instanceof CapabilityError) {
        json(
          response,
          error.code === "unknown-module" || error.code === "unknown-action" ? 404 : 409,
          {
            ok: false,
            code: error.code,
            error: error.message,
          },
        );
        return;
      }
      json(response, 400, { ok: false, error: errorText(error) });
    }
  }

  async #invokeCapabilityAction(module: string, input: unknown): Promise<unknown> {
    const value = record(input);
    if (module === "multi-agent") {
      const action = typeof value?.["action"] === "string" ? value["action"] : undefined;
      if (action === "command") {
        const provider = this.#multiAgent.provider(this.#ctx.sessionManager.getSessionId());
        if (provider === undefined) throw new Error("multi-agent manager is not active");
        const command = value?.["value"];
        if (!matches(AgentCommandSchema, command)) throw new Error("invalid agent command");
        return provider.command(command);
      }
      return this.#multiAgent.snapshots();
    }
    if (module === "session") {
      const action = typeof value?.["action"] === "string" ? value["action"] : undefined;
      if (action === "entries") return this.#entryWindow(value?.["value"]);
      if (action === "new") {
        return this.#ctx.newSession({ withSession: async (next) => this.bind(next) });
      }
      if (action === "switch") {
        const path = record(value?.["value"])?.["path"];
        if (typeof path !== "string") throw new Error("session path is required");
        const sessions = await this.#listManagedSessions();
        if (!sessions.some((session) => session.path === path)) {
          throw new Error("session is not in this project");
        }
        return this.#ctx.switchSession(path, { withSession: async (next) => this.bind(next) });
      }
      return this.#snapshot();
    }
    if (module === "extensions") {
      const action = typeof value?.["action"] === "string" ? value["action"] : undefined;
      const metadata = inspectExtensions(this.#api);
      if (action === "commands") return metadata.commands;
      if (action === "tools") return metadata.tools;
      if (action === "command") return this.#invokeExtensionCommand(value?.["value"], metadata);
      return metadata;
    }
    if (module === "files") {
      const action = typeof value?.["action"] === "string" ? value["action"] : undefined;
      const request = value?.["value"];
      if (action === "list") return listFiles(this.#ctx.cwd, this.#inputPath(request));
      if (action === "read") return readProjectFile(this.#ctx.cwd, this.#inputPath(request));
      if (action === "write") {
        if (!this.#ctx.isProjectTrusted()) throw new Error("file writes require a trusted project");
        if (!matches(FileWriteRequestSchema, request)) throw new Error("invalid file write");
        return writeProjectFile(
          this.#ctx.cwd,
          request.path,
          request.content,
          request.expectedEtag,
          request.acknowledgeSensitive === true,
        );
      }
      return listFiles(this.#ctx.cwd, "");
    }
    if (module === "diff") {
      const request = record(value?.["value"]);
      const path = request?.["path"];
      return projectDiff(this.#ctx.cwd, typeof path === "string" ? path : undefined);
    }
    if (module === "terminal") {
      if (!this.#ctx.isProjectTrusted())
        throw new Error("terminal access requires a trusted project");
      if (!matches(TerminalCommandSchema, value?.["value"]))
        throw new Error("invalid terminal command");
      const command = value["value"];
      if (command.op === "start") return this.#terminal.start(command.columns, command.rows);
      const ok =
        command.op === "write"
          ? this.#terminal.write(command.id, command.text)
          : command.op === "resize"
            ? this.#terminal.resize(command.id, command.columns, command.rows)
            : this.#terminal.stop(command.id);
      return { ok };
    }
    throw new CapabilityError("unknown-module", module, "", `unknown capability module: ${module}`);
  }

  #entryWindow(input: unknown): unknown {
    const values = record(input);
    const entries = this.#ctx.sessionManager.getEntries();
    const total = entries.length;
    const beforeValue = values?.["before"];
    const limitValue = values?.["limit"];
    const before = clampedInteger(
      typeof beforeValue === "number" ? String(beforeValue) : null,
      total,
      0,
      total,
    );
    const limit = clampedInteger(
      typeof limitValue === "number" ? String(limitValue) : null,
      ENTRY_WINDOW_SIZE,
      0,
      ENTRY_WINDOW_SIZE,
    );
    const start = Math.max(0, before - limit);
    return { entries: entries.slice(start, before), start, total };
  }

  #inputPath(input: unknown): string {
    const path = record(input)?.["path"];
    return typeof path === "string" ? path : "";
  }

  #invokeExtensionCommand(input: unknown, metadata: ExtensionCapabilityMetadata): unknown {
    const value = record(input);
    const name = value?.["name"];
    const args = value?.["args"];
    if (typeof name !== "string" || typeof args !== "string") {
      throw new Error("extension command name and args are required");
    }
    if (!metadata.commands.some((command) => command.name === name)) {
      throw new Error(`extension command is not enabled: ${name}`);
    }
    const suffix = args.trim();
    this.#api.sendUserMessage(`/${name}${suffix === "" ? "" : ` ${suffix}`}`);
    return { accepted: true, name };
  }

  #subscribePush(input: unknown, deviceId: string | undefined): unknown {
    if (!matches(PushSubscriptionSchema, input)) throw new Error("invalid push subscription");
    if (deviceId === undefined) throw new Error("device signature required");
    this.#push.subscribe({ deviceId, ...input });
    return { accepted: true };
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
      agents: this.#multiAgent.snapshots(),
      pendingDecisions: [...this.#pending.values()].map((pending) => pending.request),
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
      cwd: this.#ctx.cwd,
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
