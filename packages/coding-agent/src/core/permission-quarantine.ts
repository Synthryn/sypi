/**
 * Pure untrusted-content quarantine classification. Session taint state and
 * prompting belong to the lifecycle owner; this module only recognizes input
 * sources and actions that could transmit data after taint.
 */
import {
  canonicalCommandText,
  commandBase,
  type SimpleCommand,
} from "./permission-command-guard.ts";
import type { PermissionQuery } from "./permission-rules.ts";

const FILE_READ_TOOLS = new Set(["read", "grep", "find", "glob", "ls"]);

/**
 * The one model-facing MCP tool. Which server, which operation, and which remote
 * tool ride in its arguments; before the one-tool-per-domain unification each
 * remote tool was registered under its own `mcp__<server>__<tool>` name, and both
 * shapes are recognized here so a session that predates the change is still gated.
 */
const MCP_TOOL = "mcp";
const MCP_LEGACY_PREFIX = "mcp__";

/**
 * Operations that only pull content in, naming nothing but a server. Every other
 * operation carries a model-authored payload (`params`, `uri`) to the server, so
 * it is a candidate egress path.
 */
const MCP_INBOUND_OPS = new Set(["list", "schema", "resources"]);

const NETWORK_URI = /^(?:https?|ftps?|wss?|gopher):/i;

/**
 * The one resource scheme that names something on this machine. Every other scheme - including the
 * server-defined ones MCP resources are free to invent - is a destination we cannot vouch for, and
 * the URI itself is model-authored text that would travel to it.
 */
const LOCAL_URI = /^file:/i;

export interface UntrustedSourceContext {
  readonly projectTrusted: boolean;
}

export interface QuarantineState {
  readonly tainted: boolean;
  /** Every source that has reached context this session, comma-joined for display. */
  readonly source?: string;
}

/** Which server, operation, and remote tool one MCP call names. */
export interface McpCallIdentity {
  readonly server?: string;
  readonly op?: string;
  readonly tool?: string;
  readonly uri?: string;
}

/**
 * A permission query plus the discriminators the unified `mcp` tool keeps in its
 * arguments rather than its name. Optional, so any plain {@link PermissionQuery}
 * is still a valid one - but a query built without it can only fail closed.
 */
export interface QuarantineQuery extends PermissionQuery {
  readonly mcp?: McpCallIdentity;
}

export function isFileReadTool(tool: string): boolean {
  return FILE_READ_TOOLS.has(tool);
}

/** The unified `mcp` tool or a pre-unification per-server tool name. */
export function isMcpTool(tool: string): boolean {
  return tool === MCP_TOOL || tool.startsWith(MCP_LEGACY_PREFIX);
}

