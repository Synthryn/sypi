import type { McpConnectionStatus } from "../../../runtime/src/mcp/connection-runtime.ts";
import { isAbsolute } from "node:path";
import {
  isMcpServerProtocolVersion,
  MCP_MAX_TIMEOUT_SECONDS,
  parseMcpDiscoverySetting,
  parseMcpToolFilter,
  type EffectiveMcpSettings,
  type McpServerSetting,
  type McpSettingsMutation,
  type McpSettingsScope,
} from "../../../runtime/src/mcp/settings.ts";
import { isCustomMcpHeaderName } from "../../../runtime/src/mcp/header-names.ts";
import { resultObject } from "./wire.ts";

function mcpObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const input = resultObject(value);
  if (Object.keys(input).length !== keys.length || keys.some((key) => !Object.hasOwn(input, key)))
    throw new Error("private runtime returned invalid MCP settings");
  return input;
}
function mcpString(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 4096 && !value.includes("\0")
  );
}
export function mcpRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
export function mcpMutation(value: unknown): McpSettingsMutation {
  const input = mcpObject(value, ["status", "revision"]);
  const status = input["status"];
  const revision = input["revision"];
  if (
    (status !== "updated" && status !== "unchanged" && status !== "conflict") ||
    !mcpRevision(revision)
  )
    throw new Error("private runtime returned an invalid MCP mutation");
  return Object.freeze({ status, revision });
}
function mcpServer(value: unknown): McpServerSetting {
  const rawSetting = resultObject(value);
  const input = mcpObject(value, [
    "id",
    "name",
    "enabled",
    "transport",
    ...(Object.hasOwn(rawSetting, "promptCommands") ? ["promptCommands"] : []),
    ...(Object.hasOwn(rawSetting, "discovery") ? ["discovery"] : []),
    ...(Object.hasOwn(rawSetting, "timeoutSeconds") ? ["timeoutSeconds"] : []),
    ...(Object.hasOwn(rawSetting, "tools") ? ["tools"] : []),
  ]);
  const timeoutSeconds = input["timeoutSeconds"];
  if (
    timeoutSeconds !== undefined &&
    (typeof timeoutSeconds !== "number" ||
      !Number.isSafeInteger(timeoutSeconds) ||
      timeoutSeconds < 1 ||
      timeoutSeconds > MCP_MAX_TIMEOUT_SECONDS)
  )
    throw new Error("private runtime returned an invalid MCP timeout");
  const tools = Object.hasOwn(input, "tools") ? parseMcpToolFilter(input["tools"]) : undefined;
  const limits = {
    ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
    ...(tools === undefined ? {} : { tools }),
  };
  const discovery = Object.hasOwn(input, "discovery")
    ? parseMcpDiscoverySetting(input["discovery"])
    : undefined;
  let promptCommands: Readonly<Record<string, string>> | undefined;
  if (Object.hasOwn(input, "promptCommands")) {
    const commands = resultObject(input["promptCommands"]);
    const checked: Record<string, string> = {};
    if (Object.keys(commands).length > 32)
      throw new Error("private runtime returned invalid MCP prompt commands");
    for (const [command, prompt] of Object.entries(commands)) {
      if (!/^[a-z][a-z0-9_-]{0,63}$/u.test(command) || !mcpString(prompt))
        throw new Error("private runtime returned invalid MCP prompt commands");
      checked[command] = prompt;
    }
    promptCommands = Object.freeze(checked);
  }
  const id = input["id"];
  const name = input["name"];
  const enabled = input["enabled"];
  if (
    typeof id !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id) ||
    !mcpString(name) ||
    typeof enabled !== "boolean"
  )
    throw new Error("private runtime returned an invalid MCP server");
  const raw = resultObject(input["transport"]);
  const protocolVersion = raw["protocolVersion"];
  if (protocolVersion !== undefined && !isMcpServerProtocolVersion(protocolVersion))
    throw new Error("private runtime returned an unsupported MCP revision");
  if (raw["kind"] === "stdio") {
    const transport = mcpObject(raw, [
      "kind",
      "command",
      "argv",
      ...(raw["env"] === undefined ? [] : ["env"]),
      ...(protocolVersion === undefined ? [] : ["protocolVersion"]),
    ]);
    const command = transport["command"];
    const argv = transport["argv"];
    const env = transport["env"];
    if (
      !mcpString(command) ||
      !isAbsolute(command) ||
      !Array.isArray(argv) ||
      argv.length > 128 ||
      argv.some((arg: unknown) => arg !== "" && !mcpString(arg)) ||
      (env !== undefined &&
        (!Array.isArray(env) ||
          env.length > 64 ||
          env.some(
            (each: unknown) =>
              typeof each !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(each),
          )))
    )
      throw new Error("private runtime returned an invalid MCP command");
    return Object.freeze({
      id,
      name,
      enabled,
      ...(promptCommands === undefined ? {} : { promptCommands }),
      ...(discovery === undefined ? {} : { discovery }),
      ...limits,
      transport: Object.freeze({
        kind: "stdio",
        command,
        argv: Object.freeze(argv),
        ...(env === undefined ? {} : { env: Object.freeze(env) }),
        ...(protocolVersion === undefined ? {} : { protocolVersion }),
      }),
    });
  }
  const transport = mcpObject(raw, [
    "kind",
    "url",
    ...(raw["headers"] === undefined ? [] : ["headers"]),
    ...(protocolVersion === undefined ? [] : ["protocolVersion"]),
  ]);
  const headers = transport["headers"];
  if (
    headers !== undefined &&
    (!Array.isArray(headers) ||
      headers.length > 32 ||
      headers.some((each: unknown) => typeof each !== "string" || !isCustomMcpHeaderName(each)))
  )
    throw new Error("private runtime returned invalid MCP headers");
  const url = transport["url"];
  if (transport["kind"] !== "remote" || !mcpString(url))
    throw new Error("private runtime returned an invalid MCP endpoint");
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new Error("private runtime returned an invalid MCP endpoint");
  return Object.freeze({
    id,
    name,
    enabled,
    ...(promptCommands === undefined ? {} : { promptCommands }),
    ...(discovery === undefined ? {} : { discovery }),
    ...limits,
    transport: Object.freeze({
      kind: "remote",
      url,
      ...(headers === undefined ? {} : { headers: Object.freeze(headers) }),
      ...(protocolVersion === undefined ? {} : { protocolVersion }),
    }),
  });
}
export function mcpConnections(value: unknown, profileId: string): readonly McpConnectionStatus[] {
  if (!Array.isArray(value) || value.length > 384)
    throw new Error("private runtime returned invalid MCP connections");
  const ids = new Set<string>();
  return Object.freeze(
    value.map((row: unknown) => {
      // `toolNames` is additive: a runtime that predates it simply lists none.
      const { toolNames: offered, hiddenTools: filtered, ...rest } = resultObject(row);
      const entry = mcpObject(rest, [
        "profileId",
        "serverId",
        "status",
        "tools",
        "protocolVersion",
        "commandOutcome",
        "excludedTools",
        "stalePinnedTools",
      ]);
      const toolNames = offered ?? [];
      const hiddenTools = filtered ?? [];
      const serverId = entry["serverId"];
      const status = entry["status"];
      const tools = entry["tools"];
      const commandOutcome = entry["commandOutcome"];
      const excludedTools = entry["excludedTools"];
      const stalePinnedTools = entry["stalePinnedTools"];
      if (
        entry["profileId"] !== profileId ||
        !mcpString(serverId) ||
        ids.has(serverId) ||
        (status !== "connecting" &&
          status !== "connected" &&
          status !== "disconnected" &&
          status !== "unavailable") ||
        (commandOutcome !== "not-applicable" &&
          commandOutcome !== "not-started" &&
          commandOutcome !== "running" &&
          commandOutcome !== "completed" &&
          commandOutcome !== "unknown") ||
        !Array.isArray(toolNames) ||
        toolNames.length > 500 ||
        toolNames.some((name: unknown) => !mcpString(name)) ||
        !Array.isArray(hiddenTools) ||
        hiddenTools.length > 500 ||
        hiddenTools.some((name: unknown) => !mcpString(name)) ||
        !Array.isArray(excludedTools) ||
        excludedTools.length > 500 ||
        excludedTools.some((name: unknown) => !mcpString(name)) ||
        (stalePinnedTools !== null &&
          (!Array.isArray(stalePinnedTools) ||
            stalePinnedTools.length > 500 ||
            stalePinnedTools.some((name: unknown) => !mcpString(name)) ||
            new Set(stalePinnedTools).size !== stalePinnedTools.length)) ||
        typeof tools !== "number" ||
        !Number.isSafeInteger(tools) ||
        tools < 0 ||
        tools > 500 ||
        !isMcpServerProtocolVersion(entry["protocolVersion"])
      )
        throw new Error("private runtime returned invalid MCP connection identity or state");
      ids.add(serverId);
      return Object.freeze({
        profileId,
        serverId,
        status,
        tools,
        toolNames: Object.freeze([...toolNames]),
        hiddenTools: Object.freeze([...hiddenTools]),
        commandOutcome,
        excludedTools: Object.freeze([...excludedTools]),
        stalePinnedTools: stalePinnedTools === null ? null : Object.freeze([...stalePinnedTools]),
        protocolVersion: entry["protocolVersion"],
      });
    }),
  );
}

export function mcpSettings(value: unknown): EffectiveMcpSettings {
  const input = mcpObject(value, ["revision", "servers"]);
  const revision = input["revision"];
  const entries = Object.entries(resultObject(input["servers"]));
  if (!mcpRevision(revision) || entries.length > 384)
    throw new Error("private runtime returned invalid MCP settings");
  const servers: Record<string, { definition: McpServerSetting; source: McpSettingsScope }> =
    Object.create(null);
  for (const [id, serverValue] of entries) {
    const entry = mcpObject(serverValue, ["definition", "source"]);
    const serverDefinition = mcpServer(entry["definition"]);
    const source = entry["source"];
    if (
      serverDefinition.id !== id ||
      (source !== "global" && source !== "project" && source !== "profile")
    )
      throw new Error("private runtime returned an invalid MCP source");
    servers[id] = Object.freeze({ definition: serverDefinition, source });
  }
  return Object.freeze({ revision, servers: Object.freeze(servers) });
}
