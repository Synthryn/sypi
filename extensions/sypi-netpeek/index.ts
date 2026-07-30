/**
 * sypi-netpeek: read the browser's Network tab directly, killing the
 * copy-paste-cURL-and-response-into-the-agent loop.
 *
 * ONE model tool, `netpeek`, with five ops (one tool per domain, behaviour
 * via `op`):
 *   attach: connect to a Chromium browser's CDP over ws://localhost:9222,
 *           subscribe to the Network domain, and buffer request/response
 *           events into in-memory ext state (nothing on disk or in the repo).
 *   list: compact filterable table (method/host/path/status/size), ~10 tok/row.
 *   get: full request + response for one id, body fetched via
 *        Network.getResponseBody.
 *   curl: a reproducible (credential-redacted) cURL for one id.
 *   har: import a DevTools "Export HAR" file (fallback for locked-down
 *        browsers where the debug flag is blocked).
 *
 * The CDP client is built over an injectable transport seam (`./cdp.ts`), so
 * the whole flow is tested against an in-memory fake with no live browser. Zero
 * runtime deps (raw WebSocket + JSON).
 *
 * SECURITY: every captured request/response is scrubbed by `./redact.ts` before
 * it enters model context: cookies, auth headers, and embedded tokens never
 * reach the model raw (see that module). netpeek imports only sypi-core;
 * it shares the redaction primitives with the sypi-redact extension rather
 * than importing it.
 */
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { genericToolCard, strArg, toolCardRenderers } from "../../core/toolcard.ts";
import type { ListFilter } from "./capture.ts";
import { formatCurl, formatEntry, formatList, NetworkBuffer } from "./capture.ts";
import { type NetpeekConfig, readNetpeekConfig } from "./config.ts";
import type { CdpTransport } from "./cdp.ts";
import { CdpClient, createWebSocketTransport, fetchTargets } from "./cdp.ts";
import { redactBody, redactUrl } from "./redact.ts";
import type { BrowserInfo } from "./browsers.ts";
import { DEFAULT_PORT, defaultDetectDeps, detectBrowsers, launchHelp } from "./browsers.ts";
import { parseHar } from "./har.ts";

/** Injected seams so the whole extension is testable without a real browser/FS. */
export interface NetpeekDeps {
  connect: (url: string) => CdpTransport;
  fetchImpl: typeof fetch;
  detect: (port: number) => BrowserInfo[];
  readFile: (path: string) => string;
  timeoutMs?: number;
  /** Tunables per cwd; the default reads the active profile's `netpeek` block. */
  config?: (cwd: string, projectTrusted: boolean) => NetpeekConfig;
}

interface NetpeekState {
  /** Created lazily on first use, sized from the profile (needs a cwd). */
  buffer: NetworkBuffer | undefined;
  /** clientKey (CDP target id) → live client, for lazy getResponseBody + close. */
  clients: Map<string, CdpClient>;
}

function configFor(deps: NetpeekDeps, ctx: ExtensionContext): NetpeekConfig {
  return deps.config !== undefined
    ? deps.config(ctx.cwd, ctx.isProjectTrusted())
    : readNetpeekConfig(ctx.cwd, ctx.isProjectTrusted());
}

function bufferFor(state: NetpeekState, config: NetpeekConfig): NetworkBuffer {
  state.buffer ??= new NetworkBuffer(config.maxEntries);
  return state.buffer;
}

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  details: unknown;
  isError?: boolean;
};

