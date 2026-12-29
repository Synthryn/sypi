import { MCP_PROTOCOL_VERSIONS } from "./current-lifecycle.ts";
import { isAbsolute, join, resolve } from "node:path";
import { isCustomMcpHeaderName } from "./header-names.ts";
import {
  openPrivateSubdirectory,
  readPrivateJson,
  withPrivateFileLock,
  writePrivateJsonAtomic,
} from "../storage/private-files.ts";

const MCP_SERVER_PROTOCOL_VERSIONS = Object.freeze([
  ...MCP_PROTOCOL_VERSIONS,
  "2026-07-28",
] as const);
export type McpServerProtocolVersion = (typeof MCP_SERVER_PROTOCOL_VERSIONS)[number];
export function isMcpServerProtocolVersion(value: unknown): value is McpServerProtocolVersion {
  return (
    typeof value === "string" && MCP_SERVER_PROTOCOL_VERSIONS.some((version) => version === value)
  );
}

export type McpSettingsScope = "global" | "project" | "profile";
interface McpOAuthSetting {
  readonly clientId?: string;
  /** https address of a published Client ID Metadata Document, used where the server takes one. */
  readonly clientMetadataUrl?: string;
  readonly scopes?: readonly string[];
}
export interface McpToolFilter {
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
}
export const MCP_MAX_TIMEOUT_SECONDS = 600;
export interface McpServerSetting {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly discovery?:
    | { readonly strategy: "all" | "on-demand" }
    | { readonly strategy: "pinned"; readonly tools: readonly string[] };
  /** Explicit user command names (without slash) mapped to server prompt names. */
  readonly promptCommands?: Readonly<Record<string, string>>;
  /** Per-server limit on connecting and on each request, replacing the global one. */
  readonly timeoutSeconds?: number;
  /** Which of the server's tools the model may see: only `include` when set, never `exclude`. */
  readonly tools?: McpToolFilter;
  readonly transport:
    | {
        readonly kind: "stdio";
        readonly command: string;
        readonly argv: readonly string[];
        /**
         * Names of the environment variables the server receives. The values are secrets kept in
         * the private credential store, never in the settings files.
         */
        readonly env?: readonly string[];
        readonly protocolVersion?: McpServerProtocolVersion;
      }
    | {
        readonly kind: "remote";
        readonly url: string;
        /** Explicit consent to connect to private/local HTTPS addresses. */
        readonly allowPrivateAddresses?: boolean;
        /**
         * OAuth sign-in preferences. `clientId` is for authorization servers without dynamic
         * client registration; `scopes` override what the server advertises.
         */
        readonly oauth?: McpOAuthSetting;
        /**
         * Names of extra request headers the server receives. The values are secrets kept in the
         * private credential store, never in the settings files.
         */
        readonly headers?: readonly string[];
        readonly protocolVersion?: McpServerProtocolVersion;
      };
}
type Servers = Readonly<Record<string, McpServerSetting>>;
interface McpSettingsSnapshot {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly global: Servers;
  readonly projects: Readonly<Record<string, Servers>>;
  readonly profiles: Readonly<Record<string, Servers>>;
}
export interface EffectiveMcpSettings {
  readonly revision: number;
  readonly servers: Readonly<
    Record<string, { readonly definition: McpServerSetting; readonly source: McpSettingsScope }>
  >;
}
export type McpSettingsMutation =
  | { readonly status: "conflict"; readonly revision: number }
  | { readonly status: "updated" | "unchanged"; readonly revision: number };