function stringArg(
  args: Readonly<Record<string, unknown>> | undefined,
  key: string,
): string | undefined {
  const value = args?.[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * Identify one MCP call. The unified tool carries server/op/tool in its arguments;
 * a legacy `mcp__<server>__<tool>` name carries them in the name and is always a
 * call. Missing arguments stay `undefined` rather than being guessed, so the
 * callers below can tell "not an egress" from "cannot tell".
 */
export function mcpCallIdentity(
  tool: string,
  args?: Readonly<Record<string, unknown>>,
): McpCallIdentity | undefined {
  if (!isMcpTool(tool)) return undefined;
  if (tool === MCP_TOOL) {
    const identity: { server?: string; op?: string; tool?: string; uri?: string } = {};
    const server = stringArg(args, "server");
    const op = stringArg(args, "op");
    const target = stringArg(args, "tool");
    const uri = stringArg(args, "uri");
    if (server !== undefined) identity.server = server;
    if (op !== undefined) identity.op = op;
    if (target !== undefined) identity.tool = target;
    if (uri !== undefined) identity.uri = uri;
    return identity;
  }
  const rest = tool.slice(MCP_LEGACY_PREFIX.length);
  const split = rest.indexOf("__");
  if (split === -1) return { op: "call", ...(rest === "" ? {} : { server: rest }) };
  return { op: "call", server: rest.slice(0, split), tool: rest.slice(split + 2) };
}

/**
 * What the taint record names as the source of one result. An MCP result is
 * attributed to its server, so the quarantine message says whose output is in
 * context - the granularity the per-server tool names used to carry. An operation
 * that names no server (`op:list` reaches every connected one) is labelled with
 * the bare tool, which reads as "some MCP server" and is the honest answer.
 */
export function untrustedSourceLabel(
  tool: string,
  args?: Readonly<Record<string, unknown>>,
): string {
  const identity = mcpCallIdentity(tool, args);
  if (identity === undefined) return tool;
  return identity.server === undefined ? MCP_TOOL : `${MCP_TOOL}:${identity.server}`;
}

export function isUntrustedSource(tool: string, context?: UntrustedSourceContext): boolean {
  // Every MCP operation returns server-controlled text, listings and schemas
  // included - a poisoned tool description is untrusted content the same way a
  // call result is - so the whole tool arms the quarantine rather than a subset
  // of its operations.
  if (tool === "web" || isMcpTool(tool)) return true;
  return context?.projectTrusted === false && isFileReadTool(tool);
}

/** Session-only taint owner. New instances always start clean; nothing persists to disk. */
export class SessionQuarantine {
  /**
   * Every source whose output is in context, not just the one that armed first.
   * The model is told to run `op:list` before anything else and that operation
   * names no server, so first-writer-wins would attribute nearly every session to
   * a bare "mcp" and no later call could ever refine it - while the results of
   * three different servers sat in the same context.
   */
  readonly #sources = new Set<string>();

  get state(): QuarantineState {
    return this.#sources.size === 0
      ? { tainted: false }
      : { tainted: true, source: [...this.#sources].join(", ") };
  }

  /**
   * Record a source after successful untrusted content reaches model context.
   * `args` are the call's arguments, which is where the unified `mcp` tool keeps
   * the server name; without them an MCP result still taints, just unattributed.
   * Returns whether visible state changed - true the first time each distinct
   * source appears, so an already-tainted session still reports a new one.
   */
  arm(
    tool: string,
    isError: boolean,
    context?: UntrustedSourceContext,
    args?: Readonly<Record<string, unknown>>,
  ): boolean {
    if (isError || !isUntrustedSource(tool, context)) return false;
    const source = untrustedSourceLabel(tool, args);
    if (this.#sources.has(source)) return false;
    this.#sources.add(source);
    return true;
  }

  /** Fresh session lifecycle boundary. Returns whether visible state changed. */
  reset(): boolean {
    const wasTainted = this.#sources.size > 0;
    this.#sources.clear();
    return wasTainted;
  }

  /** Human-approved rearm; same state transition, separate lifecycle intent. */
  rearm(): boolean {
    return this.reset();
  }

  highRiskReason(query: QuarantineQuery, commands: readonly SimpleCommand[]): string | undefined {
    const egress = highRiskEgress(query, commands);
    return this.#sources.size === 0 || egress === undefined
      ? undefined
      : quarantineReason(egress, this.state.source);
  }
}

const EGRESS_BINARIES = new Set([
  "curl",
  "wget",
  "scp",
  "sftp",
  "rsync",
  "ssh",
  "nc",
  "ncat",
  "netcat",
  "telnet",
  "ftp",
  "aria2c",
  "socat",
  "openssl",
  "dig",
  "host",
  "nslookup",
  "drill",
  "busybox",
  "powershell",
  "pwsh",
  "osascript",
  "gh",
  "glab",
  "aws",
  "gcloud",
  "az",
  "http",
  "https",
  "httpie",
  "xh",
  "mail",
  "mailx",
  "sendmail",
  "ftpput",
  "kubectl",
  "docker",
  "scutil",
]);

const GIT_NETWORK_VERBS: ReadonlySet<string> = new Set([
  "push",
  "clone",
  "fetch",
  "pull",
  "remote",
  "submodule",
  "ls-remote",
  "send-email",
  "request-pull",
  "archive",
  "bundle",
]);

const INLINE_EVAL_INTERPRETERS = new Map<string, ReadonlySet<string>>([
  ["python", new Set(["-c"])],
  ["python3", new Set(["-c"])],
  ["node", new Set(["-e", "--eval", "-p", "--print"])],
  ["deno", new Set(["eval"])],
  ["bun", new Set(["-e", "--eval"])],
  ["perl", new Set(["-e", "-E"])],
  ["ruby", new Set(["-e"])],
  ["php", new Set(["-r"])],
]);

const MCP_EGRESS_VERBS = new Set([
  "send",
  "post",
  "publish",
  "upload",
  "email",
  "message",
  "tweet",
  "dm",
  "share",
  "notify",
]);

/**
 * Tool-name words that describe fetching something back. The MCP counterpart of
 * {@link SAFE_LOCAL_COMMANDS}: a remote tool whose name contains one of these is judged a read and
 * allowed to run on a tainted session, and any name containing none of them is gated the way an
 * unrecognized binary is - `create_gist`, `add_comment`, `execute_sql`, `browser_navigate`.
 *
 * A word anywhere in the name counts, not just the first, because remote tools are commonly named
 * for their subject before their verb (`repo_get_contents`, `issues_list`). That is deliberately
 * more generous than matching the leading word: a gate hit here is a hard block that only a human
 * re-arming the quarantine can clear, so a false block costs the session, while a false pass still
 * has to get past the egress words above, the ruleset, and the approval prompt.
 */
const MCP_INBOUND_VERBS = new Set([
  "get",
  "list",
  "read",
  "search",
  "find",
  "describe",
  "show",
  "view",
  "lookup",
  "inspect",
  "count",
  "status",
  "info",
]);

/**
 * One list, because the same decision reads it twice: permission-auto-approval asks whether a
 * command is safe enough to skip the prompt, and this module asks whether it can egress. A binary
 * added to one copy and not the other would make those two answers disagree with no test to catch
 * it.
 */
export const SAFE_LOCAL_COMMANDS: ReadonlySet<string> = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "find",
  "pwd",
  "echo",
  "which",
  "file",
  "stat",
  "tree",
  "cd",
  "mkdir",
  "cp",
  "mv",
  "touch",
  "node",
  "python",
  "python3",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "make",
  "just",
  "cargo",
  "go",
  "tsc",
  "vitest",
  "jest",
  "sed",
  "awk",
  "jq",
  "sort",
  "uniq",
  "cut",
]);

/** Words in a remote tool's name, so `postMessage` and `post_message` read alike. */
function mcpActionTokens(action: string): string[] {
  return action
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[_-]+/)
    .filter((token) => token !== "");
}

/**
 * Can this MCP call carry data out? Reading the operation is what makes that answerable: `op:call`
 * is judged by the remote tool's name, `op:read` by its URI's scheme, and an operation we cannot
 * read at all is an egress, since it could be a call to anything the server exposes.
 *
 * Every branch fails closed, the same way the shell branch below treats an unrecognized binary. The
 * argument for that is the same here: a name we do not recognize is a capability we cannot bound,
 * and `create_gist` publishes just as effectively as `post_message`. What differs is where the line
 * sits - see {@link MCP_INBOUND_VERBS} for why a read is recognized generously.
 */
function mcpEgress(identity: McpCallIdentity): string | undefined {
  const where =
    identity.server === undefined ? "an MCP server" : `MCP server \`${identity.server}\``;
  if (identity.op !== undefined && MCP_INBOUND_OPS.has(identity.op)) return undefined;
  if (identity.op === "read") {
    if (identity.uri === undefined) return `an unidentified resource read on ${where}`;
    if (NETWORK_URI.test(identity.uri)) {
      return `external fetch via ${where} resource \`${identity.uri}\``;
    }
    return LOCAL_URI.test(identity.uri)
      ? undefined
      : `an unrecognized resource scheme in ${where} uri \`${identity.uri}\``;
  }
  if (identity.tool === undefined) return `an unidentified MCP operation on ${where}`;
  const tokens = mcpActionTokens(identity.tool);
  if (tokens.some((token) => MCP_EGRESS_VERBS.has(token))) {
    return `external send via ${where} tool \`${identity.tool}\``;
  }
  return tokens.some((token) => MCP_INBOUND_VERBS.has(token))
    ? undefined
    : `an unrecognized tool \`${identity.tool}\` on ${where}`;
}

/**
 * Fail closed on both halves: an unrecognized binary and an unrecognized MCP tool or resource
 * scheme can all egress until a human approves them.
 */
export function highRiskEgress(
  query: QuarantineQuery,
  commands: readonly SimpleCommand[],
): string | undefined {
  // A query built without the MCP discriminators still identifies the tool, and
  // an MCP call whose operation is unknown is gated rather than waved through.
  const mcp = query.mcp ?? mcpCallIdentity(query.tool);
  if (mcp !== undefined) return mcpEgress(mcp);
  if (query.command === undefined) return undefined;
  for (const command of commands) {
    if (command.argv.length === 0) continue;
    const name = commandBase(command.argv[0]);
    if (name === "git") {
      const verb = canonicalCommandText(command).split(" ")[1] ?? "";
      if (GIT_NETWORK_VERBS.has(verb)) return `git ${verb} (contacts a remote)`;
      continue;
    }
    if (EGRESS_BINARIES.has(name)) return `network egress via \`${name}\``;
    const evalFlags = INLINE_EVAL_INTERPRETERS.get(name);
    if (evalFlags !== undefined && command.argv.slice(1).some((arg) => evalFlags.has(arg))) {
      return `inline-script egress via \`${name}\``;
    }
    if (command.dynamicCommand) return "a command whose name is produced at runtime";
    if (!SAFE_LOCAL_COMMANDS.has(name)) return `an unrecognized binary \`${name}\``;
  }
  return undefined;
}

export function quarantineReason(egress: string, source: string | undefined): string {
  const via = source === undefined ? "" : ` (via ${source})`;
  return (
    `Blocked by sypi untrusted-content quarantine: this session ingested untrusted web/MCP content${via},` +
    ` so high-risk external actions are gated — attempted ${egress}.` +
    " This is a prompt-injection / data-exfiltration defense, not an error. Do NOT retry, rephrase, or" +
    " route around it (chained/scripted forms are gated too). If this action is genuinely intended, tell" +
    " the user to review what was read, then re-arm the quarantine from /settings → Permissions and try again."
  );
}