function text(body: string, isError = false): ToolResult {
  return { content: [{ type: "text", text: body }], details: undefined, isError };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readString(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function readNumber(params: Record<string, unknown>, key: string): number | undefined {
  const value = params[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Decode a CDP response body, flagging binary payloads instead of dumping bytes. */
function decodeBody(body: string, base64Encoded: boolean): string {
  if (!base64Encoded) return body;
  const decoded = Buffer.from(body, "base64");
  if (decoded.includes(0)) return `[binary body, ${decoded.length} bytes — not shown]`;
  return decoded.toString("utf8");
}

/**
 * attach: discover page targets over the CDP HTTP endpoint, open a WebSocket to
 * each, enable the Network domain, and stream events into the buffer. A refused
 * connection becomes a per-OS launch hint for whatever browsers are installed.
 */
async function opAttach(
  deps: NetpeekDeps,
  state: NetpeekState,
  buffer: NetworkBuffer,
  params: Record<string, unknown>,
  config: NetpeekConfig,
): Promise<ToolResult> {
  const port = readNumber(params, "port") ?? DEFAULT_PORT;
  const hostname = readString(params, "hostname") ?? "127.0.0.1";
  const base = `http://${hostname}:${port}`;

  let targets;
  try {
    targets = await fetchTargets(base, deps.fetchImpl);
  } catch {
    return text(launchHelp(deps.detect(port), port), true);
  }

  // Fresh attach: drop any previous session's sockets + buffer.
  for (const client of state.clients.values()) client.close();
  state.clients.clear();
  buffer.clear();

  const pages = targets.filter(
    (target) => target.type === "page" && target.webSocketDebuggerUrl !== "",
  );
  if (pages.length === 0) {
    return text(
      `netpeek: connected to ${base} but it has no open page targets. Open a tab and retry.`,
    );
  }

  const clientOptions = { timeoutMs: deps.timeoutMs ?? config.timeoutMs };
  const attached: string[] = [];
  for (const target of pages) {
    try {
      const client = new CdpClient(deps.connect(target.webSocketDebuggerUrl), clientOptions);
      client.onEvent((event) => {
        buffer.handle(target.id, event);
      });
      await client.enableNetwork();
      state.clients.set(target.id, client);
      // Redact: a tab URL/title routinely carries a live credential (OAuth
      // callback ?access_token=, magic-login ?token=), never emit it raw.
      const label = target.title
        ? redactBody(target.title)
        : target.url
          ? redactUrl(target.url)
          : target.id;
      attached.push(`  ${label}`);
    } catch (error) {
      attached.push(`  (skipped ${target.id}: ${describeError(error)})`);
    }
  }
  return text(
    [
      `netpeek: attached to ${state.clients.size} page target(s) on ${base}. Capturing network traffic — run op:"list" to see requests.`,
      ...attached,
    ].join("\n"),
  );
}

/** get: full request + response for one id, fetching the live body on demand. */
async function opGet(
  state: NetpeekState,
  buffer: NetworkBuffer,
  id: string | undefined,
): Promise<ToolResult> {
  if (id === undefined) return text('netpeek get: pass the request "id" from op:"list".', true);
  const entry = buffer.get(id);
  if (entry === undefined) return text(`netpeek get: no request with id "${id}".`, true);

  // Fetch + cache the live body once (HAR entries already carry it).
  if (entry.responseBody === undefined && entry.requestId !== "") {
    const client = state.clients.get(entry.clientKey);
    if (client !== undefined) {
      try {
        const { body, base64Encoded } = await client.getResponseBody(entry.requestId);
        entry.responseBody = decodeBody(body, base64Encoded);
      } catch {
        // Body no longer available (evicted, or the request had none); headers only.
      }
    }
  }
  return text(formatEntry(entry, undefined));
}

/** har: import a DevTools HAR export into the buffer. */
function opHar(
  deps: NetpeekDeps,
  buffer: NetworkBuffer,
  ctx: ExtensionContext,
  file: string | undefined,
): ToolResult {
  if (file === undefined)
    return text('netpeek har: pass "file" — a DevTools HAR export path.', true);
  const path = isAbsolute(file) ? file : join(ctx.cwd, file);
  let content: string;
  try {
    content = deps.readFile(path);
  } catch (error) {
    return text(`netpeek har: cannot read ${path}: ${describeError(error)}`, true);
  }
  const { entries, error } = parseHar(content, () => buffer.nextId());
  if (error !== undefined) return text(`netpeek har: ${error}`, true);
  for (const entry of entries) buffer.add(entry);
  return text(
    `netpeek: imported ${entries.length} request(s) from ${path}. Run op:"list" to see them.`,
  );
}

function buildFilter(params: Record<string, unknown>): ListFilter {
  const filter: ListFilter = {};
  const method = readString(params, "method");
  const host = readString(params, "host");
  const path = readString(params, "path");
  const status = readNumber(params, "status");
  const limit = readNumber(params, "limit");
  if (method !== undefined) filter.method = method;
  if (host !== undefined) filter.host = host;
  if (path !== undefined) filter.path = path;
  if (status !== undefined) filter.status = status;
  if (limit !== undefined) filter.limit = limit;
  return filter;
}

async function dispatch(
  deps: NetpeekDeps,
  state: NetpeekState,
  ctx: ExtensionContext,
  params: Record<string, unknown>,
): Promise<ToolResult> {
  const op = readString(params, "op");
  const config = configFor(deps, ctx);
  const buffer = bufferFor(state, config);
  switch (op) {
    case "attach":
      return opAttach(deps, state, buffer, params, config);
    case "list":
      return text(formatList(buffer.all(), buildFilter(params), config.listLimit));
    case "get":
      return opGet(state, buffer, readString(params, "id"));
    case "curl": {
      const id = readString(params, "id");
      if (id === undefined)
        return text('netpeek curl: pass the request "id" from op:"list".', true);
      const entry = buffer.get(id);
      if (entry === undefined) return text(`netpeek curl: no request with id "${id}".`, true);
      return text(formatCurl(entry));
    }
    case "har":
      return opHar(deps, buffer, ctx, readString(params, "file"));
    default:
      return text("netpeek: unknown op. Use one of attach | list | get | curl | har.", true);
  }
}

const PARAMETERS = Type.Object({
  op: Type.Union(
    [
      Type.Literal("attach"),
      Type.Literal("list"),
      Type.Literal("get"),
      Type.Literal("curl"),
      Type.Literal("har"),
    ],
    { description: "attach a browser · list requests · get one · curl one · import a HAR" },
  ),
  id: Type.Optional(Type.String({ description: "request id from list, e.g. n12 (get/curl)" })),
  file: Type.Optional(Type.String({ description: "path to a DevTools HAR export (har)" })),
  host: Type.Optional(Type.String({ description: "list filter: host substring" })),
  method: Type.Optional(Type.String({ description: "list filter: HTTP method" })),
  path: Type.Optional(Type.String({ description: "list filter: path substring" })),
  status: Type.Optional(Type.Number({ description: "list filter: exact status code" })),
  limit: Type.Optional(Type.Number({ description: "list: max rows (default 50)" })),
  port: Type.Optional(Type.Number({ description: "attach: CDP port (default 9222)" })),
  hostname: Type.Optional(Type.String({ description: "attach: CDP host (default 127.0.0.1)" })),
});

/** Wire the extension against injected deps (tests pass fakes). */
export function activate(pi: ExtensionAPI, deps: NetpeekDeps): void {
  const state: NetpeekState = { buffer: undefined, clients: new Map() };

  pi.registerTool({
    ...toolCardRenderers(
      "netpeek",
      genericToolCard({ target: (args: unknown) => strArg(args, "op") ?? "" }),
    ),
    name: "netpeek",
    label: "netpeek",
    description:
      "Read the browser Network tab over CDP. op:attach connects a Chromium browser " +
      "(launched with --remote-debugging-port=9222) and buffers requests; op:list shows a " +
      "compact table; op:get <id> shows one full request+response; op:curl <id> emits a cURL; " +
      "op:har imports a DevTools HAR export. Cookies/auth headers are redacted.",
    parameters: PARAMETERS,
    async execute(_toolCallId, rawParams, _signal, _onUpdate, ctx): Promise<ToolResult> {
      const params = isRecord(rawParams) ? rawParams : {};
      try {
        return await dispatch(deps, state, ctx, params);
      } catch (error) {
        return text(`netpeek failed: ${describeError(error)}`, true);
      }
    },
  });

  pi.on("session_shutdown", (): void => {
    for (const client of state.clients.values()) client.close();
    state.clients.clear();
    state.buffer?.clear();
  });
}

export default function (pi: ExtensionAPI): void {
  activate(pi, {
    connect: createWebSocketTransport,
    fetchImpl: fetch,
    detect: (port) => detectBrowsers(defaultDetectDeps(), port),
    readFile: (path) => readFileSync(path, "utf8"),
  });
}
