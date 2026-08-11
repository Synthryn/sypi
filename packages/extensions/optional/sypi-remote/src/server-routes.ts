import type { IncomingMessage, ServerResponse } from "node:http";
import { applicationPath, json } from "./http.ts";
import { listFiles, projectDiff, readProjectFile, writeProjectFile } from "./files.ts";
import { failureMessageEndEvent } from "./message-failures.ts";
import {
  AgentCommandSchema,
  DecisionResponseSchema,
  FileWriteRequestSchema,
  ModelSelectionRequestSchema,
  matches,
  MessageRequestSchema,
  PushSubscriptionSchema,
  SessionSwitchRequestSchema,
  SettingsSchema,
  TerminalCommandSchema,
  parseJson,
} from "./protocol.ts";
import { exposeWithTailscale } from "./tailscale.ts";
import {
  clampedInteger,
  ENTRY_WINDOW_SIZE,
  record,
  type AuthenticatedRequest,
  type RemoteRouteHost,
} from "./server-types.ts";

export class RemoteRouteService {
  readonly #host: RemoteRouteHost;
  readonly #protocolVersion: string;

  constructor(host: RemoteRouteHost, protocolVersion: string) {
    this.#host = host;
    this.#protocolVersion = protocolVersion;
  }

  async handle(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    authenticated: AuthenticatedRequest,
  ): Promise<void> {
    const pathname = applicationPath(url.pathname);
    if (pathname === "/api/events" && request.method === "GET") {
      const after = Number(url.searchParams.get("after") ?? "0");
      this.#host.incrementInteractiveStreams();
      this.#host.refreshResponder();
      const close = this.#host.events.open(
        response,
        authenticated.deviceId,
        Number.isFinite(after) ? after : 0,
      );
      response.once("close", () => {
        close();
        this.#host.decrementInteractiveStreams();
        this.#host.refreshResponder();
        if (this.#host.interactiveStreams() === 0) this.#host.releasePending();
      });
      return;
    }
    if (pathname === "/api/snapshot" && request.method === "GET") {
      json(response, 200, await this.#host.snapshot());
      return;
    }
    if (
      (pathname === "/api/capabilities" || pathname === "/api/capability") &&
      request.method === "GET"
    ) {
      json(response, 200, this.#host.capabilities.manifest(this.#protocolVersion));
      return;
    }
    if (pathname.startsWith("/api/capabilities/") && request.method === "GET") {
      const module = pathname.slice("/api/capabilities/".length);
      const descriptor = this.#host.capabilities.module(module);
      if (descriptor === undefined) {
        json(response, 404, { error: `unknown capability module: ${module}` });
        return;
      }
      json(response, 200, descriptor);
      return;
    }
    const context = this.#host.context();
    if (pathname === "/api/models" && request.method === "GET") {
      json(response, 200, modelCatalog(context));
      return;
    }
    if (pathname === "/api/models/select" && request.method === "POST") {
      await this.selectModel(response, authenticated.body, context);
      return;
    }
    if (pathname === "/api/entries" && request.method === "GET") {
      const entries = context.sessionManager.getEntries();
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
      if (
        value.sessionId !== undefined &&
        value.sessionId !== context.sessionManager.getSessionId()
      ) {
        json(response, 409, { error: "session changed; refresh and retry" });
        return;
      }
      if (value.content.trim() === "" && (value.attachments?.length ?? 0) === 0) {
        json(response, 400, { error: "message text or an attachment is required" });
        return;
      }
      if (this.#host.hasIdempotency(value.idempotencyKey)) {
        json(response, 200, { accepted: true, duplicate: true });
        return;
      }
      this.#host.rememberIdempotency(value.idempotencyKey);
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
      try {
        const sessionId = context.sessionManager.getSessionId();
        const result = this.#host.api.sendUserMessage(
          imageAttachments.length === 0
            ? `${value.content}${textAttachments}`
            : [
                { type: "text" as const, text: `${value.content}${textAttachments}` },
                ...imageAttachments,
              ],
          value.deliverAs === undefined ? undefined : { deliverAs: value.deliverAs },
        );
        void Promise.resolve(result).catch((error: unknown) => {
          this.#host.events.publish(
            "message.ended",
            failureMessageEndEvent(error, Date.now(), sessionId),
          );
        });
      } catch (error: unknown) {
        this.#host.events.publish(
          "message.ended",
          failureMessageEndEvent(error, Date.now(), context.sessionManager.getSessionId()),
        );
      }
      json(response, 202, { accepted: true });
      return;
    }
    if (pathname === "/api/agents" && request.method === "POST") {
      const value = parseJson(authenticated.body);
      if (!matches(AgentCommandSchema, value)) {
        json(response, 400, { error: "invalid agent command" });
        return;
      }
      const provider = this.#host.multiAgent.provider(context.sessionManager.getSessionId());
      if (provider === undefined) {
        json(response, 409, { error: "multi-agent manager is not active" });
        return;
      }
      const result = await provider.command(value);
      json(
        response,
        result.ok ? 200 : 409,
        result.ok ? result : { ...result, error: result["reason"] },
      );
      return;
    }
    if (pathname === "/api/decisions" && request.method === "POST") {
      const value = parseJson(authenticated.body);
      if (!matches(DecisionResponseSchema, value)) {
        json(response, 400, { error: "invalid decision response" });
        return;
      }
      const pending = this.#host.pending.get(value.requestId);
      if (pending === undefined) {
        json(response, 409, { error: "decision is no longer pending" });
        return;
      }
      clearTimeout(pending.timeout);
      this.#host.pending.delete(value.requestId);
      pending.resolve(value);
      this.#host.events.publish("decision.resolved", { requestId: value.requestId });
      json(response, 200, { accepted: true });
      return;
    }
    if (pathname === "/api/sessions/new" && request.method === "POST") {
      let sessionId = context.sessionManager.getSessionId();
      const result = await context.newSession({
        withSession: async (next) => {
          sessionId = next.sessionManager.getSessionId();
          this.#host.bind(next);
        },
      });
      json(response, result.cancelled ? 409 : 201, {
        ...result,
        sessionId,
      });
      return;
    }
    if (pathname === "/api/sessions/switch" && request.method === "POST") {
      let value: unknown;
      try {
        value = parseJson(authenticated.body);
      } catch {
        json(response, 400, { error: "invalid session switch" });
        return;
      }
      if (!matches(SessionSwitchRequestSchema, value)) {
        json(response, 400, { error: "session path is required" });
        return;
      }
      if (
        value.sessionId !== undefined &&
        value.sessionId !== context.sessionManager.getSessionId()
      ) {
        json(response, 409, { error: "session changed; refresh and retry" });
        return;
      }
      const path = value.path;
      const sessions = await this.#host.listManagedSessions();
      if (!sessions.some((session) => session.path === path)) {
        json(response, 404, { error: "session is not in this project" });
        return;
      }
      let sessionId = context.sessionManager.getSessionId();
      const result = await context.switchSession(path, {
        withSession: async (next) => {
          sessionId = next.sessionManager.getSessionId();
          this.#host.bind(next);
        },
      });
      json(response, result.cancelled ? 409 : 200, {
        ...result,
        sessionId,
      });
      return;
    }
    if (pathname === "/api/files" && request.method === "GET") {
      json(response, 200, {
        files: listFiles(context.cwd, url.searchParams.get("path") ?? ""),
      });
      return;
    }
    if (pathname === "/api/file" && request.method === "GET") {
      const path = url.searchParams.get("path");
      if (path === null) {
        json(response, 400, { error: "file path is required" });
        return;
      }
      json(response, 200, readProjectFile(context.cwd, path));
      return;
    }
    if (pathname === "/api/file" && request.method === "PUT") {
      if (!context.isProjectTrusted()) {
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
          context.cwd,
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
        diff: await projectDiff(context.cwd, url.searchParams.get("path") ?? undefined),
      });
      return;
    }
    if (pathname === "/api/terminal" && request.method === "POST") {
      if (!context.isProjectTrusted()) {
        json(response, 403, { error: "terminal access requires a trusted project" });
        return;
      }
      const value = parseJson(authenticated.body);
      if (!matches(TerminalCommandSchema, value)) {
        json(response, 400, { error: "invalid terminal command" });
        return;
      }
      if (value.op === "start") {
        json(response, 201, await this.#host.terminal.start(value.columns, value.rows));
        return;
      }
      const ok =
        value.op === "write"
          ? this.#host.terminal.write(value.id, value.text)
          : value.op === "resize"
            ? this.#host.terminal.resize(value.id, value.columns, value.rows)
            : this.#host.terminal.stop(value.id);
      json(response, ok ? 200 : 404, { ok });
      return;
    }
    if (pathname === "/api/push" && request.method === "POST") {
      const value = parseJson(authenticated.body);
      if (!matches(PushSubscriptionSchema, value)) {
        json(response, 400, { error: "invalid push subscription" });
        return;
      }
      this.#host.push.subscribe({ deviceId: authenticated.deviceId, ...value });
      json(response, 201, { accepted: true });
      return;
    }
    if (pathname === "/api/push" && request.method === "DELETE") {
      const endpoint = record(parseJson(authenticated.body))?.["endpoint"];
      if (
        typeof endpoint !== "string" ||
        endpoint.length > 2_048 ||
        !endpoint.startsWith("https://")
      ) {
        json(response, 400, { error: "invalid push endpoint" });
        return;
      }
      this.#host.push.unsubscribe(endpoint, authenticated.deviceId);
      json(response, 200, { revoked: true });
      return;
    }
    if (pathname === "/api/settings" && request.method === "PUT") {
      const value = parseJson(authenticated.body);
      if (!matches(SettingsSchema, value)) {
        json(response, 400, { error: "invalid settings" });
        return;
      }
      const previous = this.#host.store.settings();
      this.#host.store.saveSettings(value);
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
      this.#host.push.revokeDevice(id);
      this.#host.verifier.dropDevice(id);
      this.#host.events.closeDevice(id);
      json(response, 200, { revoked: id });
      return;
    }
    json(response, 404, { error: "route not found" });
  }

  private async selectModel(
    response: ServerResponse,
    body: Uint8Array,
    context: ReturnType<RemoteRouteHost["context"]>,
  ): Promise<void> {
    let value: unknown;
    try {
      value = parseJson(body);
    } catch {
      json(response, 400, { error: "invalid model selection" });
      return;
    }
    if (!matches(ModelSelectionRequestSchema, value)) {
      json(response, 400, { error: "invalid model selection" });
      return;
    }
    if (value.sessionId !== context.sessionManager.getSessionId()) {
      json(response, 409, { error: "session changed; refresh models and retry" });
      return;
    }
    const candidate = context.modelRegistry
      .getAvailable()
      .find((model) => model.provider === value.provider && model.id === value.id);
    if (
      candidate === undefined ||
      !context.modelRegistry.getProviderAuthStatus(value.provider).configured
    ) {
      json(response, 409, { error: "model is not configured on host" });
      return;
    }
    try {
      if (!(await this.#host.api.setModel(candidate))) {
        json(response, 409, { error: "model is not available on host" });
        return;
      }
    } catch {
      json(response, 409, { error: "model is not available on host" });
      return;
    }
    json(response, 200, {
      sessionId: value.sessionId,
      active: { provider: candidate.provider, id: candidate.id },
    });
  }
}

