import { createHash } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
} from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { isCustomMcpHeaderName } from "./header-names.ts";
import { parseMcpServerSetting, type McpServerSetting } from "./settings.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import { runsWindows } from "../commands/command-platform.ts";
import { resolveProgram } from "../commands/compound-command.ts";

export const MCP_PROJECT_FILE = ".mcp.json";
const MAX_FILE_BYTES = 64 * 1024;
const MAX_SERVERS = 64;
const MAX_NAME = 128;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;
const SERVER_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u;

/** A server the workspace file lists, as the person is shown it before anything can run. */
export interface McpProjectCandidate {
  readonly id: string;
  readonly name: string;
  /**
   * `pending`: not saved yet. `approved`: saved with exactly this command. `changed`: a saved server
   * of this name has another command or address. `rejected`: cannot be used, see `reason`.
   */
  readonly state: "pending" | "approved" | "changed" | "rejected";
  readonly kind?: "stdio" | "remote";
  /** The command as the file wrote it. */
  readonly command?: string;
  /** The absolute program that would run; a bare command name is looked up on the runtime's PATH. */
  readonly resolvedCommand?: string;
  readonly argv?: readonly string[];
  readonly url?: string;
  /** Names of environment variables the file gave values for; the values were not taken. */
  readonly droppedEnvValues: readonly string[];
  /** Names of headers the file gave values for (values not taken) or that cannot be sent. */
  readonly droppedHeaders: readonly string[];
  /** Identifies the exact command or address; approving needs it back unchanged. */
  readonly digest: string;
  readonly reason?: string;
}

/** What the runtime tells a client about the workspace file. */
export interface McpProjectFileView {
  readonly mode: "ask" | "on" | "off";
  readonly file: string;
  readonly present: boolean;
  readonly error?: string;
  readonly candidates: readonly McpProjectCandidate[];
}

export interface McpProjectFileRead {
  readonly present: boolean;
  /** Why the file could not be used as a whole; the rest of MCP keeps working. */
  readonly error?: string;
  readonly entries: readonly {
    readonly candidate: McpProjectCandidate;
    readonly definition?: McpServerSetting;
  }[];
}

