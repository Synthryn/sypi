/**
 * jardopi-mcp — one generic MCP client.
 *
 * Pi has no native MCP. This extension connects to the MCP servers configured
 * in the ACTIVE profile (`profile.mcp`) and surfaces each server's tools into
 * Pi under a namespaced name `<server>__<tool>`, routing calls back to that
 * server's `tools/call`. Which servers are active is decided per profile — a
 * server absent from the active profile, marked `enabled: false`, or gated to
 * other profiles surfaces nothing. Native rebuilds (codegraph, fff) do NOT go
 * through MCP; this is only for genuinely external servers.
 *
 * The transport is injected (see `./client.ts`) so the whole flow is testable
 * against an in-memory fake server with no subprocess. A server that fails to
 * start or handshake is logged via `ctx.ui.notify` and skipped — it never
 * crashes the extension or the other servers.
 */
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import {
  activeProfile,
  boundTheme,
  mountBoard,
  pickValue,
  readProfile,
  writeProfile,
} from "../../core/index.ts";
// Heavy tui component — type-only in the barrel (T-357); values deep-imported.
import { type FormStep, runForm } from "../../core/tui/form.ts";
import type { SelectItem } from "@earendil-works/pi-tui";
import type { Profile } from "../../core/index.ts";
import type { McpBoardAction, McpRow } from "./board.ts";
import { BOARD_HINT, createMcpBoard } from "./board.ts";
import { createHttpTransport, McpClient, spawnStdioTransport } from "./client.ts";
import type {
  HttpTransportConfig,
  McpClientOptions,
  McpToolCallResult,
  McpToolDefinition,
  McpTransport,
  SpawnConfig,
} from "./client.ts";
import { dietMcpText } from "./diet.ts";
import { outputSchemaDrift } from "./validate.ts";

/** Injected seams: how to open each transport, and (optionally) the timeout. */
export interface McpDeps {
  spawn: (config: SpawnConfig) => McpTransport;
  /** Open a streamable-http transport; defaults to `createHttpTransport`. */
  spawnHttp?: (config: HttpTransportConfig) => McpTransport;
  timeoutMs?: number;
}

/** A spawnable stdio server (`command` + `args`). */
interface StdioServerConfig {
  transport: "stdio";
  name: string;
  command: string;
  args: string[];
  env: Record<string, string> | undefined;
}

/** A remote streamable-http server (`url` + optional static `headers`). */
interface HttpServerConfig {
  transport: "http";
  name: string;
  url: string;
  headers: Record<string, string> | undefined;
}

type ServerConfig = StdioServerConfig | HttpServerConfig;

interface Connection {
  server: string;
  toolCount: number;
  client: McpClient;
  /** Transport kind of the connected server (surfaced as a `/mcp` column). */
  transport?: ServerConfig["transport"];
}

/** Why a configured server surfaced nothing (it was never spawned). */
type InactiveReason =
  | { kind: "disabled" }
  | { kind: "gated"; profiles: string[] }
  | { kind: "malformed"; detail: string };

/** A `profile.mcp` entry that was skipped before any connection attempt. */
interface InactiveServer {
  name: string;
  reason: InactiveReason;
}

/** A server that was spawnable but errored during spawn/handshake. */
interface FailedServer {
  server: string;
  error: string;
  /** Transport kind of the server that failed (surfaced as a `/mcp` column). */
  transport?: ServerConfig["transport"];
}

interface McpState {
  /** Active profile as of the connect pass (empty before the first session_start). */
  profileName: string;
  connections: Connection[];
  inactive: InactiveServer[];
  failed: FailedServer[];
}

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  details: unknown;
  isError?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function toStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

type ClassifiedServer =
  | { status: "active"; config: ServerConfig }
  | { status: "inactive"; inactive: InactiveServer };

/**
 * Classify one `profile.mcp[name]` entry: either a spawnable config, or an
 * inactive server carrying the reason it was skipped (disabled, gated to other
 * profiles, or malformed). Gate order matches the original silent-drop order —
 * `enabled:false` wins over a profile gate wins over a missing command.
 */
