import { isRecord, parseJsonObject } from "../../../../protocol/src/value-guards.ts";
import { createHash } from "node:crypto";
import { parseOAuthToken, type CodeLogin } from "../_shared/browser-login.ts";
import { defineChatProvider } from "../_shared/chat-provider.ts";
import { errorResponse, startChatStream, type ChatEvent } from "../_shared/chat-sse.ts";
import {
  NO_REDIRECT,
  bodyText,
  refuseDestination,
  type HostContext,
  type HostRequest,
  type HostTransport,
} from "../_shared/host-transport.ts";
import {
  GOAL_HARD_BYTES,
  GOAL_SOFT_BYTES,
  actionOf,
  actionResponse,
  apiUrl,
  approvalRequest,
  checkpointOf,
  createBody,
  directAccessBody,
  failureOf,
  goalOverflowMessage,
  mcpTools,
  parseDirectAccess,
  parseFrame,
  renderConversation,
  settingsBody,
  socketHeaders,
  socketUrl,
  startRequest,
  statusOf,
  stopBody,
  type StartRequest,
} from "./workflow.ts";

const PLACEHOLDER = "https://gitlab-duo-agent.invalid/v1/chat/completions";
const HOST =
  /^(?=.{1,253}$)[a-z0-9][a-z0-9-]{0,62}(?:\.[a-z0-9][a-z0-9-]{0,62})*(?::[0-9]{1,5})?$/u;
const MAX_APPROVALS = 12;
const PAUSED_MS = 10 * 60_000;
const DIRECT_ACCESS_MS = 25 * 60_000;
const DEFAULT_MODEL = "default";

/**
 * Browser sign-in through GitLab's own editor-extension application: its redirect is a custom
 * scheme, so the person pastes the address the browser tried to open. A personal access token
 * (GITLAB_TOKEN) works through the key route.
 */
export const gitlabDuoAgentLogin: CodeLogin = {
  mode: "code",
  authorizeUrl: "https://gitlab.com/oauth/authorize",
  tokenUrl: "https://gitlab.com/oauth/token",
  clientId: "36f2a70cddeb5a0889d4fd8295c241b7e9848e89cf9e599d0eed2d8e5350fbf5",
  redirect: "vscode://gitlab.gitlab-workflow/authentication",
  listen: false,
  scopes: ["api"],
  pkce: true,
  state: "random",
  tokenBody: "form",
  parseToken: parseOAuthToken,
  refreshes: true,
  refreshRedirect: true,
};

/** What a socket needs: the subset of the WebSocket API used, so a test can stand one in. */
export interface AgentSocket {
  send(data: string): void;
  close(code?: number): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: "error", listener: () => void): void;
  addEventListener(type: "close", listener: (event: { readonly code: number }) => void): void;
  addEventListener(type: "open", listener: () => void): void;
}
export type SocketFactory = (url: string, headers: Record<string, string>) => AgentSocket;

/** Node's WebSocket takes request headers in place of the protocols list. */
const nodeSocket: SocketFactory = (url, headers) =>
  new WebSocket(url, { headers } as unknown as string[]) as unknown as AgentSocket;

type Frame = Record<string, unknown>;

/** One workflow's socket as an ordered stream of frames, ending in a close or an error. */
class Connection {
  private readonly frames: Frame[] = [];
  private wake: (() => void) | undefined;
  private ended: Error | "closed" | undefined;
  private opened = false;
  private readonly ready: {
    promise: Promise<void>;
    resolve: () => void;
    reject: (reason: Error) => void;
  };
  private readonly socket: AgentSocket;

  constructor(socket: AgentSocket) {
    this.socket = socket;
    const gate = {} as typeof this.ready;
    gate.promise = new Promise<void>((resolve, reject) => {
      gate.resolve = resolve;
      gate.reject = reject;
    });
    this.ready = gate;
    socket.addEventListener("open", () => {
      this.opened = true;
      this.ready.resolve();
    });
    socket.addEventListener("message", (event) => {
      const frame = parseFrame(event.data);
      if (frame === undefined) return;
      this.frames.push(frame);
      this.wake?.();
    });
    socket.addEventListener("error", () =>
      this.end(
        new Error(this.opened ? "GitLab Duo socket failed" : "GitLab Duo socket did not open"),
      ),
    );
    socket.addEventListener("close", (event) =>
      this.end(
        event.code === 1000 || event.code === 1005
          ? "closed"
          : new Error(`GitLab Duo socket closed (code ${event.code})`),
      ),
    );
    this.ready.promise.catch(() => undefined);
  }

