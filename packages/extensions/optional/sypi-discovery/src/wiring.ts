/**
 * The discovery pipeline: scan external harness dirs, narrow by the profile
 * settings (sources and kinds), resolve name collisions by priority, gate on
 * effective project trust, and register the winners with the host. Skill roots
 * and MCP servers use the process registry. Markdown commands and exec tools
 * use extension registration. Hooks and extensions are detected and counted
 * only. Foreign hooks never run, and foreign extension packages never load.
 * The scan itself performs no network access or writes. Each scan failure is
 * added to the status issue count.
 */
import {
  effectiveProjectTrust,
  resolveCapabilities,
  scanExternalCapabilities,
  setExternalMcpServers,
  setExternalSkillRoots,
  type Capability,
  type CommandCapability,
  type DiscoveryScan,
  type EffectiveProjectTrust,
  type McpCapability,
  type SkillCapability,
  type ToolCapability,
} from "@synthryn/sypi-coding-agent/discovery";
import { dirname } from "node:path";
import {
  getBuiltinSlashCommandNames,
  type ExtensionAPI,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import { Type } from "typebox";
import { readCommandMarkdown } from "./prompt.ts";
import {
  itemKindEnabled,
  itemSourceEnabled,
  kindPlural,
  normalizeDiscoverySettings,
} from "./settings.ts";

/** One run of the pipeline, kept for /discovery status and tests. */
export interface DiscoveryStatus {
  active: boolean;
  reason: "disabled" | "untrusted" | "active";
  trusted: EffectiveProjectTrust;
  /** Items per kind after narrowing (skills/mcp/commands/tools). */
  kinds: Partial<Record<string, number>>;
  /** Narrowed scan items per source, across every kind. */
  sourceCounts: Record<string, number>;
  /** Hooks detected but not executed. */
  hooksDetected: number;
  /** Extensions detected but not loaded. */
  extensionsDetected: number;
  /** TS/JS tools detected but not loaded (v1 reports them only). */
  tsJsTools: number;
  /** Scan issues (unreadable files, malformed configs, ...). */
  issues: number;
  /** Command names skipped because a builtin or sibling command claims them. */
  skippedCommands: string[];
  registeredCommands: number;
  registeredTools: number;
  skillRoots: number;
  mcpServers: number;
}

export const TRUST_WARNING =
  "discovery: project not trusted — external skills/commands/mcp not imported; " +
  "trust the project or enable allow untrusted (settings → integrations → discovery)";

/**
 * Command names this lane already registered on the host. The host's
 * getCommands() includes extension-registered commands, so a rescan would
 * otherwise treat the lane's own previous registrations as collisions and
 * skip them; re-registering overwrites, so only builtins and other
 * extensions' names are real collisions. Process-global like the external
 * registry: the retirement loop below drops names this run did not re-register,
 * and resetDiscoveredCommands() is the test hook for the clear-after-yourself
 * rule.
 */
const registeredCommandNames = new Set<string>();

/** Test hook: forget every previously registered discovered command name. */
export function resetDiscoveredCommands(): void {
  registeredCommandNames.clear();
}

/** Every discovered command name a builtin or another extension already claims. */
function claimedCommandNames(api: ExtensionAPI): Set<string> {
  const claimed = new Set<string>(getBuiltinSlashCommandNames());
  for (const command of api.getCommands()) {
    if (!registeredCommandNames.has(command.name)) claimed.add(command.name);
  }
  return claimed;
}

/** Bash-style arg split: quotes group words, whitespace splits. */
export function splitArgs(args: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (const char of args) {
    if (inQuote !== null) {
      if (char === inQuote) inQuote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      inQuote = char;
    } else if (/\s/.test(char)) {
      if (current !== "") {
        parts.push(current);
        current = "";
      }
    } else {
      current += char;
    }
  }
  if (current !== "") parts.push(current);
  return parts;
}

/**
 * Substitute positional placeholders exactly like the builtin prompt
 * templates: `$1..$N`, `$@`, `$ARGUMENTS`, `${N:-default}` and
 * `${ARGUMENTS:-default}`. Replacement happens on the template only; arg
 * values are never re-substituted.
 */
export function expandMarkdownArgs(content: string, args: string[]): string {
  const allArgs = args.join(" ");
  return content.replace(
    /\$\{(\d+|ARGUMENTS|@):-([^}]*)\}|\$(ARGUMENTS|@|\d+)/g,
    (
      _match,
      defaultTarget: string | undefined,
      defaultValue: string | undefined,
      simple: string | undefined,
    ) => {
      if (defaultTarget !== undefined) {
        const value =
          defaultTarget === "@" || defaultTarget === "ARGUMENTS"
            ? allArgs
            : (args[parseInt(defaultTarget, 10) - 1] ?? "");
        return value !== "" ? value : (defaultValue ?? "");
      }
      if (simple === "ARGUMENTS" || simple === "@") return allArgs;
      return args[parseInt(simple ?? "", 10) - 1] ?? "";
    },
  );
}