function classifyServer(name: string, raw: unknown, activeName: string): ClassifiedServer {
  if (!isRecord(raw)) {
    return {
      status: "inactive",
      inactive: { name, reason: { kind: "malformed", detail: "config is not an object" } },
    };
  }
  if (raw["enabled"] === false) {
    return { status: "inactive", inactive: { name, reason: { kind: "disabled" } } };
  }
  const gate = toStringArray(raw["profiles"]);
  if (gate.length > 0 && !gate.includes(activeName)) {
    return { status: "inactive", inactive: { name, reason: { kind: "gated", profiles: gate } } };
  }
  const command = raw["command"];
  if (typeof command === "string" && command !== "") {
    return {
      status: "active",
      config: {
        transport: "stdio",
        name,
        command,
        args: toStringArray(raw["args"]),
        env: toStringRecord(raw["env"]),
      },
    };
  }
  const url = raw["url"];
  if (typeof url === "string" && url !== "") {
    return {
      status: "active",
      config: { transport: "http", name, url, headers: toStringRecord(raw["headers"]) },
    };
  }
  return {
    status: "inactive",
    inactive: { name, reason: { kind: "malformed", detail: 'missing "command" or "url"' } },
  };
}

/** Active + inactive split of a profile's `mcp` map, each sorted by name. */
export interface ClassifiedServers {
  active: ServerConfig[];
  inactive: InactiveServer[];
}

/**
 * Split a profile's configured MCP servers into the ones that will be spawned
 * and the ones skipped (with reason). This is what lets `/mcp` surface the
 * gated/disabled/malformed servers instead of dropping them silently.
 */
export function classifyServers(
  profile: Profile | undefined,
  activeName: string,
): ClassifiedServers {
  const active: ServerConfig[] = [];
  const inactive: InactiveServer[] = [];
  if (profile?.mcp !== undefined) {
    for (const [name, raw] of Object.entries(profile.mcp)) {
      const classified = classifyServer(name, raw, activeName);
      if (classified.status === "active") active.push(classified.config);
      else inactive.push(classified.inactive);
    }
  }
  return {
    active: active.toSorted((a, b) => a.name.localeCompare(b.name)),
    inactive: inactive.toSorted((a, b) => a.name.localeCompare(b.name)),
  };
}

/** All active (spawnable) servers for a profile, sorted by name. */
export function activeServers(profile: Profile | undefined, activeName: string): ServerConfig[] {
  return classifyServers(profile, activeName).active;
}

/** MCP `inputSchema` is JSON Schema; Pi forwards `parameters` to the model verbatim. */
function asSchema(inputSchema: unknown): TSchema {
  if (isRecord(inputSchema)) {
    // A tool's inputSchema is already valid JSON Schema; reuse it as the
    // TypeBox parameters. Pi does not re-validate custom-tool arguments at
    // runtime, so a plain JSON Schema object is sufficient here.
    return inputSchema as unknown as TSchema;
  }
  return Type.Object({});
}

