/**
 * sypi-netpeek: read the browser's Network tab directly.
 *
 * One model tool, `netpeek`, exposes five operations selected by `op`:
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
 * The CDP client uses an injectable transport seam (`./cdp.ts`). Tests cover
 * the flow with an in-memory fake and no live browser. Runtime dependencies are
 * limited to WebSocket and JSON.
 *
 * SECURITY: every captured request/response is scrubbed by `./redact.ts` before
 * it enters model context: cookies, auth headers, and embedded tokens never
 * reach the model raw (see that module). netpeek imports only the public
 * extension API; it shares the redaction primitives with the sypi-redact
 * extension rather than importing it.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { Type } from "typebox";
import {
  genericToolCard,
  strArg,
  toolCardRenderers,
  type ExtensionAPI,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import { type ListFilter, formatEntry, formatList, NetworkBuffer } from "./capture.ts";

import { type NetpeekConfig, readNetpeekConfig } from "./config.ts";
import { type CdpTransport, CdpClient, createWebSocketTransport, fetchTargets } from "./cdp.ts";

import { curlFor, redactBody, redactUrl } from "./redact.ts";
import {
  type BrowserInfo,
  DEFAULT_PORT,
  defaultDetectDeps,
  detectBrowsers,
  launchHelp,
} from "./browsers.ts";

import { parseHar } from "./har.ts";

/** Injected seams so the whole extension is testable without a real browser/FS. */
export interface NetpeekDeps {
  connect: (url: string) => CdpTransport;
  fetchImpl: typeof fetch;
  detect: (port: number) => BrowserInfo[];
  readFile: (path: string) => string;
  resolveFile?: (cwd: string, file: string) => string;
  timeoutMs?: number;
  /** Tunables from the host-resolved active profile's `netpeek` block. */
  config?: (ctx: Pick<ExtensionContext, "readScopedSettings">) => NetpeekConfig;
}

interface NetpeekState {
  /** Created lazily on first use, sized from the profile (needs a cwd). */
  buffer: NetworkBuffer | undefined;
  /** clientKey (CDP target id) → live client, for lazy getResponseBody + close. */
  clients: Map<string, CdpClient>;
}

function configFor(deps: NetpeekDeps, ctx: ExtensionContext): NetpeekConfig {
  return deps.config !== undefined ? deps.config(ctx) : readNetpeekConfig(ctx);
}

function numericChoices(current: number, defaults: readonly number[]): string[] {
  return [...new Set([...defaults, current])].map((value) => String(value));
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

function loopback(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

function targetSocketAllowed(url: string, hostname: string, port: number): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "ws:" && parsed.hostname === hostname && parsed.port === String(port)
    );
  } catch {
    return false;
  }
}

