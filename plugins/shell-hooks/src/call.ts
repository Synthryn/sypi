import type { PluginHookTool } from "@synthryn/sypi/sdk/hooks";

/** What a tool-event hook sees of one call: enough to match and to decide, never file contents. */
export interface Call {
  readonly kind: string;
  /** The MCP/plugin alias, else the kind. */
  readonly name: string;
  /** Workspace-relative file the call touches, when it touches one. */
  readonly path?: string;
  /** The program and its arguments, for a command. */
  readonly argv?: readonly string[];
  /** MCP/plugin arguments as the host already redacted them. */
  readonly arguments?: unknown;
  readonly query?: string;
  /** Bytes a write or edit would store. */
  readonly bytes?: number;
}

const relative = (path: string, workspace: string | undefined): string =>
  (workspace && path.startsWith(`${workspace}/`) ? path.slice(workspace.length + 1) : path).replace(
    /^\.\//u,
    "",
  );

export function callOf(tool: PluginHookTool, workspace: string | undefined): Call {
  switch (tool.kind) {
    case "command":
      return { kind: tool.kind, name: tool.kind, argv: [tool.executable, ...tool.argv] };
    case "read":
      return { kind: tool.kind, name: tool.kind, path: relative(tool.path, workspace) };
    case "search":
      return {
        kind: tool.kind,
        name: tool.kind,
        path: relative(tool.path, workspace),
        query: tool.query,
      };
    case "edit":
      return {
        kind: tool.kind,
        name: tool.kind,
        path: relative(tool.path, workspace),
        bytes: Buffer.byteLength(tool.replacement),
      };
    case "write":
      return {
        kind: tool.kind,
        name: tool.kind,
        path: relative(tool.path, workspace),
        bytes: Buffer.byteLength(tool.content),
      };
    case "workspace-search":
      return { kind: tool.kind, name: tool.kind, query: tool.input.query };
    case "skill-resource":
      return { kind: tool.kind, name: tool.kind, path: `${tool.skillId}/${tool.path}` };
    case "mcp-tool":
      return { kind: tool.kind, name: tool.alias, arguments: tool.arguments };
  }
}

const escape = (char: string) => char.replace(/[.+^${}()|[\]\\]/gu, "\\$&");

/** `*` stays inside a folder, `**` crosses folders; a glob without `/` matches a name anywhere. */
export function glob(source: string): RegExp {
  let text = source.replace(/^\.\//u, "");
  if (text.endsWith("/")) text += "**";
  let out = "";
  for (let index = 0; index < text.length; index++) {
    const char = text[index] ?? "";
    if (char === "*" && text[index + 1] === "*") {
      const slash = text[index + 2] === "/";
      out += slash ? "(?:.*/)?" : ".*";
      index += slash ? 2 : 1;
    } else if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else out += escape(char);
  }
  return new RegExp(`^${text.includes("/") ? "" : "(?:.*/)?"}${out}$`, "u");
}

/** No matcher means every call; otherwise one glob must match the tool's name or its file. */
export function matches(matcher: readonly string[], call: Call): boolean {
  if (matcher.length === 0) return true;
  return matcher.some((source) => {
    const regex = glob(source);
    return (
      regex.test(call.name) ||
      regex.test(call.kind) ||
      (call.path !== undefined && regex.test(call.path))
    );
  });
}
