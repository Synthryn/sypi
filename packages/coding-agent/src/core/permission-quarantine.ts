/**
 * Pure untrusted-content quarantine classification. Session taint state and
 * prompting belong to the lifecycle owner; this module only recognizes input
 * sources and actions that could transmit data after taint.
 */
import { canonicalCommandText, type SimpleCommand } from "./permission-command-guard.ts";
import type { PermissionQuery } from "./permission-rules.ts";

const FILE_READ_TOOLS = new Set(["read", "grep", "find", "glob", "ls"]);

export interface UntrustedSourceContext {
  readonly projectTrusted: boolean;
}

export interface QuarantineState {
  readonly tainted: boolean;
  readonly source?: string;
}

export function isFileReadTool(tool: string): boolean {
  return FILE_READ_TOOLS.has(tool);
}

export function isUntrustedSource(tool: string, context?: UntrustedSourceContext): boolean {
  if (tool === "web" || tool.startsWith("mcp__")) return true;
  return context?.projectTrusted === false && isFileReadTool(tool);
}

/** Session-only taint owner. New instances always start clean; nothing persists to disk. */
export class SessionQuarantine {
  #source: string | undefined;

  get state(): QuarantineState {
    return this.#source === undefined
      ? { tainted: false }
      : { tainted: true, source: this.#source };
  }

  /** Arm once after successful untrusted content reaches model context. */
  arm(tool: string, isError: boolean, context?: UntrustedSourceContext): boolean {
    if (this.#source !== undefined || isError || !isUntrustedSource(tool, context)) return false;
    this.#source = tool;
    return true;
  }

  /** Fresh session lifecycle boundary. Returns whether visible state changed. */
  reset(): boolean {
    const wasTainted = this.#source !== undefined;
    this.#source = undefined;
    return wasTainted;
  }

  /** Human-approved rearm; same state transition, separate lifecycle intent. */
  rearm(): boolean {
    return this.reset();
  }

  highRiskReason(query: PermissionQuery, commands: readonly SimpleCommand[]): string | undefined {
    const egress = highRiskEgress(query, commands);
    return this.#source === undefined || egress === undefined
      ? undefined
      : quarantineReason(egress, this.#source);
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

const SAFE_LOCAL_COMMANDS = new Set([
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

function commandBase(word: string | undefined): string {
  return word === undefined ? "" : word.slice(word.lastIndexOf("/") + 1);
}

function mcpActionTokens(tool: string): string[] {
  const index = tool.lastIndexOf("__");
  const action = index === -1 ? tool : tool.slice(index + 2);
  return action
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[_-]+/)
    .filter((token) => token !== "");
}

/** Fail closed: an unrecognized binary can egress until a human approves it. */
export function highRiskEgress(
  query: PermissionQuery,
  commands: readonly SimpleCommand[],
): string | undefined {
  if (query.tool.startsWith("mcp__")) {
    return mcpActionTokens(query.tool).some((token) => MCP_EGRESS_VERBS.has(token))
      ? `external send via MCP tool \`${query.tool}\``
      : undefined;
  }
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