export interface McpSettingsTarget {
  readonly scope: McpSettingsScope;
  readonly workspaceIdentity: string;
  readonly profileId: string;
}
function object(value: unknown): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new TypeError("MCP settings require an object");
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new TypeError("unsupported MCP settings field");
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.length || value.length > 4096 || value.includes("\0"))
    throw new TypeError("invalid MCP settings string");
  return value;
}
function profileIdentity(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256 || value.includes("\0"))
    throw new TypeError("invalid MCP profile identity");
  return value;
}
function identity(value: unknown): string {
  const result = text(value);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(result))
    throw new TypeError("invalid MCP settings identity");
  return result;
}
export function parseMcpDiscoverySetting(
  value: unknown,
): NonNullable<McpServerSetting["discovery"]> {
  const configured = object(value);
  const strategy = configured["strategy"];
  if (strategy === "pinned") {
    keys(configured, ["strategy", "tools"]);
    if (!Array.isArray(configured["tools"]) || configured["tools"].length > 500)
      throw new TypeError("invalid MCP pinned tools");
    const tools = configured["tools"].map((name: unknown) => text(name));
    if (new Set(tools).size !== tools.length) throw new TypeError("duplicate MCP pinned tool");
    return Object.freeze({ strategy, tools: Object.freeze(tools) });
  }
  keys(configured, ["strategy"]);
  if (strategy !== "all" && strategy !== "on-demand")
    throw new TypeError("invalid MCP discovery strategy");
  return Object.freeze({ strategy });
}
/** Variable names a stdio server receives: portable identifiers, at most 64, distinct ignoring case. */
function envNames(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 64) throw new TypeError("invalid MCP env");
  const names = value.map((name: unknown) => {
    if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(name))
      throw new TypeError("invalid MCP env name");
    return name;
  });
  if (new Set(names.map((name) => name.toLowerCase())).size !== names.length)
    throw new TypeError("duplicate MCP env name");
  return Object.freeze(names);
}
/** Extra header names: valid tokens the transport does not own, at most 32, distinct ignoring case. */
function headerNames(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 32) throw new TypeError("invalid MCP headers");
  const names = value.map((name: unknown) => {
    if (typeof name !== "string" || !isCustomMcpHeaderName(name))
      throw new TypeError("invalid MCP header name");
    return name;
  });
  if (new Set(names.map((name) => name.toLowerCase())).size !== names.length)
    throw new TypeError("duplicate MCP header name");
  return Object.freeze(names);
}
export function parseMcpToolFilter(value: unknown): McpToolFilter {
  const input = object(value);
  keys(input, ["include", "exclude"]);
  const list = (each: unknown): readonly string[] | undefined => {
    if (each === undefined) return undefined;
    if (!Array.isArray(each) || each.length > 500) throw new TypeError("invalid MCP tool filter");
    const names = each.map((name: unknown) => text(name));
    if (new Set(names).size !== names.length) throw new TypeError("duplicate MCP tool filter name");
    return Object.freeze(names);
  };
  const include = list(input["include"]);
  const exclude = list(input["exclude"]);
  return Object.freeze({
    ...(include === undefined || include.length === 0 ? {} : { include }),
    ...(exclude === undefined || exclude.length === 0 ? {} : { exclude }),
  });
}
/** The tools of `names` the filter lets through. */
export function filterMcpTools(
  names: readonly string[],
  filter: McpToolFilter | undefined,
): readonly string[] {
  if (!filter) return names;
  return names.filter(
    (name) => (filter.include?.includes(name) ?? true) && !filter.exclude?.includes(name),
  );
}
function oauthSetting(value: unknown): McpOAuthSetting {
  const input = object(value);
  keys(input, ["clientId", "clientMetadataUrl", "scopes"]);
  const clientId = input["clientId"] === undefined ? undefined : text(input["clientId"]);
  const clientMetadataUrl =
    input["clientMetadataUrl"] === undefined ? undefined : text(input["clientMetadataUrl"]);
  if (clientMetadataUrl !== undefined) {
    const url = URL.parse(clientMetadataUrl);
    if (
      url?.protocol !== "https:" ||
      url.pathname === "/" ||
      url.hash ||
      url.username ||
      url.password
    )
      throw new TypeError("invalid MCP OAuth client metadata URL");
  }
  const scopes = input["scopes"];
  if (scopes !== undefined && (!Array.isArray(scopes) || scopes.length > 32))
    throw new TypeError("invalid MCP OAuth scopes");
  return Object.freeze({
    ...(clientId === undefined ? {} : { clientId }),
    ...(clientMetadataUrl === undefined ? {} : { clientMetadataUrl }),
    ...(scopes === undefined
      ? {}
      : { scopes: Object.freeze(scopes.map((scope: unknown) => text(scope))) }),
  });
}
export function parseMcpServerSetting(value: unknown): McpServerSetting {
  const input = object(value);
  keys(input, [
    "id",
    "name",
    "enabled",
    "transport",
    "promptCommands",
    "discovery",
    "timeoutSeconds",
    "tools",
  ]);
  const timeoutSeconds = input["timeoutSeconds"];
  if (
    timeoutSeconds !== undefined &&
    (!Number.isSafeInteger(timeoutSeconds) ||
      (timeoutSeconds as number) < 1 ||
      (timeoutSeconds as number) > MCP_MAX_TIMEOUT_SECONDS)
  )
    throw new TypeError("invalid MCP timeout");
  const toolFilter = input["tools"] === undefined ? undefined : parseMcpToolFilter(input["tools"]);
  const limits = {
    ...(timeoutSeconds === undefined ? {} : { timeoutSeconds: timeoutSeconds as number }),
    ...(toolFilter === undefined || Object.keys(toolFilter).length === 0
      ? {}
      : { tools: toolFilter }),
  };
  const discovery =
    input["discovery"] === undefined ? undefined : parseMcpDiscoverySetting(input["discovery"]);
  let promptCommands: Readonly<Record<string, string>> | undefined;
  if (input["promptCommands"] !== undefined) {
    const entries = Object.entries(object(input["promptCommands"]));
    if (entries.length > 32) throw new TypeError("too many MCP prompt commands");
    const commands: Record<string, string> = Object.create(null);
    for (const [command, prompt] of entries) {
      if (!/^[a-z][a-z0-9_-]{0,63}$/u.test(command))
        throw new TypeError("invalid MCP prompt command");
      commands[command] = text(prompt);
    }
    promptCommands = Object.freeze(commands);
  }
  const id = identity(input["id"]);
  const name = text(input["name"]);
  if (typeof input["enabled"] !== "boolean") throw new TypeError("MCP enabled must be boolean");
  const transport = object(input["transport"]);
  const protocolVersion = transport["protocolVersion"];
  if (protocolVersion !== undefined && !isMcpServerProtocolVersion(protocolVersion))
    throw new TypeError("unsupported MCP protocol revision");
  if (transport["kind"] === "stdio") {
    keys(transport, ["kind", "command", "argv", "env", "protocolVersion"]);
    const command = text(transport["command"]);
    if (!isAbsolute(command)) throw new TypeError("MCP command must be absolute");
    if (!Array.isArray(transport["argv"]) || transport["argv"].length > 128)
      throw new TypeError("invalid MCP argv");
    const argv = transport["argv"].map((arg: unknown) => {
      if (arg === "") return "";
      return text(arg);
    });
    const env = transport["env"] === undefined ? undefined : envNames(transport["env"]);
    return Object.freeze({
      id,
      name,
      enabled: input["enabled"],
      ...(promptCommands === undefined ? {} : { promptCommands }),
      ...(discovery === undefined ? {} : { discovery }),
      ...limits,
      transport: Object.freeze({
        kind: "stdio",
        command,
        argv: Object.freeze(argv),
        ...(env === undefined || env.length === 0 ? {} : { env }),
        ...(protocolVersion === undefined ? {} : { protocolVersion }),
      }),
    });
  }
  keys(transport, ["kind", "url", "protocolVersion", "allowPrivateAddresses", "oauth", "headers"]);
  const headers =
    transport["headers"] === undefined ? undefined : headerNames(transport["headers"]);
  const allowPrivateAddresses = transport["allowPrivateAddresses"];
  if (allowPrivateAddresses !== undefined && typeof allowPrivateAddresses !== "boolean")
    throw new TypeError("MCP allowPrivateAddresses must be boolean");
  const oauth = transport["oauth"] === undefined ? undefined : oauthSetting(transport["oauth"]);
  if (transport["kind"] !== "remote") throw new TypeError("invalid MCP transport");
  const url = text(transport["url"]);
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new TypeError("invalid MCP endpoint");
  return Object.freeze({
    id,
    name,
    enabled: input["enabled"],
    ...(promptCommands === undefined ? {} : { promptCommands }),
    ...(discovery === undefined ? {} : { discovery }),
    ...limits,
    transport: Object.freeze({
      kind: "remote",
      url,
      ...(allowPrivateAddresses === undefined ? {} : { allowPrivateAddresses }),
      ...(oauth === undefined ? {} : { oauth }),
      ...(headers === undefined || headers.length === 0 ? {} : { headers }),
      ...(protocolVersion === undefined ? {} : { protocolVersion }),
    }),
  });
}
function servers(value: unknown): Servers {
  const entries = Object.entries(object(value));
  if (entries.length > 128) throw new TypeError("too many MCP servers");
  const result: Record<string, McpServerSetting> = Object.create(null);
  for (const [id, entry] of entries) {
    const setting = parseMcpServerSetting(entry);
    if (identity(id) !== setting.id) throw new TypeError("MCP server identity mismatch");
    result[id] = setting;
  }
  return Object.freeze(result);
}
function workspace(value: string): string {
  if (!isAbsolute(value) || value.includes("\0") || resolve(value) !== value)
    throw new TypeError("invalid MCP workspace identity");
  return value;
}
function scoped(value: unknown, project: boolean): Readonly<Record<string, Servers>> {
  const entries = Object.entries(object(value));
  if (entries.length > 256) throw new TypeError("too many MCP scopes");
  const result: Record<string, Servers> = Object.create(null);
  for (const [id, entry] of entries)
    result[project ? workspace(id) : profileIdentity(id)] = servers(entry);
  return Object.freeze(result);
}
function snapshot(value: unknown): McpSettingsSnapshot {
  const input = object(value);
  keys(input, ["schemaVersion", "revision", "global", "projects", "profiles"]);
  if (
    input["schemaVersion"] !== 1 ||
    !Number.isSafeInteger(input["revision"]) ||
    (input["revision"] as number) < 0
  )
    throw new TypeError("invalid MCP settings version or revision");
  return Object.freeze({
    schemaVersion: 1,
    revision: input["revision"] as number,
    global: servers(input["global"]),
    projects: scoped(input["projects"], true),
    profiles: scoped(input["profiles"], false),
  });
}
export function resolveEffectiveMcpSettings(
  value: McpSettingsSnapshot,
  workspaceIdentity: string,
  profileId: string,
): EffectiveMcpSettings {
  workspace(workspaceIdentity);
  profileIdentity(profileId);
  const result: Record<string, { definition: McpServerSetting; source: McpSettingsScope }> =
    Object.create(null);
  for (const [source, entries] of [
    ["global", value.global],
    ["project", value.projects[workspaceIdentity]],
    ["profile", value.profiles[profileId]],
  ] as const) {
    for (const [id, definition] of Object.entries(entries ?? {}))
      result[id] = Object.freeze({ definition, source });
  }
  return Object.freeze({ revision: value.revision, servers: Object.freeze(result) });
}
export class McpSettingsStore {
  readonly #path: string;
  constructor(input: { readonly rootDirectory: string; readonly workspaceDirectory: string }) {
    if (!isAbsolute(input.rootDirectory) || input.rootDirectory.includes("\0"))
      throw new TypeError("invalid MCP settings root");
    this.#path = join(
      openPrivateSubdirectory(resolve(input.rootDirectory), input.workspaceDirectory, "mcp"),
      "settings.json",
    );
  }
  read(): McpSettingsSnapshot {
    const value = readPrivateJson(this.#path, 64 * 1024);
    return snapshot(
      value === undefined
        ? { schemaVersion: 1, revision: 0, global: {}, projects: {}, profiles: {} }
        : value,
    );
  }
  set(target: McpSettingsTarget, expectedRevision: number, value: unknown): McpSettingsMutation {
    const server = parseMcpServerSetting(value);
    if (target.scope !== "profile" && Object.keys(server.promptCommands ?? {}).length)
      throw new TypeError("MCP prompt commands require profile settings");
    return this.#change(target, expectedRevision, server.id, server);
  }
  clear(
    target: McpSettingsTarget,
    expectedRevision: number,
    serverId: string,
  ): McpSettingsMutation {
    return this.#change(target, expectedRevision, identity(serverId));
  }
  #change(
    target: McpSettingsTarget,
    expectedRevision: number,
    id: string,
    server?: McpServerSetting,
  ): McpSettingsMutation {
    workspace(target.workspaceIdentity);
    profileIdentity(target.profileId);
    if (
      !["global", "project", "profile"].includes(target.scope) ||
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0
    )
      throw new TypeError("invalid MCP settings mutation");
    return withPrivateFileLock(this.#path, () => {
      const current = this.read();
      if (current.revision !== expectedRevision)
        return { status: "conflict", revision: current.revision };
      const projects: Record<string, Servers> = Object.assign(
        Object.create(null),
        current.projects,
      );
      const profiles: Record<string, Servers> = Object.assign(
        Object.create(null),
        current.profiles,
      );
      const map = target.scope === "project" ? projects : profiles;
      const key = target.scope === "project" ? target.workspaceIdentity : target.profileId;
      const previous = target.scope === "global" ? current.global : (map[key] ?? {});
      const next = { ...previous };
      if (server) next[id] = server;
      else Reflect.deleteProperty(next, id);
      if (JSON.stringify(previous) === JSON.stringify(next))
        return { status: "unchanged", revision: current.revision };
      if (current.revision === Number.MAX_SAFE_INTEGER)
        throw new RangeError("MCP settings revision exhausted");
      if (target.scope !== "global") {
        if (Object.keys(next).length) map[key] = next;
        else Reflect.deleteProperty(map, key);
      }
      const updated = snapshot({
        schemaVersion: 1,
        revision: current.revision + 1,
        global: target.scope === "global" ? next : current.global,
        projects,
        profiles,
      });
      writePrivateJsonAtomic(this.#path, updated, 64 * 1024);
      return { status: "updated", revision: updated.revision };
    });
  }
}