function toToolResult(result: McpToolCallResult): ToolResult {
  const content = result.content.map((block) =>
    typeof block.text === "string"
      ? { type: "text" as const, text: block.text }
      : { type: "text" as const, text: JSON.stringify(block) },
  );
  return {
    content: content.length > 0 ? content : [{ type: "text", text: "(no content)" }],
    details: result,
    isError: result.isError,
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** jardopi-toolresult's reversible-restore tool — the diet's rehydrate path. */
const UNFOLD_TOOL = "unfold";

/**
 * Is jardopi-toolresult's `unfold` tool live? The diet only fires when it
 * is, so a dieted result's restore marker is never a dead end (and so removing
 * jardopi-toolresult simply inlines MCP results again — L1). Detected by name,
 * not import (L1); feature-detected defensively (host-version drift): a missing or
 * throwing `getActiveTools` reads as "not active", so the diet stays off.
 */
function unfoldActive(pi: ExtensionAPI): boolean {
  if (typeof pi.getActiveTools !== "function") return false;
  try {
    return pi.getActiveTools().includes(UNFOLD_TOOL);
  } catch {
    return false;
  }
}

/**
 * Park an oversized MCP result as a compact reference (preview + restore
 * marker) instead of inlining the blob, but only when `unfold` can restore it and
 * only when it is actually a net token saver (`dietMcpText` owns those gates). The
 * structured `details` is left intact — it is not part of the model's token budget.
 */
function dietResult(pi: ExtensionAPI, result: ToolResult): ToolResult {
  if (!unfoldActive(pi)) return result;
  const combined = result.content.map((block) => block.text).join("\n");
  const dieted = dietMcpText(combined);
  if (dieted === undefined) return result;
  const next: ToolResult = { content: [{ type: "text", text: dieted }], details: result.details };
  if (result.isError !== undefined) next.isError = result.isError;
  return next;
}

/**
 * Warn-only outputSchema validation. If the server declared an
 * `outputSchema` and its `structuredContent` drifts from it, surface one warning
 * — never reject or drop a working-but-imperfect server's result.
 */
function warnOnOutputDrift(
  tool: McpToolDefinition,
  result: McpToolCallResult,
  serverName: string,
  ctx: ExtensionContext,
): void {
  const drift = outputSchemaDrift(tool.outputSchema, result.structuredContent);
  if (drift !== undefined) {
    ctx.ui.notify(`mcp: ${serverName}/${tool.name} — ${drift}`, "warning");
  }
}

function registerMcpTool(
  pi: ExtensionAPI,
  serverName: string,
  client: McpClient,
  tool: McpToolDefinition,
): void {
  pi.registerTool({
    name: `${serverName}__${tool.name}`,
    label: `MCP ${serverName}/${tool.name}`,
    description: tool.description ?? `MCP tool "${tool.name}" from server "${serverName}".`,
    parameters: asSchema(tool.inputSchema),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx): Promise<ToolResult> {
      try {
        const callResult = await client.callTool(tool.name, params);
        warnOnOutputDrift(tool, callResult, serverName, ctx);
        return dietResult(pi, toToolResult(callResult));
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `mcp ${serverName}/${tool.name} failed: ${describeError(error)}`,
            },
          ],
          details: undefined,
          isError: true,
        };
      }
    },
  });
}

/**
 * Spawn one classified-active server, registering its tools on success or
 * recording it in `state.failed` (with a warning notify) on failure. The one
 * connect path shared by the bulk `connectServers` pass and `reconnectOne`
 * — never two divergent implementations of "connect a server".
 */
/** Open the transport a classified-active server needs (stdio spawn or http POST). */
function openTransport(deps: McpDeps, server: ServerConfig): McpTransport {
  if (server.transport === "http") {
    const spawnHttp = deps.spawnHttp ?? createHttpTransport;
    const config: HttpTransportConfig = { url: server.url };
    if (server.headers !== undefined) config.headers = server.headers;
    return spawnHttp(config);
  }
  const spawnConfig: SpawnConfig = { command: server.command, args: server.args };
  if (server.env !== undefined) spawnConfig.env = server.env;
  return deps.spawn(spawnConfig);
}

async function connectOneServer(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  deps: McpDeps,
  state: McpState,
  server: ServerConfig,
): Promise<void> {
  try {
    const clientOptions: McpClientOptions = {};
    if (deps.timeoutMs !== undefined) clientOptions.timeoutMs = deps.timeoutMs;
    const client = new McpClient(openTransport(deps, server), clientOptions);
    await client.initialize();
    const tools = await client.listTools();
    for (const tool of tools) registerMcpTool(pi, server.name, client, tool);
    state.connections.push({
      server: server.name,
      toolCount: tools.length,
      client,
      transport: server.transport,
    });
  } catch (error) {
    const message = describeError(error);
    state.failed.push({ server: server.name, error: message, transport: server.transport });
    ctx.ui.notify(`mcp: server "${server.name}" unavailable — ${message}`, "warning");
  }
}

async function connectServers(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  deps: McpDeps,
  state: McpState,
): Promise<void> {
  const activeName = activeProfile(ctx.cwd);
  const { active, inactive } = classifyServers(readProfile(activeName), activeName);
  state.profileName = activeName;
  state.inactive = inactive;
  for (const server of active) {
    await connectOneServer(pi, ctx, deps, state, server);
  }
}

/**
 * Reconnect exactly ONE named server (the `/mcp` board's Enter action):
 * close its existing client if it was connected, drop it from whichever of
 * `connections`/`failed`/`inactive` it currently sits in, re-classify it
 * against the current profile snapshot, and re-spawn via the same
 * `connectOneServer` path `connectServers` uses. A server no longer present in
 * `profile.mcp` re-classifies as malformed (config is not an object) rather
 * than throwing.
 */