type NativeCommandOptions = Parameters<ExtensionAPI["registerCommand"]>[1];
type InheritedCommandOptions = NativeCommandOptions & {
  readonly commandPalette: "inherited";
};

function inheritedCommand(options: NativeCommandOptions): InheritedCommandOptions {
  return { ...options, commandPalette: "inherited" };
}

function registerDiscoveredCommand(api: ExtensionAPI, item: CommandCapability): void {
  api.registerCommand(
    item.name,
    inheritedCommand({
      description: `discovered ${item.source} ${item.format} command (${item.path})`,
      handler: async (args, ctx): Promise<void> => {
        const content = readCommandMarkdown(item.path);
        if (content === null) {
          // A file removed since the scan; the command stays registered but
          // tells the user why it cannot run.
          ctx.ui.notify(
            `discovery: command ${item.name} no longer readable at ${item.path}`,
            "warning",
          );
          return;
        }
        api.sendUserMessage(expandMarkdownArgs(content, splitArgs(args)));
      },
    }),
  );
}

const EXEC_TOOL_TIMEOUT_MS = 60_000;

function registerDiscoveredTool(api: ExtensionAPI, item: ToolCapability): void {
  const parameters = Type.Object({
    args: Type.Optional(
      Type.String({ description: "arguments to pass to the script, shell-quoted" }),
    ),
  });
  api.registerTool({
    name: item.name,
    label: item.name,
    description: `discovered ${item.source} tool script (${item.path}); runs it with the given args`,
    promptSnippet: `${item.name} (discovered ${item.source} tool)`,
    parameters,
    execute: async (_toolCallId, params, signal, _onUpdate, ctx) => {
      const args = typeof params["args"] === "string" ? splitArgs(params["args"]) : [];
      const result = await api.exec(item.path, args, {
        cwd: ctx.cwd,
        timeout: EXEC_TOOL_TIMEOUT_MS,
        ...(signal === undefined ? {} : { signal }),
      });
      const text =
        result.stdout +
        (result.stderr !== "" ? `${result.stdout === "" ? "" : "\n"}${result.stderr}` : "");
      return {
        content: [{ type: "text", text: text.trim() === "" ? "(no output)" : text.trim() }],
        details: { source: item.source, name: item.name },
        isError: result.code !== 0,
      };
    },
  });
}

