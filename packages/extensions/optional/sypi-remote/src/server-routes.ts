import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { applicationPath, json, parseRequestJson } from "./http.ts";
import {
  listFiles,
  projectDiff,
  readProjectFile,
  SensitiveFileReadError,
  writeProjectFile,
} from "./files.ts";
import { failureMessageEndEvent } from "./message-failures.ts";
import {
  AgentCommandRequestSchema,
  FileWriteRequestSchema,
  matches,
  MessageRequestSchema,
  PushSubscriptionSchema,
  TerminalCommandSchema,
  TodoUpdateRequestSchema,
  parseJson,
} from "./protocol.ts";
import {
  handleWorkspaceReadRoute,
  modelCatalog,
  openEventStream,
  selectModel,
} from "./server-route-models.ts";
import { handleSessionRoutes } from "./server-route-sessions.ts";
import { handleSettingsRoute } from "./server-route-settings.ts";
import { canAdministerRemote } from "./store.ts";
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
      openEventStream(this.#host, response, url, authenticated);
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
      await selectModel(this.#host, response, authenticated.body, context);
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
    if (handleWorkspaceReadRoute(this.#host, response, context, pathname, request.method)) return;
    if (pathname === "/api/todos" && request.method === "PUT") {
      let value: unknown;
      try {
        value = parseJson(authenticated.body);
      } catch {
        json(response, 400, { error: "invalid workspace todo list" });
        return;
      }
      if (!matches(TodoUpdateRequestSchema, value)) {
        json(response, 400, { error: "invalid workspace todo list" });
        return;
      }
      if (resolve(value.cwd) !== resolve(context.cwd)) {
        json(response, 409, { error: "workspace changed; refresh and retry" });
        return;
      }
      try {
        this.#host.store.saveTodos(resolve(context.cwd), value.todos);
      } catch (error: unknown) {
        json(response, 400, {
          error: error instanceof Error ? error.message : "invalid workspace todo list",
        });
        return;
      }
      json(response, 200, this.#host.store.todos(resolve(context.cwd)));
      return;
    }
    if (pathname === "/api/messages" && request.method === "POST") {
      const value = parseRequestJson(authenticated.body, response, "invalid message");
      if (value === undefined) return;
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
        const prompt =
          context.prompt ??
          (async (text, options) => {
            const content =
              options?.images === undefined || options.images.length === 0
                ? text
                : [{ type: "text" as const, text }, ...options.images];
            if (options?.deliverAs === undefined) {
              return Promise.resolve(this.#host.api.sendUserMessage(content));
            } else {
              return Promise.resolve(
                this.#host.api.sendUserMessage(content, { deliverAs: options.deliverAs }),
              );
            }
          });
        const content = `${value.content}${textAttachments}`;
        const result =
          imageAttachments.length === 0
            ? prompt(content, {
                ...(value.deliverAs === undefined ? {} : { deliverAs: value.deliverAs }),
                ...(imageAttachments.length === 0 ? {} : { images: imageAttachments }),
              })
            : prompt(content, {
                ...(value.deliverAs === undefined ? {} : { deliverAs: value.deliverAs }),
                images: imageAttachments,
              });
        void Promise.resolve(result).catch((error: unknown) => {
          this.#host.forgetIdempotency?.(value.idempotencyKey);
          this.#host.events.publish(
            "message.ended",
            failureMessageEndEvent(error, Date.now(), sessionId),
          );
        });
      } catch (error: unknown) {
        this.#host.forgetIdempotency?.(value.idempotencyKey);
        this.#host.events.publish(
          "message.ended",
          failureMessageEndEvent(error, Date.now(), context.sessionManager.getSessionId()),
        );
      }
      json(response, 202, { accepted: true });
      return;
    }
    if (
      await handleSessionRoutes(
        this.#host,
        response,
        request.method,
        pathname,
        authenticated,
        context,
      )
    ) {
      return;
    }
    if (pathname === "/api/agents" && request.method === "POST") {
      const value = parseRequestJson(authenticated.body, response, "invalid agent command");
      if (value === undefined) return;
      if (!matches(AgentCommandRequestSchema, value)) {
        json(response, 400, { error: "invalid agent command" });
        return;
      }
      if (
        value.sessionId !== undefined &&
        value.sessionId !== context.sessionManager.getSessionId()
      ) {
        json(response, 409, { error: "session changed; refresh and retry" });
        return;
      }
      const provider = this.#host.multiAgent.provider(context.sessionManager.getSessionId());
      if (provider === undefined) {
        json(response, 409, { error: "multi-agent manager is not active" });
        return;
      }
      const command = { ...value };
      delete command.sessionId;
      const result = await provider.command(command);
      json(
        response,
        result.ok ? 200 : 409,
        result.ok ? result : { ...result, error: result["reason"] },
      );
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
      const device = this.#host.store
        .devices()
        .find((candidate) => candidate.id === authenticated.deviceId);
      const acknowledgeSensitive =
        canAdministerRemote(device) && url.searchParams.get("acknowledgeSensitive") === "true";
      try {
        json(response, 200, readProjectFile(context.cwd, path, acknowledgeSensitive));
      } catch (error: unknown) {
        if (!(error instanceof SensitiveFileReadError)) throw error;
        json(response, 403, { error: error.message });
      }
      return;
    }
    if (pathname === "/api/file" && request.method === "PUT") {
      if (!context.isProjectTrusted()) {
        json(response, 403, { error: "file writes require a trusted project" });
        return;
      }
      const value = parseRequestJson(authenticated.body, response, "invalid file write");
      if (value === undefined) return;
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
      const value = parseRequestJson(authenticated.body, response, "invalid terminal command");
      if (value === undefined) return;
      if (!matches(TerminalCommandSchema, value)) {
        json(response, 400, { error: "invalid terminal command" });
        return;
      }
      if (value.op === "start") {
        const terminal = await this.#host.terminal.start(value.columns, value.rows);
        if (terminal === undefined) {
          json(response, 429, {
            error: "remote terminal capacity reached; stop another terminal and retry",
          });
          return;
        }
        json(response, 201, terminal);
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
      const value = parseRequestJson(authenticated.body, response, "invalid push subscription");
      if (value === undefined) return;
      if (!matches(PushSubscriptionSchema, value)) {
        json(response, 400, { error: "invalid push subscription" });
        return;
      }
      this.#host.push.subscribe({ deviceId: authenticated.deviceId, ...value });
      json(response, 201, { accepted: true });
      return;
    }
    if (pathname === "/api/push" && request.method === "DELETE") {
      const value = parseRequestJson(authenticated.body, response, "invalid push endpoint");
      if (value === undefined) return;
      const endpoint = record(value)?.["endpoint"];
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
      handleSettingsRoute(this.#host, response, authenticated.body, authenticated.deviceId);
      return;
    }
    if (pathname.startsWith("/api/devices/") && request.method === "DELETE") {
      const id = decodeURIComponent(pathname.slice("/api/devices/".length));
      const device = this.#host.store
        .devices()
        .find((candidate) => candidate.id === authenticated.deviceId);
      if (id !== authenticated.deviceId && !canAdministerRemote(device)) {
        json(response, 403, { error: "remote: owner or admin required" });
        return;
      }
      this.#host.push.revokeDevice(id);
      this.#host.verifier.dropDevice(id);
      this.#host.events.closeDevice(id);
      json(response, 200, { revoked: id });
      return;
    }
    json(response, 404, { error: "route not found" });
  }
}