async function reconnectOne(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  deps: McpDeps,
  state: McpState,
  name: string,
): Promise<void> {
  const existing = state.connections.find((conn) => conn.server === name);
  existing?.client.close();
  state.connections = state.connections.filter((conn) => conn.server !== name);
  state.failed = state.failed.filter((server) => server.server !== name);
  state.inactive = state.inactive.filter((server) => server.name !== name);

  const activeName = activeProfile(ctx.cwd);
  state.profileName = activeName;
  const raw = readProfile(activeName)?.mcp?.[name];
  const classified = classifyServer(name, raw, activeName);
  if (classified.status === "inactive") {
    state.inactive.push(classified.inactive);
    return;
  }
  await connectOneServer(pi, ctx, deps, state, classified.config);
}

/** One-line explanation of why a configured server is inactive. */
function formatInactiveReason(reason: InactiveReason, activeName: string): string {
  switch (reason.kind) {
    case "disabled":
      return 'disabled ("enabled": false)';
    case "gated":
      return `gated — active profile "${activeName}" not in [${reason.profiles.join(", ")}]`;
    case "malformed":
      return `ignored — ${reason.detail}`;
  }
}

/**
 * The `/mcp` board's rows: one per configured server — connected,
 * failed-to-start, or inactive — sorted by name. Reuses `state`'s existing
 * per-server shapes verbatim; no new state fields. `detail` carries the FULL
 * text (never truncated) shown in the board's hovered-row panel.
 */
export function buildServerRows(state: McpState): McpRow[] {
  const rows: McpRow[] = [];
  for (const conn of state.connections) {
    const detail = `${conn.toolCount} tool(s)`;
    rows.push({
      name: conn.server,
      status: "active",
      subtitle: detail,
      detail,
      ...(conn.transport !== undefined ? { transport: conn.transport } : {}),
    });
  }
  for (const server of state.failed) {
    rows.push({
      name: server.server,
      status: "failed",
      subtitle: server.error,
      detail: server.error,
      ...(server.transport !== undefined ? { transport: server.transport } : {}),
    });
  }
  for (const server of state.inactive) {
    const reason = formatInactiveReason(server.reason, state.profileName);
    rows.push({ name: server.name, status: "inactive", subtitle: reason, detail: reason });
  }
  return rows.toSorted((a, b) => a.name.localeCompare(b.name));
}

/** Where new servers come from: the interactive add flow, no hand-edited JSON. */
function howToAddHint(profileName: string): string {
  return [
    "add a server from the /mcp board (press a) — no JSON to hand-edit",
    `servers are stored under "mcp" in jardopi/profiles/${profileName}.json`,
  ].join("\n");
}

/**
 * Render the full `/mcp` status: active connections, configured-but-inactive
 * servers (with reason), failed-to-start servers (with error), and a how-to-add
 * hint. Distinguishes 0-configured from gated/disabled from failed-to-start.
 */
export function renderMcpStatus(state: McpState): string {
  const { profileName, connections, inactive, failed } = state;
  const totalConfigured = connections.length + inactive.length + failed.length;

  if (totalConfigured === 0) {
    return `mcp: no servers configured in profile "${profileName}".\n\n${howToAddHint(profileName)}`;
  }

  const sections: string[] = [`mcp — profile "${profileName}":`];

  if (connections.length > 0) {
    const lines = connections
      .toSorted((a, b) => a.server.localeCompare(b.server))
      .map((conn) => `  ${conn.server}: ${conn.toolCount} tool(s)`);
    sections.push("", `active (${connections.length}):`, ...lines);
  }

  if (inactive.length > 0) {
    const lines = inactive.map(
      (server) => `  ${server.name}: ${formatInactiveReason(server.reason, profileName)}`,
    );
    sections.push("", `inactive (${inactive.length}):`, ...lines);
  }

  if (failed.length > 0) {
    const lines = failed
      .toSorted((a, b) => a.server.localeCompare(b.server))
      .map((server) => `  ${server.server}: ${server.error}`);
    sections.push("", `failed to start (${failed.length}):`, ...lines);
  }

  sections.push(
    "",
    connections.length === 0
      ? howToAddHint(profileName)
      : "add or remove servers from the /mcp board (a add · d remove)",
  );

  return sections.join("\n");
}