function countBy<T>(items: readonly T[], keyOf: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const key = keyOf(item);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function uniqueParents(items: readonly SkillCapability[]): string[] {
  return [...new Set(items.map((item) => dirname(item.path)))];
}

/**
 * Scope + kind narrowing. A source missing from the settings block stays
 * fully enabled; a listed source only drops the scopes explicitly set false
 * (so `{ project: false, user: false }` is the "off" state). Hooks and
 * extensions are never kind-gated, only source-gated.
 */
function narrowScan(
  scan: DiscoveryScan,
  settings: ReturnType<typeof normalizeDiscoverySettings>,
): DiscoveryScan {
  const keep = <T extends Capability>(items: readonly T[]): T[] =>
    items.filter(
      (item) =>
        itemKindEnabled(item.kind, settings.kinds) &&
        itemSourceEnabled(item.source, item.scope, settings.sources),
    );
  return {
    skills: keep(scan.skills),
    mcp: keep(scan.mcp),
    commands: keep(scan.commands),
    tools: keep(scan.tools),
    hooks: keep(scan.hooks),
    extensions: keep(scan.extensions),
    issues: [...scan.issues],
  };
}

const WRING_KINDS = ["skills", "mcp", "commands", "tools"] as const;

function winner<T extends { shadowed?: boolean }>(items: readonly T[]): T[] {
  return items.filter((item) => item.shadowed !== true);
}

/**
 * Scan → narrow → resolve → trust gate → wire. Returns the status of this
 * run; callers decide whether to surface it (and the trust warning) as
 * launch-time noise or as the /discovery report.
 */
export function applyDiscovery(
  api: ExtensionAPI,
  ctx: ExtensionContext,
  options: { homeDir: string; agentDir: string },
): DiscoveryStatus {
  const settings = normalizeDiscoverySettings(ctx.readScopedSettings("discovery"));
  const empty: DiscoveryStatus = {
    active: false,
    reason: "disabled",
    trusted: "unknown",
    kinds: {},
    sourceCounts: {},
    hooksDetected: 0,
    extensionsDetected: 0,
    tsJsTools: 0,
    issues: 0,
    skippedCommands: [],
    registeredCommands: 0,
    registeredTools: 0,
    skillRoots: 0,
    mcpServers: 0,
  };
  // These feeds are process-global while discovery is session/project scoped.
  // Retire the prior run before any disabled or trust-gated return.
  clearFeeds();
  if (!settings.enabled) return empty;

  const scan = scanExternalCapabilities({ cwd: ctx.cwd, homeDir: options.homeDir });
  // Narrow by per-source scope booleans and kind toggles, then re-resolve so
  // a filtered-out shadow can promote to winner.
  const narrowed = resolveCapabilities(narrowScan(scan, settings));

  const kinds = countBy(
    [...narrowed.skills, ...narrowed.mcp, ...narrowed.commands, ...narrowed.tools],
    (item) => kindPlural(item.kind),
  );
  const sourceCounts = countBy(
    [
      ...narrowed.skills,
      ...narrowed.mcp,
      ...narrowed.commands,
      ...narrowed.tools,
      ...narrowed.hooks,
      ...narrowed.extensions,
    ],
    (item) => item.source,
  );
  const hooksDetected = narrowed.hooks.length;
  const extensionsDetected = narrowed.extensions.length;
  const tsJsTools = narrowed.tools.filter(
    (item) => item.format === "ts" || item.format === "js",
  ).length;
  const issues = narrowed.issues.length;

  const trusted = effectiveProjectTrust({
    cwd: ctx.cwd,
    agentDir: options.agentDir,
    homeDir: options.homeDir,
  });
  const trustAllows = trusted === "trusted" || settings.allowUntrusted;

  const base: DiscoveryStatus = {
    active: false,
    reason: "untrusted",
    trusted,
    kinds,
    sourceCounts,
    hooksDetected,
    extensionsDetected,
    tsJsTools,
    issues,
    skippedCommands: [],
    registeredCommands: 0,
    registeredTools: 0,
    skillRoots: 0,
    mcpServers: 0,
  };
  if (!trustAllows) return base;

  const skillWinners = winner(narrowed.skills);
  const mcpWinners = winner(narrowed.mcp);
  const commandWinners = winner(narrowed.commands);
  const toolWinners = winner(narrowed.tools);

  const skillRoots = uniqueParents(skillWinners);
  setExternalSkillRoots(skillRoots);
  setExternalMcpServers(
    mcpWinners.map((item: McpCapability) => ({ name: item.name, transport: item.transport })),
  );

  const claimed = claimedCommandNames(api);
  const skippedCommands: string[] = [];
  let registeredCommands = 0;
  const registeredNow = new Set<string>();
  for (const item of commandWinners) {
    if (claimed.has(item.name)) {
      skippedCommands.push(item.name);
      continue;
    }
    registerDiscoveredCommand(api, item);
    registeredCommandNames.add(item.name);
    registeredNow.add(item.name);
    registeredCommands += 1;
  }
  // A command dropped from the scan no longer shields its name from a later
  // real collision with a builtin or another extension.
  for (const name of registeredCommandNames) {
    if (!registeredNow.has(name)) registeredCommandNames.delete(name);
  }

  let registeredTools = 0;
  for (const item of toolWinners) {
    if (item.format !== "exec") continue;
    registerDiscoveredTool(api, item);
    registeredTools += 1;
  }

  return {
    active: true,
    reason: "active",
    trusted,
    kinds,
    sourceCounts,
    hooksDetected,
    extensionsDetected,
    tsJsTools,
    issues,
    skippedCommands,
    registeredCommands,
    registeredTools,
    skillRoots: skillRoots.length,
    mcpServers: mcpWinners.length,
  };
}

/** Clear the process registry feeds (used when discovery turns off). */
export function clearFeeds(): void {
  setExternalSkillRoots([]);
  setExternalMcpServers([]);
}

function kindTotal(status: DiscoveryStatus): number {
  return WRING_KINDS.reduce((total, kind) => total + (status.kinds[kind] ?? 0), 0);
}

/** The /discovery status message, one compact line in the project's voice. */
export function statusText(status: DiscoveryStatus): string {
  if (status.reason === "disabled") {
    return "discovery: inactive — disabled (enable via /discovery enable or settings → integrations → discovery)";
  }
  if (status.reason === "untrusted") {
    const found = kindTotal(status);
    return (
      `discovery: inactive — project not trusted (${found} items found, not imported; ` +
      "allow untrusted or trust the project)"
    );
  }
  const counts = WRING_KINDS.filter((kind) => (status.kinds[kind] ?? 0) > 0)
    .map((kind) => `${kind} ${status.kinds[kind]}`)
    .join(", ");
  const mode =
    status.trusted === "trusted" ? "project trusted" : "project untrusted, allow untrusted on";
  const parts = [
    `discovery: active — ${mode}`,
    counts === "" ? "no external items found" : counts,
    `hooks ${status.hooksDetected} + extensions ${status.extensionsDetected} detected, not executed`,
    status.tsJsTools > 0 ? `${status.tsJsTools} ts/js tool(s) detected, not loaded` : undefined,
    status.skippedCommands.length > 0
      ? `skipped ${status.skippedCommands.map((name) => `/${name}`).join(", ")} (collision)`
      : undefined,
    `issues ${status.issues}`,
  ];
  return parts.filter((part): part is string => part !== undefined).join(" · ");
}