type RemoteModel = NonNullable<ReturnType<RemoteRouteHost["context"]>["model"]>;

interface RemoteModelSummary {
  readonly id: string;
  readonly name: string;
  readonly input: readonly string[];
}

function modelCatalog(context: ReturnType<RemoteRouteHost["context"]>): Record<string, unknown> {
  const allModels = context.modelRegistry.getAll();
  const configured = new Set(
    allModels
      .map((model) => model.provider)
      .filter((provider) => context.modelRegistry.getProviderAuthStatus(provider).configured),
  );
  const available = new Set(context.modelRegistry.getAvailable().map(modelKey));
  const providers = [...new Set(allModels.map((model) => model.provider))]
    .toSorted((left, right) => left.localeCompare(right))
    .map((provider) => {
      const models = allModels
        .filter((model) => model.provider === provider)
        .map((model) => ({ ...remoteModel(model), available: available.has(modelKey(model)) }))
        .toSorted((left, right) => left.id.localeCompare(right.id));
      const providerConfigured = configured.has(provider);
      const providerAvailable = models.some((model) => model.available);
      return {
        id: provider,
        name: context.modelRegistry.getProviderDisplayName(provider),
        configured: providerConfigured,
        available: providerAvailable,
        reason: !providerConfigured
          ? "configure on host"
          : providerAvailable
            ? "available"
            : "unavailable on host",
        models,
      };
    });
  const active = context.model;
  return {
    sessionId: context.sessionManager.getSessionId(),
    active: active === undefined ? undefined : { provider: active.provider, id: active.id },
    providers,
  };
}

function remoteModel(model: RemoteModel): RemoteModelSummary {
  return {
    id: model.id,
    name: model.name,
    input: [...model.input],
  };
}

function modelKey(model: Pick<RemoteModel, "provider" | "id">): string {
  return `${model.provider}\u0000${model.id}`;
}