// ── add / remove flows (no hand-edited JSON) ─────────────────────────

/** A server name is a filesystem-safe, tool-prefix-safe token. */
const MCP_NAME_RE = /^[a-zA-Z0-9._-]+$/;

/** Split a shell-style command line into `command` + `args` (whitespace-delimited). */
function stdioConfig(line: string): Record<string, unknown> {
  const parts = line
    .trim()
    .split(/\s+/)
    .filter((part) => part !== "");
  const [command = "", ...args] = parts;
  return args.length > 0 ? { command, args } : { command };
}

/** Write one server into the active profile's `mcp`, preserving every other field. */
function addServerToProfile(cwd: string, name: string, config: Record<string, unknown>): void {
  const profileName = activeProfile(cwd);
  const profile = readProfile(profileName) ?? { name: profileName };
  writeProfile({ ...profile, mcp: { ...profile.mcp, [name]: config } });
}

/** Drop one server from the active profile's `mcp`, preserving every other field. */
function removeServerFromProfile(cwd: string, name: string): void {
  const profileName = activeProfile(cwd);
  const profile = readProfile(profileName);
  if (profile?.mcp === undefined) return;
  const mcp = { ...profile.mcp };
  delete mcp[name];
  writeProfile({ ...profile, mcp });
}

/**
 * The `/mcp` board's `a` action: a Convention-B form (name → transport →
 * command|url) that writes `profile.mcp` and connects the new server live.
 * Returns whether a server was added (an escape at any step aborts, writing
 * nothing). Two forms because the last step's prompt depends on the transport.
 */
async function runAddFlow(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  deps: McpDeps,
  state: McpState,
): Promise<boolean> {
  const existing = new Set(Object.keys(readProfile(activeProfile(ctx.cwd))?.mcp ?? {}));
  const nameStep: FormStep = {
    kind: "input",
    key: "name",
    title: "server name",
    placeholder: "e.g. github",
    validate: (value: string): string | undefined => {
      const name = value.trim();
      if (name === "") return "name required";
      if (!MCP_NAME_RE.test(name)) return "use letters, digits, . _ - only";
      if (existing.has(name)) return `"${name}" already configured`;
      return undefined;
    },
  };
  const transportItems: SelectItem[] = [
    { value: "stdio", label: "stdio", description: "run a local command" },
    { value: "http", label: "http", description: "connect to a remote url" },
  ];
  const theme = getSelectListTheme();
  // The whole add form floats over the transcript as centered surfaces:
  // the name text step through the centered `Input`, the transport as a centered
  // pick, and the detail text step likewise — no step drops to a Pi-native dialog.
  const nameResult = await runForm(ctx, [nameStep], theme, "centered");
  if (nameResult.aborted) {
    ctx.ui.notify("mcp: add cancelled", "info");
    return false;
  }
  const name = (nameResult.values["name"] ?? "").trim();
  const transport = await pickValue(ctx, transportItems, theme, "centered");
  if (transport === undefined) {
    ctx.ui.notify("mcp: add cancelled", "info");
    return false;
  }
  const detailStep: FormStep =
    transport === "http"
      ? {
          kind: "input",
          key: "url",
          title: "server url",
          placeholder: "https://host/mcp",
          validate: (value: string): string | undefined =>
            /^https?:\/\/\S+$/.test(value.trim()) ? undefined : "must be an http(s) url",
        }
      : {
          kind: "input",
          key: "command",
          title: "command",
          placeholder: "e.g. npx -y @scope/mcp-server",
          validate: (value: string): string | undefined =>
            value.trim() === "" ? "command required" : undefined,
        };
  const second = await runForm(ctx, [detailStep], theme, "centered");
  if (second.aborted) {
    ctx.ui.notify("mcp: add cancelled", "info");
    return false;
  }
  const config =
    transport === "http"
      ? { url: (second.values["url"] ?? "").trim() }
      : stdioConfig(second.values["command"] ?? "");
  addServerToProfile(ctx.cwd, name, config);
  await reconnectOne(pi, ctx, deps, state, name);
  ctx.ui.notify(`mcp: added ${name}`, "info");
  return true;
}