  private end(reason: Error | "closed"): void {
    this.ended ??= reason;
    if (!this.opened)
      this.ready.reject(
        reason === "closed" ? new Error("GitLab Duo socket closed before opening") : reason,
      );
    this.wake?.();
  }

  opening(): Promise<void> {
    return this.ready.promise;
  }

  send(value: unknown): void {
    this.socket.send(JSON.stringify(value));
  }

  close(): void {
    this.ended ??= "closed";
    this.socket.close(1000);
  }

  /** The next frame, or undefined once the socket is closed; an error close throws. */
  async next(signal: AbortSignal): Promise<Frame | undefined> {
    for (;;) {
      const frame = this.frames.shift();
      if (frame !== undefined) return frame;
      if (this.ended instanceof Error) throw this.ended;
      if (this.ended === "closed") return undefined;
      if (signal.aborted) throw signal.reason;
      await new Promise<void>((resolve) => {
        const done = () => {
          this.wake = undefined;
          signal.removeEventListener("abort", done);
          resolve();
        };
        this.wake = done;
        signal.addEventListener("abort", done, { once: true });
      });
    }
  }
}

/** A workflow paused on a tool call the host is running. */
interface Paused {
  readonly connection: Connection;
  readonly start: StartRequest;
  readonly workflowId: string;
  readonly goalBytes: number;
  readonly emitted: Map<string, string>;
  approvals: number;
  readonly stop: () => void;
  timer: ReturnType<typeof setTimeout> | undefined;
}

class WorkflowError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

