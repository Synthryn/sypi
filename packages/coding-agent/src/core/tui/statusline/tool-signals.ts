/**
 * sypi-statusline/tool-signals — what a running tool call contributes to the
 * footer: the working-indicator label, the egress hosts it touches, and the
 * file:line it is on. Each reduces its argument to a name (basename, host) and
 * never a full path, URL or userinfo, because a footer stays on screen and must
 * not leave a secret sitting there.
 */
import { basename } from "node:path";
import { activityMessage, toolActivity, type ThemeColor } from "../../../extension-api.ts";

/** Active-theme pulse for `ctx.ui.setWorkingIndicator`: one NF glyph stepped
 *  through interaction tokens (frames render verbatim, so they carry color). */
export const WORKING_FRAME_TOKENS: readonly ThemeColor[] = [
  "dim",
  "muted",
  "borderAccent",
  "accent",
  "borderAccent",
  "muted",
];

/** Columns the working message may spend before it starts dropping cells. Shared
 *  with the live-card seam in controller.ts: the two paths label the same tool
 *  call, so a widening here has to reach both or their truncations diverge. */
export const WORKING_MAX_COLUMNS = 48;

/**
 * Working-indicator label for a running tool: `reading manager.ts`. The verb is
 * the one the tool declared for itself, so a tool that declared nothing gets no
 * invented phrasing — it falls through to the plain indicator instead. The
 * subject is reduced to a basename or a program name, which is also what keeps
 * an inline secret out of a footer that stays on screen.
 */
export function toolLabel(toolName: string, args: unknown): string | undefined {
  const phrase = toolActivity.phrase(toolName, args);
  return phrase === undefined ? undefined : activityMessage(phrase, WORKING_MAX_COLUMNS);
}

/** URLs anywhere in a text arg — capture the authority (scheme-stripped) only. */
const URL_IN_TEXT = /\bhttps?:\/\/([^\s/"'`|<>]+)/gi;

/** Hostname from a URL authority: drop any `user:pass@` and `:port`, lowercased. */
function hostFromAuthority(authority: string): string | undefined {
  const afterAt = authority.includes("@")
    ? authority.slice(authority.lastIndexOf("@") + 1)
    : authority;
  const host = afterAt.split(":")[0]?.trim().toLowerCase();
  return host !== undefined && host !== "" ? host : undefined;
}

/** Distinct egress hosts from a tool call's `url`/`command`/`cmd`. Only the
 *  host is surfaced — never path, query, or userinfo. */
export function extractHosts(args: unknown): string[] {
  const record = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
  const hosts = new Set<string>();
  const scan = (text: string): void => {
    for (const match of text.matchAll(URL_IN_TEXT)) {
      const host = hostFromAuthority(match[1] ?? "");
      if (host !== undefined) hosts.add(host);
    }
  };
  const url = record["url"];
  if (typeof url === "string") {
    if (/^https?:\/\//i.test(url)) scan(url);
    else {
      // a fetch tool handed a bare `example.com/...` without a scheme
      const host = hostFromAuthority(url.split(/[/?#]/)[0] ?? "");
      if (host !== undefined && host.includes(".")) hosts.add(host);
    }
  }
  for (const key of ["command", "cmd"]) {
    const value = record[key];
    if (typeof value === "string") scan(value);
  }
  return [...hosts];
}

/** First positive line-ish number among common tool args (Read `offset`, edit start line). */
function firstLineNumber(record: Record<string, unknown>): number | undefined {
  for (const key of ["line", "start_line", "startLine", "lineNumber", "offset"]) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
  }
  return undefined;
}

/** The `basename[:line]` a file-bearing tool call is touching (follow mode).
 *  Only the basename is surfaced, matching {@link toolLabel}'s secret-safety. */
export function extractFollow(args: unknown): string | undefined {
  const record = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
  const path = record["path"] ?? record["file_path"];
  if (typeof path !== "string" || path === "") return undefined;
  const name = basename(path);
  const line = firstLineNumber(record);
  return line !== undefined ? `${name}:${line}` : name;
}
