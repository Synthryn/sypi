import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import type { Host } from "./hosts.ts";
import {
  execRemote,
  lsRemote,
  readRemote,
  writeRemote,
  type Remote,
  type RunResult,
} from "./ssh.ts";
import type { Settings } from "./state.ts";

/** A refusal before anything ran on the remote host. */
export class Refusal extends Error {}

type Args = { readonly [key: string]: PluginHostJson };
const FRAME_BUDGET = 60000;
const LS_BYTES = 262144;
const DEFAULT_ENTRIES = 200;

const text = (value: unknown, name: string, max = 4096): string => {
  if (typeof value !== "string" || value === "" || value.length > max || value.includes("\0"))
    throw new Refusal(`Invalid ${name}`);
  return value;
};
const whole = (value: unknown, name: string, min: number, max: number): number | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new Refusal(`${name} must be a whole number from ${min} to ${max}`);
  return value;
};
export const hostName = (args: Args) => text(args["host"], "host", 128);

export interface Plan {
  remote: Remote;
  timeoutSeconds: number;
  outputBytes: number;
  maxEntries: number;
  /** Text sent to the remote command's standard input. */
  input?: string;
}

/** Validates a tool call's arguments and turns them into the remote command and its limits. */
export function plan(tool: string, args: Args, settings: Settings, remainingMs: number): Plan {
  // The host owns the call's deadline; leave room to answer before it.
  const available = Math.max(1, Math.floor(remainingMs / 1000) - 2);
  if (tool === "ssh.exec") {
    const requested = whole(args["timeoutSeconds"], "timeoutSeconds", 1, 600);
    const argv = args["argv"];
    if (argv !== undefined && (!Array.isArray(argv) || argv.some((a) => typeof a !== "string")))
      throw new Refusal("argv must be an array of strings");
    try {
      return {
        remote: execRemote({
          ...(args["command"] === undefined
            ? {}
            : { command: text(args["command"], "command", 8192) }),
          ...(argv === undefined ? {} : { argv: argv as string[] }),
          ...(args["cwd"] === undefined ? {} : { cwd: text(args["cwd"], "cwd") }),
        }),
        timeoutSeconds: Math.min(requested ?? settings.execTimeout, settings.maxTimeout, available),
        outputBytes: settings.maxOutput,
        maxEntries: 0,
      };
    } catch (error) {
      throw new Refusal(error instanceof Error ? error.message : String(error));
    }
  }
  const timeoutSeconds = Math.min(settings.execTimeout, available);
  if (tool === "ssh.read") {
    const maxBytes = whole(args["maxBytes"], "maxBytes", 1, 20000) ?? settings.maxOutput;
    const startLine = whole(args["startLine"], "startLine", 1, 100000000);
    const lineCount = whole(args["lineCount"], "lineCount", 1, 100000);
    return {
      remote: readRemote({
        path: text(args["path"], "path"),
        ...(startLine === undefined ? {} : { startLine }),
        ...(lineCount === undefined ? {} : { lineCount }),
        maxBytes,
      }),
      timeoutSeconds,
      outputBytes: maxBytes,
      maxEntries: 0,
    };
  }
  if (tool === "ssh.write") {
    const content = args["content"];
    if (typeof content !== "string") throw new Refusal("Invalid content");
    return {
      remote: writeRemote(text(args["path"], "path")),
      timeoutSeconds,
      outputBytes: 4000,
      maxEntries: 0,
      input: content,
    };
  }
  if (tool === "ssh.ls")
    return {
      remote: lsRemote(args["path"] === undefined ? "." : text(args["path"], "path")),
      timeoutSeconds,
      outputBytes: LS_BYTES,
      maxEntries: whole(args["maxEntries"], "maxEntries", 1, 1000) ?? DEFAULT_ENTRIES,
    };
  throw new Refusal("Unknown tool");
}

/**
 * What the model sees when a call is refused before anything ran. A failed invocation is shown to
 * it only as "denied by policy", so the reason travels in an ordinary result instead.
 */
export function refused(tool: string, args: Args, reason: string): PluginHostJson {
  const host = typeof args["host"] === "string" ? args["host"].slice(0, 128) : "";
  const base = { host, exitCode: null, stderr: reason, durationMs: 0, refused: true };
  if (tool === "ssh.exec")
    return {
      ...base,
      command: "",
      signal: null,
      stdout: "",
      truncated: false,
      timedOut: false,
    };
  if (tool === "ssh.read") return { ...base, path: "", content: "", truncated: false };
  if (tool === "ssh.upload" || tool === "ssh.download")
    return { ...base, localPath: "", remotePath: "", bytes: 0 };
  return { ...base, path: "", entries: [], truncated: false };
}

/** Shrinks the largest free-text/list fields until the result fits one host frame. */
function fit(output: Record<string, PluginHostJson>): Record<string, PluginHostJson> {
  while (Buffer.byteLength(JSON.stringify(output)) > FRAME_BUDGET) {
    output["truncated"] = true;
    const entries = output["entries"];
    if (Array.isArray(entries)) output["entries"] = entries.slice(0, entries.length >> 1);
    else
      for (const key of ["stdout", "content", "stderr"]) {
        const value = output[key];
        if (typeof value === "string") output[key] = value.slice(0, value.length >> 1);
      }
  }
  return output;
}

export function resultOf(
  tool: string,
  args: Args,
  host: Host,
  { remote, maxEntries }: Plan,
  result: RunResult,
): PluginHostJson {
  const base = { host: host.alias, exitCode: result.exitCode, refused: false };
  if (tool === "ssh.exec")
    return fit({
      ...base,
      command: remote.display.slice(0, 8192),
      signal: result.signal,
      stdout: result.stdout,
      stderr: result.stderr,
      truncated: result.truncated || result.stderrTruncated,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
    });
  const tail = { stderr: result.stderr, durationMs: result.durationMs };
  if (tool === "ssh.write") return { ...base, path: text(args["path"], "path"), ...tail };
  if (tool === "ssh.read")
    return fit({
      ...base,
      path: text(args["path"], "path"),
      content: result.stdout,
      truncated: result.truncated,
      ...tail,
    });
  const entries = result.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => ({
      name: (line.endsWith("/") ? line.slice(0, -1) : line).slice(0, 1024),
      type: line.endsWith("/") ? "dir" : "file",
    }));
  return fit({
    ...base,
    path: args["path"] === undefined ? "." : text(args["path"], "path"),
    entries: entries.slice(0, maxEntries),
    truncated: result.truncated || entries.length > maxEntries,
    ...tail,
  });
}
