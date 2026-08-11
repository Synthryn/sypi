/**
 * Shared normalization for MCP server entries across harnesses. Handles the
 * canonical mcpServers shape plus per-harness aliases: codex env_vars /
 * http_headers / bearer_token_env_var, opencode environment and
 * string-or-list command. ${VAR} references in command/args/env/cwd are
 * expanded via the scan environment. A bearer_token_env_var whose variable
 * resolves in the scan environment becomes an Authorization header; when the
 * variable is not resolvable at scan time the header is omitted so the later
 * wiring lane can inject it at runtime. Malformed entries become
 * unparsable-entry issues — never throws.
 */
import { isRecord, type FinderContext } from "./context.ts";
import type { CapabilityOrigin, DiscoveryIssue, McpCapability, McpTransport } from "./types.ts";

export interface NormalizeMcpOptions {
  /** Absolute config path retained on the capability and any parse issues. */
  configFile: string;
  /** Explicit transport type; wins over inference (raw.type is also honored). */
  transportType?: "stdio" | "sse" | "http";
  /** Transport to assign when only a url is present (default http). */
  urlInfer?: "http" | "sse";
}

export function normalizeMcpEntry(
  name: string,
  raw: Readonly<Record<string, unknown>>,
  origin: CapabilityOrigin,
  ctx: FinderContext,
  options: NormalizeMcpOptions,
): McpCapability | undefined {
  const recordIssue = (code: DiscoveryIssue["code"], message: string): void => {
    ctx.issues.push({
      source: origin.source,
      scope: origin.scope,
      path: options.configFile,
      code,
      message,
    });
  };

  const { command, args } = collectCommand(raw, ctx.expand);
  const env = collectEnvMap(raw, ctx.expand);
  const cwd = typeof raw["cwd"] === "string" ? ctx.expand(raw["cwd"]) : undefined;
  const url = typeof raw["url"] === "string" ? raw["url"] : undefined;
  const headers = collectHeaders(raw);
  const bearerVar = raw["bearer_token_env_var"];
  if (typeof bearerVar === "string" && bearerVar !== "") {
    const token = ctx.env[bearerVar];
    if (token !== undefined && token !== "") headers["Authorization"] = `Bearer ${token}`;
  }

  const rawType = raw["type"];
  const explicitType = isTransportType(rawType)
    ? rawType
    : isTransportType(options.transportType)
      ? options.transportType
      : undefined;

  let transportType: "stdio" | "http" | "sse";
  if (explicitType !== undefined) {
    transportType = explicitType;
  } else if (url !== undefined) {
    transportType = options.urlInfer ?? "http";
  } else if (command !== undefined) {
    transportType = "stdio";
  } else {
    recordIssue("unparsable-entry", `mcp server "${name}" has neither a url nor a command`);
    return undefined;
  }

  if (transportType !== "stdio" && url === undefined) {
    recordIssue("unparsable-entry", `mcp server "${name}" is ${transportType} but has no url`);
    return undefined;
  }
  if (transportType === "stdio" && command === undefined) {
    recordIssue("unparsable-entry", `mcp server "${name}" is stdio but has no command`);
    return undefined;
  }

  const transport: McpTransport = { type: transportType };
  if (command !== undefined) transport.command = command;
  if (args !== undefined && args.length > 0) transport.args = args;
  if (env !== undefined) transport.env = env;
  if (cwd !== undefined) transport.cwd = cwd;
  if (url !== undefined) transport.url = url;
  if (Object.keys(headers).length > 0) transport.headers = headers;

  const enabled = raw["enabled"];
  return {
    kind: "mcp",
    name,
    source: origin.source,
    scope: origin.scope,
    priority: origin.priority,
    path: options.configFile,
    configFile: options.configFile,
    transport,
    ...(typeof enabled === "boolean" ? { enabled } : {}),
  };
}

function isTransportType(value: unknown): value is "stdio" | "sse" | "http" {
  return value === "stdio" || value === "sse" || value === "http";
}

function collectCommand(
  raw: Readonly<Record<string, unknown>>,
  expand: (value: string) => string,
): { command?: string; args?: string[] } {
  const rawCommand = raw["command"];
  if (Array.isArray(rawCommand)) {
    const parts = rawCommand.filter((part): part is string => typeof part === "string").map(expand);
    if (parts.length === 0) {
      const args = collectStringArray(raw["args"], expand);
      return args === undefined ? {} : { args };
    }
    const extraArgs = collectStringArray(raw["args"], expand) ?? [];
    const command = parts[0];
    if (command === undefined) return extraArgs.length === 0 ? {} : { args: extraArgs };
    const rest = parts.slice(1);
    const args = rest.length > 0 || extraArgs.length > 0 ? [...rest, ...extraArgs] : undefined;
    return {
      command,
      ...(args === undefined ? {} : { args }),
    };
  }
  if (typeof rawCommand === "string") {
    const args = collectStringArray(raw["args"], expand);
    return {
      command: expand(rawCommand),
      ...(args === undefined ? {} : { args }),
    };
  }
  const args = collectStringArray(raw["args"], expand);
  return args === undefined ? {} : { args };
}

function collectStringArray(
  value: unknown,
  expand: (value: string) => string,
): string[] | undefined {
  if (typeof value === "string") return [expand(value)];
  if (!Array.isArray(value)) return undefined;
  const parts = value.filter((part): part is string => typeof part === "string").map(expand);
  return parts.length > 0 ? parts : undefined;
}

function collectEnvMap(
  raw: Readonly<Record<string, unknown>>,
  expand: (value: string) => string,
): Record<string, string> | undefined {
  const merged: Record<string, string> = {};
  // codex uses env/env_vars, opencode uses env/environment.
  for (const key of ["env", "env_vars", "environment"]) {
    const value = raw[key];
    if (!isRecord(value)) continue;
    for (const [envKey, envValue] of Object.entries(value)) {
      if (typeof envValue === "string") merged[envKey] = expand(envValue);
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function collectHeaders(raw: Readonly<Record<string, unknown>>): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const key of ["headers", "http_headers"]) {
    const value = raw[key];
    if (!isRecord(value)) continue;
    for (const [headerKey, headerValue] of Object.entries(value)) {
      if (typeof headerValue === "string") headers[headerKey] = headerValue;
    }
  }
  return headers;
}
