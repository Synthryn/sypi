import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "sypi/sdk/host";

export const PROJECT_FILE = ".sypi/lsp.json";
const MAX_BYTES = 65536;

export interface ProjectServer {
  command: string;
  args: string[];
}
export interface ProjectServers {
  servers: Record<string, ProjectServer>;
  /** What was ignored and why; the file itself never stops a tool. */
  problems: string[];
}

/**
 * The workspace's own language servers: `{"servers": {"<language>": {"command": "...", "args": []}}}`.
 * Anything else in the file is ignored and reported, so one typo costs one entry, not the file.
 */
export function readProjectServers(workspace: string): ProjectServers {
  const out: ProjectServers = { servers: {}, problems: [] };
  const path = join(workspace, PROJECT_FILE);
  let text: string;
  try {
    const info = lstatSync(path);
    if (!info.isFile()) return { ...out, problems: [`${PROJECT_FILE} is not a regular file`] };
    if (info.size > MAX_BYTES)
      return { ...out, problems: [`${PROJECT_FILE} is larger than ${String(MAX_BYTES)} bytes`] };
    text = readFileSync(path, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? out
      : { ...out, problems: [`${PROJECT_FILE} cannot be read`] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ...out, problems: [`${PROJECT_FILE} is not valid JSON`] };
  }
  if (!isRecord(parsed)) return { ...out, problems: [`${PROJECT_FILE} must be an object`] };
  for (const key of Object.keys(parsed))
    if (key !== "servers") out.problems.push(`${PROJECT_FILE}: unknown key "${key}" ignored`);
  const servers = parsed["servers"];
  if (servers === undefined) return out;
  if (!isRecord(servers))
    return { ...out, problems: [`${PROJECT_FILE}: servers must be an object`] };
  for (const [language, entry] of Object.entries(servers)) {
    if (!isRecord(entry)) {
      out.problems.push(`${PROJECT_FILE}: server "${language}" must be an object`);
      continue;
    }
    for (const key of Object.keys(entry))
      if (key !== "command" && key !== "args")
        out.problems.push(`${PROJECT_FILE}: "${language}" has unknown key "${key}", ignored`);
    const { command, args = [] } = entry;
    if (
      typeof command !== "string" ||
      command === "" ||
      !Array.isArray(args) ||
      !args.every((arg) => typeof arg === "string")
    ) {
      out.problems.push(
        `${PROJECT_FILE}: server "${language}" needs a command and a list of string args; skipped`,
      );
      continue;
    }
    out.servers[language] = { command, args: args as string[] };
  }
  return out;
}
