import type { ServerResponse } from "node:http";
import { json, parseRequestJson } from "./http.ts";
import {
  DecisionResponseSchema,
  matches,
  SessionCommandSchema,
  SessionSwitchRequestSchema,
  parseJson,
  type SessionCommand,
} from "./protocol.ts";
import { compactSession, isThinkingLevel, sessionState } from "./server-route-models.ts";
import { record, type AuthenticatedRequest, type RemoteRouteHost } from "./server-types.ts";

type RemoteContext = ReturnType<RemoteRouteHost["context"]>;

export async function handleSessionRoutes(
  host: RemoteRouteHost,
  response: ServerResponse,
  method: string | undefined,
  pathname: string,
  authenticated: AuthenticatedRequest,
  context: RemoteContext,
): Promise<boolean> {
  const commandMatch = /^\/api\/sessions\/([^/]+)\/commands$/u.exec(pathname);
  if (commandMatch !== null && method === "POST") {
    const encodedSessionId = commandMatch[1];
    if (encodedSessionId === undefined) {
      json(response, 400, { error: "session id is required" });
      return true;
    }
    const sessionId = decodeURIComponent(encodedSessionId);
    if (sessionId !== context.sessionManager.getSessionId()) {
      json(response, 409, { error: "session changed; refresh and retry" });
      return true;
    }
    const parsed = parseRequestJson(authenticated.body, response, "invalid session command");
    if (parsed === undefined) return true;
    const value = record(parsed);
    if (value === undefined) {
      json(response, 400, { error: "invalid session command" });
      return true;
    }
    const type = value["type"];
    if (typeof type !== "string") {
      json(response, 400, { error: "session command type is required" });
      return true;
    }
    if (type === "extension_ui_response" && typeof value["id"] === "string") {
      const pending = host.pending.get(value["id"]);
      if (pending === undefined) {
        json(response, 409, { error: "decision is no longer pending" });
        return true;
      }
      const cancelled = value["cancelled"] === true;
      const confirmed = value["confirmed"] === true;
      const responseValue =
        typeof value["value"] === "string"
          ? value["value"]
          : pending.request.kind === "permission"
            ? cancelled || !confirmed
              ? "deny"
              : "allow"
            : pending.request.kind === "confirm"
              ? cancelled || !confirmed
                ? "no"
                : "yes"
              : "";
      clearTimeout(pending.timeout);
      host.pending.delete(value["id"]);
      pending.resolve({ requestId: value["id"], value: responseValue });
      host.events.publish("decision.resolved", {
        requestId: value["id"],
        ...(pending.request.sessionId === undefined
          ? {}
          : { sessionId: pending.request.sessionId }),
      });
      json(response, 200, { accepted: true });
      return true;
    }
    if (type === "set_session_name" && typeof value["name"] === "string") {
      const name = value["name"].trim();
      if (name === "") {
        json(response, 400, { error: "session name is required" });
        return true;
      }
      host.api.setSessionName(name);
      json(response, 200, { name });
      return true;
    }
    if (
      (type === "set_thinking_level" ||
        type === "compact" ||
        type === "abort" ||
        type === "get_commands" ||
        type === "get_state" ||
        type === "get_entries" ||
        type === "get_session_stats") &&
      !matches(SessionCommandSchema, value)
    ) {
      json(response, 400, { error: `unsupported session command: ${type}` });
      return true;
    }
    if (
      (type === "set_thinking_level" ||
        type === "compact" ||
        type === "abort" ||
        type === "get_commands" ||
        type === "get_state" ||
        type === "get_entries" ||
        type === "get_session_stats") &&
      typeof value["sessionId"] === "string" &&
      value["sessionId"] !== context.sessionManager.getSessionId()
    ) {
      json(response, 409, { error: "session changed; refresh and retry" });
      return true;
    }
    if (type === "set_thinking_level" && isThinkingLevel(value["level"])) {
      host.api.setThinkingLevel(value["level"]);
      json(response, 200, {
        type: "response",
        command: "set_thinking_level",
        success: true,
        sessionId: context.sessionManager.getSessionId(),
        thinkingLevel: context.thinkingLevel ?? value["level"],
      });
      return true;
    }
    if (type === "compact") {
      const command = value as SessionCommand & { type: "compact" };
      try {
        const result = await compactSession(
          context,
          command.customInstructions,
          context.sessionManager.getSessionId(),
        );
        json(response, 200, result);
      } catch (error: unknown) {
        json(response, 409, { error: error instanceof Error ? error.message : String(error) });
      }
      return true;
    }
    if (type === "abort") {
      context.abort();
      json(response, 200, {
        type: "response",
        command: "abort",
        success: true,
        sessionId: context.sessionManager.getSessionId(),
      });
      return true;
    }
    if (type === "get_commands") {
      json(response, 200, {
        type: "get_commands",
        sessionId: context.sessionManager.getSessionId(),
        commands: host.api.getCommands(),
      });
      return true;
    }
    if (type === "get_state") {
      json(response, 200, { type: "get_state", ...sessionState(context) });
      return true;
    }
    if (type === "get_entries") {
      json(response, 200, {
        type: "get_entries",
        sessionId: context.sessionManager.getSessionId(),
        entries: context.sessionManager.getEntries(),
        leafId: context.sessionManager.getLeafId(),
      });
      return true;
    }
    if (type === "get_session_stats") {
      json(response, 200, {
        type: "get_session_stats",
        sessionId: context.sessionManager.getSessionId(),
        messageCount: context.sessionManager.getEntries().length,
        contextUsage: context.getContextUsage(),
      });
      return true;
    }
    json(response, 400, { error: `unsupported session command: ${type}` });
    return true;
  }
  if (pathname === "/api/decisions" && method === "POST") {
    const value = parseRequestJson(authenticated.body, response, "invalid decision response");
    if (value === undefined) return true;
    if (!matches(DecisionResponseSchema, value)) {
      json(response, 400, { error: "invalid decision response" });
      return true;
    }
    const pending = host.pending.get(value.requestId);
    if (pending === undefined) {
      json(response, 409, { error: "decision is no longer pending" });
      return true;
    }
    clearTimeout(pending.timeout);
    host.pending.delete(value.requestId);
    pending.resolve(value);
    host.events.publish("decision.resolved", {
      requestId: value.requestId,
      ...(pending.request.sessionId === undefined ? {} : { sessionId: pending.request.sessionId }),
    });
    json(response, 200, { accepted: true });
    return true;
  }
  if (pathname === "/api/sessions/new" && method === "POST") {
    let sessionId = context.sessionManager.getSessionId();
    const result = await context.newSession({
      withSession: async (next) => {
        sessionId = next.sessionManager.getSessionId();
        host.bind(next);
      },
    });
    json(response, result.cancelled ? 409 : 201, {
      ...result,
      sessionId,
    });
    return true;
  }
  if (pathname === "/api/sessions/switch" && method === "POST") {
    let value: unknown;
    try {
      value = parseJson(authenticated.body);
    } catch {
      json(response, 400, { error: "invalid session switch" });
      return true;
    }
    if (!matches(SessionSwitchRequestSchema, value)) {
      json(response, 400, { error: "session path is required" });
      return true;
    }
    if (
      value.sessionId !== undefined &&
      value.sessionId !== context.sessionManager.getSessionId()
    ) {
      json(response, 409, { error: "session changed; refresh and retry" });
      return true;
    }
    const path = value.path;
    const sessions = await host.listManagedSessions();
    if (!sessions.some((session) => session.path === path)) {
      json(response, 404, { error: "session is not in this project" });
      return true;
    }
    let sessionId = context.sessionManager.getSessionId();
    const result = await context.switchSession(path, {
      withSession: async (next) => {
        sessionId = next.sessionManager.getSessionId();
        host.bind(next);
      },
    });
    json(response, result.cancelled ? 409 : 200, {
      ...result,
      sessionId,
    });
    return true;
  }
  return false;
}