/**
 * The `/mcp` board's `d` action: confirm, then drop the hovered server from
 * `profile.mcp` and from the live state (closing its client). Its already-
 * registered tools linger until a reload — Pi exposes no unregister seam.
 */
async function runRemoveFlow(ctx: ExtensionContext, state: McpState, name: string): Promise<void> {
  const ok = await ctx.ui.confirm(
    "remove mcp server",
    `remove "${name}" from profile "${activeProfile(ctx.cwd)}"?`,
  );
  if (!ok) {
    ctx.ui.notify("mcp: remove cancelled", "info");
    return;
  }
  removeServerFromProfile(ctx.cwd, name);
  state.connections.find((conn) => conn.server === name)?.client.close();
  state.connections = state.connections.filter((conn) => conn.server !== name);
  state.failed = state.failed.filter((server) => server.server !== name);
  state.inactive = state.inactive.filter((server) => server.name !== name);
  ctx.ui.notify(`mcp: removed ${name} — run /reload to drop its tools`, "info");
}

/**
 * Wire the extension against injected deps. Connects on the first
 * `session_start` (when a ctx exists for notifications and cwd resolution),
 * exposes `/mcp`, and closes clients on shutdown.
 */
export function activate(pi: ExtensionAPI, deps: McpDeps): void {
  const state: McpState = { profileName: "", connections: [], inactive: [], failed: [] };
  let started = false;

  pi.on("session_start", async (_event, ctx): Promise<void> => {
    if (started) return;
    started = true;
    await connectServers(pi, ctx, deps, state);
  });

  // `/mcp` is a Convention-A board — one row per configured server
  // (active/inactive/failed). Enter reconnects the hovered server, `a` adds a
  // server via a form, `d` removes the hovered one. Headless/non-TUI keeps the
  // flat-text status dump (the add/remove forms need an interactive UI).
  pi.registerCommand("mcp", {
    description: "MCP server board: enter reconnect · a add · d remove · q/esc close",
    handler: async (_args, ctx): Promise<void> => {
      if (ctx.mode !== "tui" || !ctx.hasUI) {
        ctx.ui.notify(renderMcpStatus(state), "info");
        return;
      }
      for (;;) {
        const rows = buildServerRows(state);
        if (rows.length === 0) {
          // Empty state is never a dead-end board — go straight to the add flow.
          const profileName = state.profileName || activeProfile(ctx.cwd);
          ctx.ui.notify(`mcp: no servers in profile "${profileName}" — adding one`, "info");
          if (!(await runAddFlow(pi, ctx, deps, state))) return;
          continue;
        }
        // A centered floating overlay: a titled framed card over the
        // transcript, wide enough for the `name · transport · status` rows and
        // the detail pane. The frame draws the key legend on its bottom rule, so
        // the board renders `framed`. `mountBoard` degrades to an anchored mount
        // on a host without centered-overlay support.
        const action = await mountBoard<McpBoardAction | undefined>(
          ctx,
          (done) =>
            createMcpBoard({
              rows,
              fg: boundTheme(ctx.ui.theme).fg,
              listTheme: getSelectListTheme(),
              done,
              framed: true,
            }),
          {
            height: "centered",
            title: `mcp servers · ${state.profileName || activeProfile(ctx.cwd)}`,
            legend: () => [BOARD_HINT],
          },
        );
        if (action === undefined) return;
        if (action.kind === "add") {
          await runAddFlow(pi, ctx, deps, state);
          continue;
        }
        if (action.kind === "remove") {
          await runRemoveFlow(ctx, state, action.name);
          continue;
        }
        await reconnectOne(pi, ctx, deps, state, action.name);
      }
    },
  });

  pi.on("session_shutdown", (): void => {
    for (const conn of state.connections) conn.client.close();
    state.connections = [];
    state.inactive = [];
    state.failed = [];
    state.profileName = "";
    started = false;
  });
}

export default function (pi: ExtensionAPI): void {
  activate(pi, { spawn: spawnStdioTransport, spawnHttp: createHttpTransport });
}
