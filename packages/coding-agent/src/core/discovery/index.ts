/**
 * Core discovery module: import skills, MCP servers, commands, tools, hooks
 * and extensions from other agent harnesses' config dirs, with SyPi-native
 * configuration always winning on name collisions.
 *
 * Pure and read-only: no file writes, no global state, no logging, no
 * network. Every per-source failure is a DiscoveryIssue, never a throw.
 * Wiring (trust gating, feeds, settings UI) is a separate lane.
 */
export { discoveryIssueCount, dedupeCapabilities, filterEnabledSources } from "./dedupe.ts";
export { makeEnvExpander } from "./env-expand.ts";
export { parseJsonc, stripJsonc } from "./jsonc.ts";
export { normalizeMcpEntry, type NormalizeMcpOptions } from "./mcp-common.ts";
export {
  MCP_JSON_ROOT_PRIORITY,
  SOURCE_ORDER,
  SYPI_NATIVE_PRIORITY,
  compareCapabilities,
  priorityFor,
  sourceIndex,
} from "./priorities.ts";
export { resolveCapabilities, scanExternalCapabilities } from "./scan.ts";
export { isTomlTable, parseToml, TomlSyntaxError, type TomlValue } from "./toml.ts";
export {
  emptyScan,
  type Capability,
  type CapabilityBase,
  type CapabilityOrigin,
  type CapabilityScope,
  type CommandCapability,
  type CommandFormat,
  type DiscoveryIssue,
  type DiscoveryIssueCode,
  type DiscoveryScan,
  type ExtensionCapability,
  type HarnessSourceId,
  type HookCapability,
  type McpCapability,
  type McpTransport,
  type ScanOptions,
  type SkillCapability,
  type ToolCapability,
} from "./types.ts";
