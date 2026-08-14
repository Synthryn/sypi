/**
 * Capability discovery model: skills, MCP servers, commands, tools, hooks and
 * extensions imported from other agent harnesses' config dirs. SyPi-native
 * configuration always wins on name collisions (see priorities.ts).
 *
 * Scanning is read-only and never throws: every failure is recorded as a
 * DiscoveryIssue. Nothing here loads, executes or writes anything.
 */

export type HarnessSourceId =
  | "claude"
  | "codex"
  | "gemini"
  | "opencode"
  | "cursor"
  | "windsurf"
  | "cline"
  | "github"
  | "vscode"
  | "mcp-json";

export type CapabilityScope = "project" | "user";

/** Fixed precedence order; higher wins on name collisions. */
export interface CapabilityBase {
  /** Stable identity within a kind; dedupe is first-wins on this name. */
  name: string;
  /** Harness the item came from. */
  source: HarnessSourceId;
  scope: CapabilityScope;
  priority: number;
  /** Absolute path to the file or dir the item was discovered at. */
  path: string;
  /** Set by dedupeCapabilities when a higher-priority item owns the name. */
  shadowed?: boolean;
}

export interface SkillCapability extends CapabilityBase {
  kind: "skill";
  description?: string;
  /** Parsed YAML frontmatter of the SKILL.md, when present. */
  frontmatter?: Record<string, unknown>;
}

export interface McpTransport {
  type: "stdio" | "http" | "sse";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  /** Environment variable containing a bearer token, resolved only on request. */
  bearerTokenEnvVar?: string;
}

export interface McpCapability extends CapabilityBase {
  kind: "mcp";
  transport: McpTransport;
  /** Config file the entry was read from (provenance). */
  configFile: string;
  enabled?: boolean;
}

export type CommandFormat = "markdown" | "exec" | "rules" | "instructions";

export interface CommandCapability extends CapabilityBase {
  kind: "command";
  format: CommandFormat;
}

export interface ToolCapability extends CapabilityBase {
  kind: "tool";
  format: "exec" | "ts" | "js";
}

export interface HookCapability extends CapabilityBase {
  kind: "hook";
  event: "pre" | "post";
  shell?: string;
}

export interface ExtensionCapability extends CapabilityBase {
  kind: "extension";
  manifest?: Record<string, unknown>;
}

export type Capability =
  | SkillCapability
  | McpCapability
  | CommandCapability
  | ToolCapability
  | HookCapability
  | ExtensionCapability;

export type DiscoveryIssueCode =
  | "unreadable-dir"
  | "unreadable-file"
  | "skipped-file"
  | "malformed-config"
  | "unparsable-entry";

export interface DiscoveryIssue {
  source: HarnessSourceId;
  scope?: CapabilityScope;
  path?: string;
  code: DiscoveryIssueCode;
  message: string;
}

export interface DiscoveryScan {
  skills: SkillCapability[];
  mcp: McpCapability[];
  commands: CommandCapability[];
  tools: ToolCapability[];
  hooks: HookCapability[];
  extensions: ExtensionCapability[];
  issues: DiscoveryIssue[];
}

/** Precedence + identity shared by every capability in one array slice. */
export interface CapabilityOrigin {
  source: HarnessSourceId;
  scope: CapabilityScope;
  priority: number;
}

export interface ScanOptions {
  /** Project root for project-scope discovery; walk-ups start here. */
  cwd: string;
  /** User home; user-scope harness dirs hang off it. */
  homeDir: string;
  /**
   * Environment for ${VAR} expansion and harness dir overrides
   * (CLAUDE_CONFIG_DIR, COPILOT_HOME). When omitted, process.env is used so
   * real invocations honor the overrides without extra plumbing.
   */
  env?: Readonly<Record<string, string | undefined>>;
}

export function emptyScan(): DiscoveryScan {
  return {
    skills: [],
    mcp: [],
    commands: [],
    tools: [],
    hooks: [],
    extensions: [],
    issues: [],
  };
}
