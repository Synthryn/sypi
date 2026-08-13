import type { ServerResponse } from "node:http";
import { resolve } from "node:path";
import { json } from "./http.ts";
import { ModelSelectionRequestSchema, matches, parseJson } from "./protocol.ts";
import {
  MAX_INTERACTIVE_STREAMS,
  type AuthenticatedRequest,
  type RemoteRouteHost,
} from "./server-types.ts";

export function handleWorkspaceReadRoute(
  host: RemoteRouteHost,
  response: ServerResponse,
  context: ReturnType<RemoteRouteHost["context"]>,
  pathname: string,
  method: string | undefined,
): boolean {
  if (pathname === "/api/todos" && method === "GET") {
    json(response, 200, host.store.todos(resolve(context.cwd)));
    return true;
  }
  if (pathname === "/api/explorer" && method === "POST") {
    json(response, 200, { opened: false, cwd: resolve(context.cwd) });
    return true;
  }
  if (
    (pathname === "/api/quotas" && method === "GET") ||
    (pathname === "/api/quotas/refresh" && method === "POST")
  ) {
    json(response, 200, emptyQuotaSnapshot());
    return true;
  }
  return false;
}

export function openEventStream(
  host: RemoteRouteHost,
  response: ServerResponse,
  url: URL,
  authenticated: AuthenticatedRequest,
): void {
  if (host.interactiveStreams() >= MAX_INTERACTIVE_STREAMS) {
    json(response, 429, { error: "event stream capacity reached; close another stream and retry" });
    return;
  }
  const after = Number(url.searchParams.get("after") ?? "0");
  host.incrementInteractiveStreams();
  host.refreshResponder();
  const close = host.events.open(
    response,
    authenticated.deviceId,
    Number.isFinite(after) ? after : 0,
  );
  response.once("close", () => {
    close();
    host.decrementInteractiveStreams();
    host.refreshResponder();
    if (host.interactiveStreams() === 0) host.releasePending();
  });
}

export async function selectModel(
  host: RemoteRouteHost,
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
    if (!(await host.api.setModel(candidate))) {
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

export async function compactSession(
  context: ReturnType<RemoteRouteHost["context"]>,
  customInstructions: string | undefined,
  sessionId: string,
): Promise<Record<string, unknown>> {
  return new Promise<Record<string, unknown>>((resolvePromise, rejectPromise) => {
    context.compact({
      ...(customInstructions === undefined ? {} : { customInstructions }),
      onComplete: (result) =>
        resolvePromise({
          type: "compact",
          command: "compact",
          success: true,
          sessionId,
          result,
        }),
      onError: rejectPromise,
    });
  });
}

type RemoteModel = NonNullable<ReturnType<RemoteRouteHost["context"]>["model"]>;

interface RemoteModelSummary {
  readonly id: string;
  readonly name: string;
  readonly input: readonly string[];
  readonly reasoning?: boolean;
  readonly thinkingLevelMap?: Readonly<Record<string, string | null>>;
}

export function modelCatalog(
  context: ReturnType<RemoteRouteHost["context"]>,
): Record<string, unknown> {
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
    ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
    ...(model.thinkingLevelMap === undefined
      ? {}
      : { thinkingLevelMap: { ...model.thinkingLevelMap } }),
  };
}

export function sessionState(
  context: ReturnType<RemoteRouteHost["context"]>,
): Record<string, unknown> {
  return {
    sessionId: context.sessionManager.getSessionId(),
    cwd: resolve(context.cwd),
    model:
      context.model === undefined
        ? undefined
        : { provider: context.model.provider, id: context.model.id },
    thinkingLevel: context.thinkingLevel,
    usage: context.getContextUsage(),
  };
}

export function emptyQuotaSnapshot(): Record<string, unknown> {
  return {
    openai: { data: [], stale: true },
    copilot: { data: [], stale: true },
    refreshing: false,
    sessionRequired: true,
  };
}

function modelKey(model: Pick<RemoteModel, "provider" | "id">): string {
  return `${model.provider}\u0000${model.id}`;
}

const thinkingLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type RemoteThinkingLevel = (typeof thinkingLevels)[number];

export function isThinkingLevel(value: unknown): value is RemoteThinkingLevel {
  return typeof value === "string" && thinkingLevels.includes(value as RemoteThinkingLevel);
}