function projectFile(cwd: string, file: string): string {
  const root = realpathSync(cwd);
  const source = realpathSync(isAbsolute(file) ? file : join(cwd, file));
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  if (source !== root && !source.startsWith(prefix))
    throw new Error("file must stay inside the current project");
  if (!statSync(source).isFile()) throw new Error("path is not a file");
  return source;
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
  ctx: ExtensionContext,
): Promise<ToolResult> {
  const port = readNumber(params, "port") ?? DEFAULT_PORT;
  const hostname = readString(params, "hostname") ?? "127.0.0.1";
  const allowlist = params["allowlist"];
  const explicit =
    Array.isArray(allowlist) && allowlist.every((item) => typeof item === "string")
      ? allowlist.includes(hostname)
      : false;
  if (!loopback(hostname) && !explicit) {
    return text("netpeek: remote CDP hosts require an explicit hostname allowlist", true);
  }
  if (!loopback(hostname)) {
    if (!ctx.isProjectTrusted() || !ctx.hasUI) {
      return text(
        "netpeek: remote CDP requires a trusted project and interactive confirmation",
        true,
      );
    }
    if (
      !(await ctx.ui.confirm(
        "Allow remote CDP?",
        `Connect to ${hostname}:${port} and expose browser traffic?`,
      ))
    ) {
      return text("netpeek: remote CDP connection cancelled", true);
    }
  }
  const base = `http://${hostname}:${port}`;

  let targets;
  try {
    targets = await fetchTargets(base, deps.fetchImpl, ctx.signal);
  } catch {
    return text(launchHelp(deps.detect(port), port), true);
  }

  // Fresh attach: drop any previous session's sockets + buffer.
  for (const client of state.clients.values()) client.close();
  state.clients.clear();
  buffer.clear();

  const pages = targets.filter(
    (target) =>
      target.type === "page" &&
      target.webSocketDebuggerUrl !== "" &&
      targetSocketAllowed(target.webSocketDebuggerUrl, hostname, port),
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
  let path: string;
  try {
    path = deps.resolveFile?.(ctx.cwd, file) ?? projectFile(ctx.cwd, file);
  } catch (error) {
    return text(
      `netpeek har: ${error instanceof Error ? error.message : "invalid project file"}`,
      true,
    );
  }
  let content: string;
  try {
    content = deps.readFile(path);
  } catch (error) {
    return text(`netpeek har: cannot read project file: ${describeError(error)}`, true);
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
      return opAttach(deps, state, buffer, params, config, ctx);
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
      return text(curlFor(entry));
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
  allowlist: Type.Optional(
    Type.Array(Type.String(), { description: "attach: explicit remote host allowlist" }),
  ),
});

/** Wire the extension against injected deps (tests pass fakes). */
export function activate(api: ExtensionAPI, deps: NetpeekDeps): void {
  const state: NetpeekState = { buffer: undefined, clients: new Map() };
  const registrationConfig = (): NetpeekConfig =>
    readNetpeekConfig({
      readScopedSettings: (name) => api.readRegistrationScopedSettings(name),
    });
  if (typeof api.registerSettingsRow === "function") {
    api.registerSettingsRow({
      id: "extension-netpeek-buffer-size",
      tab: "tools",
      group: "browser network capture",
      label: "capture buffer size",
      description: "number of redacted browser requests kept in memory",
      currentValue: () => String(registrationConfig().maxEntries),
      values: numericChoices(registrationConfig().maxEntries, [100, 500, 1000, 2000]),
      change: (value, ctx): void => {
        const maxEntries = Number(value);
        if (!Number.isInteger(maxEntries) || maxEntries <= 0) return;
        ctx.updateScopedSettings("netpeek", (current) => ({ ...current, maxEntries }));
        state.buffer?.setMaxEntries(maxEntries);
      },
    });
    api.registerSettingsRow({
      id: "extension-netpeek-list-limit",
      tab: "tools",
      group: "browser network capture",
      label: "request list size",
      description: "maximum requests shown when netpeek list has no explicit limit",
      currentValue: () => String(registrationConfig().listLimit),
      values: numericChoices(registrationConfig().listLimit, [25, 50, 100]),
      change: (value, ctx): void => {
        const listLimit = Number(value);
        if (!Number.isInteger(listLimit) || listLimit <= 0) return;
        ctx.updateScopedSettings("netpeek", (current) => ({ ...current, listLimit }));
      },
    });
    api.registerSettingsRow({
      id: "extension-netpeek-timeout",
      tab: "tools",
      group: "browser network capture",
      label: "CDP timeout",
      description: "maximum time to wait for one browser debugging command",
      currentValue: () => String(registrationConfig().timeoutMs),
      values: numericChoices(registrationConfig().timeoutMs, [5000, 10_000, 30_000]),
      change: (value, ctx): void => {
        const timeoutMs = Number(value);
        if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) return;
        ctx.updateScopedSettings("netpeek", (current) => ({ ...current, timeoutMs }));
      },
    });
  }

  api.registerTool({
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

  api.on("session_shutdown", (): void => {
    for (const client of state.clients.values()) client.close();
    state.clients.clear();
    state.buffer?.clear();
  });
}

export default function (api: ExtensionAPI): void {
  activate(api, {
    connect: createWebSocketTransport,
    fetchImpl: fetch,
    detect: (port) => detectBrowsers(defaultDetectDeps(), port),
    readFile: (path) => readFileSync(path, "utf8"),
    resolveFile: projectFile,
  });
}