function readSmallFile(path: string): string | undefined | Error {
  let info;
  try {
    info = lstatSync(path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? undefined
      : new Error("the file cannot be read");
  }
  if (!info.isFile()) return new Error("the file is not a regular file");
  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const size = fstatSync(descriptor).size;
    if (size > MAX_FILE_BYTES) return new Error("the file is larger than 64 KiB");
    const buffer = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const read = readSync(descriptor, buffer, offset, size - offset, offset);
      if (read === 0) break;
      offset += read;
    }
    return buffer.subarray(0, offset).toString("utf8");
  } catch {
    return new Error("the file cannot be read");
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/**
 * The first program an MCP server can start as `command` in the PATH directories; relative PATH
 * entries are ignored. On Windows that includes the `.cmd` shims npm installs.
 */
export function onPath(command: string, path: string): string | undefined {
  if (runsWindows()) return resolveProgram(command, { PATH: path }, undefined, true);
  for (const directory of path.split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    const candidate = join(directory, command);
    try {
      accessSync(candidate, constants.X_OK);
      if (lstatSync(candidate).isDirectory()) continue;
      return candidate;
    } catch {
      // not here
    }
  }
  return undefined;
}

const digestOf = (parts: unknown): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/**
 * Reads the workspace's `.mcp.json` into candidates: nothing in it is saved, enabled or run. Values
 * of environment variables and headers are never taken; bare command names are resolved on the
 * runtime's PATH and shown resolved; a path relative to the workspace is rejected. A parse error
 * only reports itself. `saved` holds the project-scope servers already saved, by id; `taken` the ids
 * other scopes use.
 */
export function readMcpProjectFile(
  workspaceDirectory: string,
  saved: Readonly<Record<string, McpServerSetting>>,
  taken: ReadonlySet<string>,
  path = process.env["PATH"] ?? "",
): McpProjectFileRead {
  const text = readSmallFile(join(workspaceDirectory, MCP_PROJECT_FILE));
  if (text === undefined) return { present: false, entries: [] };
  if (text instanceof Error) return { present: true, error: text.message, entries: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { present: true, error: "the file is not valid JSON", entries: [] };
  }
  const servers = isRecord(parsed) ? parsed["mcpServers"] : undefined;
  if (!isRecord(servers))
    return { present: true, error: 'the file has no "mcpServers" object', entries: [] };
  const entries: McpProjectFileRead["entries"][number][] = [];
  for (const [key, raw] of Object.entries(servers).slice(0, MAX_SERVERS)) {
    const name = key.slice(0, MAX_NAME);
    const reject = (reason: string, extra: Partial<McpProjectCandidate> = {}) => {
      entries.push({
        candidate: {
          id: SERVER_ID.test(key) ? key : "",
          name,
          state: "rejected",
          droppedEnvValues: [],
          droppedHeaders: [],
          digest: "",
          reason,
          ...extra,
        },
      });
    };
    if (!SERVER_ID.test(key)) {
      reject("the name must be letters, digits, dots, dashes or underscores");
      continue;
    }
    if (!isRecord(raw)) {
      reject("the entry is not an object");
      continue;
    }
    if (taken.has(key)) {
      reject("a server with this name is already configured outside this project");
      continue;
    }
    const env = isRecord(raw["env"]) ? Object.keys(raw["env"]) : [];
    const droppedEnvValues = env.filter((entry) => ENV_NAME.test(entry));
    const droppedHeaders = isRecord(raw["headers"]) ? Object.keys(raw["headers"]) : [];
    const headers = droppedHeaders.filter(isCustomMcpHeaderName);
    const common = { droppedEnvValues, droppedHeaders };
    let transport: McpServerSetting["transport"] | undefined;
    let shown: Partial<McpProjectCandidate>;
    let identity: unknown;
    if (typeof raw["command"] === "string") {
      const command = raw["command"];
      const argv = Array.isArray(raw["args"]) ? raw["args"] : [];
      if (!argv.every((arg): arg is string => typeof arg === "string")) {
        reject("the arguments are not all text", { kind: "stdio", command });
        continue;
      }
      shown = { kind: "stdio", command, argv };
      const relative = /[\\/]/u.test(command) && !isAbsolute(command);
      const resolved = isAbsolute(command) ? command : relative ? undefined : onPath(command, path);
      if (resolved === undefined) {
        reject(
          relative
            ? "a command relative to the workspace is not accepted; use an absolute path"
            : "the command was not found on the PATH",
          { ...shown, ...common },
        );
        continue;
      }
      shown = { ...shown, resolvedCommand: resolved };
      transport = {
        kind: "stdio",
        command: resolved,
        argv,
        ...(droppedEnvValues.length === 0 ? {} : { env: droppedEnvValues }),
      };
      identity = ["stdio", resolved, argv, droppedEnvValues.toSorted()];
    } else if (typeof raw["url"] === "string") {
      shown = { kind: "remote", url: raw["url"] };
      transport = {
        kind: "remote",
        url: raw["url"],
        ...(headers.length === 0 ? {} : { headers }),
        ...(raw["type"] === "sse" ? { protocolVersion: "2024-11-05" as const } : {}),
      };
      identity = ["remote", raw["url"], raw["type"] === "sse", headers.toSorted()];
    } else {
      reject("the entry has neither a command nor a url");
      continue;
    }
    let definition: McpServerSetting;
    try {
      definition = parseMcpServerSetting({ id: key, name, enabled: false, transport });
    } catch {
      reject("the entry is not a valid server", { ...shown, ...common });
      continue;
    }
    const existing = saved[key];
    const state: McpProjectCandidate["state"] =
      existing === undefined
        ? "pending"
        : JSON.stringify(existing.transport) === JSON.stringify(definition.transport)
          ? "approved"
          : "changed";
    entries.push({
      candidate: { id: key, name, state, ...shown, ...common, digest: digestOf(identity) },
      definition,
    });
  }
  return { present: true, entries };
}