interface Access {
  readonly token: string;
  readonly service?: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly expiresAt: number;
}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function rest(
  context: HostContext,
  url: string,
  method: string,
  body: unknown,
  signal: AbortSignal | null | undefined,
): Promise<Response> {
  return context.fetcher(url, {
    ...NO_REDIRECT,
    method,
    headers: { authorization: `Bearer ${context.token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: signal ?? null,
  });
}

async function readIds(response: Response): Promise<string | undefined> {
  const json: unknown = await response.json().catch(() => undefined);
  if (!isRecord(json)) return undefined;
  const id = json["id"] ?? json["workflow_id"] ?? json["workflowId"];
  return typeof id === "string" || typeof id === "number" ? String(id) : undefined;
}

function statusError(what: string, response: Response): WorkflowError {
  return new WorkflowError(
    `GitLab Duo ${what} failed (status ${response.status})`,
    response.status,
  );
}

/** Creates the transport; `sockets` and `limits` are seams for tests. */
export function createGitlabDuoAgentTransport(sockets: SocketFactory = nodeSocket): HostTransport {
  const paused = new Map<string, Paused>();
  const access = new Map<string, Access>();
  const enabled = new Set<string>();

  const park = (run: Paused, ids: readonly string[]): void => {
    clearTimeout(run.timer);
    run.timer = setTimeout(() => {
      for (const id of ids) paused.delete(id);
      run.connection.close();
      run.stop();
    }, PAUSED_MS);
    run.timer.unref();
    for (const id of ids) paused.set(id, run);
  };

  async function accessFor(
    context: HostContext,
    host: string,
    namespace: string,
    signal: AbortSignal | null | undefined,
  ): Promise<Access> {
    const key = digest(`${host}\n${namespace}\n${context.token}`);
    const cached = access.get(key);
    if (cached !== undefined && cached.expiresAt > context.now()) return cached;
    const response = await rest(
      context,
      apiUrl(host, "/api/v4/ai/duo_workflows/direct_access"),
      "POST",
      directAccessBody(namespace),
      signal,
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw statusError("direct access", response);
    }
    const parsed = parseDirectAccess(await response.json().catch(() => undefined));
    if (parsed === undefined)
      throw new WorkflowError("GitLab Duo direct access answered without credentials", 502);
    context.protect(parsed.token);
    const value: Access = { ...parsed, expiresAt: context.now() + DIRECT_ACCESS_MS };
    access.set(key, value);
    return value;
  }

  async function stopWorkflow(context: HostContext, host: string, id: string): Promise<void> {
    await rest(
      context,
      apiUrl(host, `/api/v4/ai/duo_workflows/workflows/${encodeURIComponent(id)}`),
      "PATCH",
      stopBody(),
      AbortSignal.timeout(10_000),
    )
      .then((response) => response.body?.cancel())
      .catch(() => undefined);
  }

  async function begin(
    body: Record<string, unknown>,
    request: HostRequest,
    context: HostContext,
  ): Promise<Paused> {
    const host = context.settings["host"] ?? "";
    const namespace = context.settings["namespace"] ?? "";
    const model =
      typeof body["model"] === "string" && body["model"] !== DEFAULT_MODEL ? body["model"] : "";
    const conversation = renderConversation(
      Array.isArray(body["messages"]) ? body["messages"] : [],
    );
    const goalBytes = Buffer.byteLength(conversation.goal, "utf8");
    if (goalBytes >= GOAL_HARD_BYTES) throw new WorkflowError(goalOverflowMessage(goalBytes), 400);
    const tools = mcpTools(Array.isArray(body["tools"]) ? body["tools"] : []);

    // Best effort and once per account: the flow needs the namespace's agent platform and MCP on.
    const enableKey = digest(`${host}\n${namespace}\n${context.token}`);
    if (!enabled.has(enableKey)) {
      const response = await rest(
        context,
        apiUrl(host, `/api/v4/groups/${encodeURIComponent(namespace)}`),
        "PUT",
        settingsBody(),
        request.signal,
      ).catch(() => undefined);
      await response?.body?.cancel();
      if (response !== undefined && response.status < 500) enabled.add(enableKey);
    }

    const direct = await accessFor(context, host, namespace, request.signal);
    const created = await rest(
      context,
      apiUrl(host, "/api/v4/ai/duo_workflows/workflows"),
      "POST",
      createBody(namespace),
      request.signal,
    );
    if (!created.ok) {
      await created.body?.cancel();
      throw statusError("workflow creation", created);
    }
    const workflowId = await readIds(created);
    if (workflowId === undefined)
      throw new WorkflowError("GitLab Duo workflow creation answered without an id", 502);

    const start = startRequest({ workflowId, namespaceId: namespace, model, conversation, tools });
    const url = socketUrl(
      direct.service === undefined
        ? { instance: host }
        : { instance: host, service: direct.service },
      { namespaceId: namespace, model },
    );
    const connection = new Connection(
      sockets(url, socketHeaders(direct.token, host, namespace, direct.headers)),
    );
    try {
      await connection.opening();
    } catch (error) {
      connection.close();
      throw error;
    }
    connection.send({ startRequest: start });
    return {
      connection,
      start,
      workflowId,
      goalBytes,
      emitted: new Map(),
      approvals: 0,
      stop: () => void stopWorkflow(context, host, workflowId),
      timer: undefined,
    };
  }

  /** The run a tool-result turn continues, with the results it answers. */
  function resume(
    messages: readonly unknown[],
  ): { run: Paused; answers: { id: string; text: string }[] } | undefined {
    const answers: { id: string; text: string }[] = [];
    let run: Paused | undefined;
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index];
      if (!isRecord(message) || message["role"] !== "tool") break;
      const id = message["tool_call_id"];
      const found = typeof id === "string" ? paused.get(id) : undefined;
      if (typeof id !== "string" || found === undefined) continue;
      run ??= found;
      if (found !== run) continue;
      const content = message["content"];
      const text =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content
                .map((part) =>
                  isRecord(part) && typeof part["text"] === "string" ? part["text"] : "",
                )
                .join("")
            : "";
      answers.unshift({ id, text });
    }
    return run === undefined ? undefined : { run, answers };
  }

  async function* events(run: Paused, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    let handed = 0;
    let used: number | undefined;
    try {
      for (;;) {
        const frame = await run.connection.next(signal);
        if (frame === undefined) return;
        const status = statusOf(frame);
        const action = actionOf(frame);
        if (action !== undefined) {
          yield {
            type: "tool",
            index: handed++,
            id: action.requestID,
            name: action.name,
            arguments: JSON.stringify(action.arguments),
          };
          park(run, [action.requestID]);
          return;
        }
        const checkpoint = checkpointOf(frame);
        if (checkpoint?.used !== undefined) used = checkpoint.used;
        for (const entry of checkpoint?.entries ?? []) {
          if (entry.kind === "boundary") continue;
          const before = run.emitted.get(entry.key) ?? "";
          const text = entry.content.startsWith(before)
            ? entry.content.slice(before.length)
            : entry.content;
          run.emitted.set(entry.key, entry.content);
          if (text !== "") yield { type: entry.kind === "thinking" ? "reasoning" : "text", text };
        }
        if (status === undefined) continue;
        const upper = status.toUpperCase();
        if (upper === "FINISHED" || upper === "COMPLETED") {
          if (used !== undefined) yield { type: "usage", input: used, output: 0 };
          return;
        }
        if (["FAILED", "ERROR", "STOPPED", "CANCELLED", "CANCELED"].includes(upper)) {
          throw new WorkflowError(failureOf(frame, status), 502);
        }
        if (/APPROVAL|INPUT_REQUIRED|PLAN_APPROVAL/u.test(upper)) {
          if (++run.approvals > MAX_APPROVALS)
            throw new WorkflowError("GitLab Duo workflow kept asking for approval", 502);
          run.connection.send({ startRequest: approvalRequest(run.start) });
        }
      }
    } catch (error) {
      // Past the soft budget a failed run most likely failed on size: let the host compact.
      if (
        run.goalBytes >= GOAL_SOFT_BYTES &&
        !(error instanceof WorkflowError && error.status === 400)
      )
        throw new WorkflowError(goalOverflowMessage(run.goalBytes), 400);
      throw error;
    } finally {
      if (![...paused.values()].includes(run)) {
        run.connection.close();
        run.stop();
      }
    }
  }

  return {
    label: "GitLab Duo Agent Platform",
    accepts: (url) => url === PLACEHOLDER,
    routeSettings: { host: HOST, namespace: /^[0-9]{1,20}$/u },
    async send(request: HostRequest, context: HostContext): Promise<Response> {
      if (request.url !== PLACEHOLDER) return refuseDestination("GitLab Duo Agent Platform");
      for (const [name, pattern] of Object.entries({ host: HOST, namespace: /^[0-9]{1,20}$/u }))
        if (!pattern.test(context.settings[name] ?? ""))
          throw new Error(`GitLab Duo Agent Platform needs a valid ${name} setting`);
      const body = parseJsonObject(bodyText(request.body), "GitLab Duo Agent request body");
      const model = typeof body["model"] === "string" ? body["model"] : DEFAULT_MODEL;
      const abort = new AbortController();
      const signal = request.signal
        ? AbortSignal.any([request.signal, abort.signal])
        : abort.signal;
      const classify = (error: unknown): Response | undefined =>
        error instanceof WorkflowError ? errorResponse(error.status, error.message) : undefined;
      try {
        const messages = Array.isArray(body["messages"]) ? body["messages"] : [];
        const resumed = resume(messages);
        let run: Paused;
        if (resumed === undefined) run = await begin(body, request, context);
        else {
          run = resumed.run;
          clearTimeout(run.timer);
          for (const { id, text } of resumed.answers) {
            paused.delete(id);
            run.connection.send(actionResponse(id, text, false));
          }
        }
        return await startChatStream(
          events(run, signal),
          { model, onCancel: () => abort.abort() },
          classify,
        );
      } catch (error) {
        abort.abort();
        const rejected = classify(error);
        if (rejected === undefined) throw error;
        return rejected;
      }
    },
  };
}

export const gitlabDuoAgentTransport = createGitlabDuoAgentTransport();

export const gitlabDuoAgentProvider = defineChatProvider({
  id: "gitlab-duo-agent",
  label: "GitLab Duo Agent Platform",
  endpoint: PLACEHOLDER,
  options: { service: "gitlab-duo-agent" },
  requires: ["route.host", "route.namespace"],
  auth: { envKeys: ["GITLAB_TOKEN"], key: "required" },
  login: "browser-code",
  defaultModel: DEFAULT_MODEL,
  catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
  quirks: [
    "runs GitLab's agent platform workflow over a WebSocket; SyPi's tools are offered as MCP tools and executed by SyPi",
    "needs the instance host (route.host, for example gitlab.com) and the numeric top-level group id (route.namespace)",
    "signs in with GitLab's editor-extension application: paste the vscode:// address the browser tries to open; a personal access token with the api scope also works",
    "the namespace's agent platform and MCP settings are switched on once per account (needs maintainer rights; failure is ignored)",
    "the flattened conversation is capped: past 1 MB a failure is reported as a context overflow, at 2 MB nothing is sent",
    "the model id is a GitLab model identifier, or 'default' for the namespace's choice; no listing is read",
  ],
});
