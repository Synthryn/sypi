import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { AcpHost, AcpTerminalResult } from "../acp/connection.ts";
import { AGENT_REQUEST_ID, type AcpToolFrame } from "../acp/frames.ts";
import { RpcError, INVALID_PARAMS } from "../acp/rpc.ts";
import type { ActionMirror } from "../acp/mirror.ts";
import { relativeWithin } from "../sessions/command-policy.ts";
import type { ManagedFileToolPort } from "../tools/managed-files/types.ts";
import type { CommandToolExecutor } from "./file-tool-prepare.ts";

/** The most output of a command handed back to the agent; the rest is cut and said so. */
const MAX_OUTPUT_BYTES = 256 * 1024;

const refused = (what: string): RpcError => new RpcError(INVALID_PARAMS, `${what} was refused`);

/** A path the agent named, as the workspace-relative path the managed tools take. */
function inside(cwd: string, path: string): string {
  const absolute = isAbsolute(path) ? path : resolve(cwd, path);
  const shown = relative(cwd, absolute);
  if (shown === "" || shown === ".." || shown.startsWith(`..${sep}`) || isAbsolute(shown))
    throw refused("a path outside the workspace");
  // A leading `@` makes the managed tools read it as a meta address (a job's stdin, an artifact): the
  // agent names files, so such a file is passed by its absolute path.
  return shown.startsWith("@") ? absolute : shown;
}

/** The program `command` names, found the way a shell would; the executor only runs absolute real paths. */
function resolveProgram(command: string, cwd: string, env: NodeJS.ProcessEnv): string | undefined {
  const candidates = command.includes("/")
    ? [isAbsolute(command) ? command : resolve(cwd, command)]
    : (env["PATH"] ?? "").split(delimiter).map((directory) => join(directory, command));
  for (const candidate of candidates) {
    try {
      const real = realpathSync(candidate);
      if (statSync(real).isFile()) {
        accessSync(real, constants.X_OK);
        return real;
      }
    } catch {
      // Not here; try the next directory.
    }
  }
  return undefined;
}

/** The folder a request names, when it is a directory of the workspace. */
function folderInside(cwd: string, folder: unknown): string | undefined {
  if (typeof folder !== "string") return undefined;
  try {
    const real = realpathSync(resolve(cwd, folder));
    return statSync(real).isDirectory() && relativeWithin(realpathSync(cwd), real)
      ? real
      : undefined;
  } catch {
    return undefined;
  }
}

/** Why a request whose command cannot be read is never settled by a mode or a remembered grant. */
const UNREADABLE = "is run by an external agent that did not clearly say what it runs or where";

/**
 * The command a request names as one shell line, a list of words quoted as the argv it is, so the
 * safety rules judge what will run. Undefined when that cannot be told.
 */
function commandLine(raw: Record<string, unknown> | undefined): string | undefined {
  const command = raw?.["command"];
  const cmd = raw?.["cmd"];
  const given = command ?? cmd;
  // Two commands that differ, or separate `args`, leave it open what would really run.
  if (raw?.["args"] !== undefined || (cmd !== undefined && !isDeepStrictEqual(cmd, given)))
    return undefined;
  if (Array.isArray(given)) {
    const words = given.filter((word): word is string => typeof word === "string");
    const [program] = words;
    // A lone word with blanks may be a whole line rather than a program.
    return words.length === given.length &&
      program !== undefined &&
      !(words.length === 1 && /\s/u.test(program))
      ? words.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ")
      : undefined;
  }
  // A leading `-` or `+` would be read as an option of the shell, not as the script.
  return typeof given === "string" && given.trim() !== "" && !/^\s*[-+]/u.test(given)
    ? given
    : undefined;
}

/** The first `limit` bytes of `text`, ending on a character boundary. */
function clip(text: string, limit: number): { text: string; truncated: boolean } {
  const bytes = Buffer.from(text);
  if (bytes.byteLength <= limit) return { text, truncated: false };
  let end = limit;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return { text: bytes.subarray(0, end).toString("utf8"), truncated: true };
}

/** A command argument may hold 8 KiB; a longer one would be denied without anyone being asked. */
function argument(text: string): string {
  const marker = "… [cut]";
  const cut = clip(text, 8 * 1024 - Buffer.byteLength(marker));
  return cut.truncated ? `${cut.text}${marker}` : text;
}

/**
 * What the agent may ask of SyPi while it runs: every answer goes through the run's own grants and
 * approval mode, so the agent can never do more than the person's settings allow a model to do.
 */
export function createAcpHost(input: {
  readonly cwd: string;
  readonly executable: string;
  readonly tools: ManagedFileToolPort;
  readonly commands: CommandToolExecutor | undefined;
  readonly mirror: ActionMirror;
  readonly env?: NodeJS.ProcessEnv;
}): AcpHost {
  const { cwd, tools, commands, mirror } = input;
  const env = input.env ?? process.env;
  let calls = 0;
  const next = (prefix: string): string => `${prefix}-${++calls}`;

  return {
    async permission(frame: AcpToolFrame, signal: AbortSignal): Promise<boolean> {
      mirror.echo(frame);
      if (commands?.decide === undefined || signal.aborted) return false;
      const announced = mirror.kindOf(frame.toolCallId);
      const kind = frame.kind ?? announced ?? "other";
      const raw = frame.rawInput as Record<string, unknown> | undefined;
      const target =
        frame.locations[0]?.path ?? frame.content.find((item) => item.type === "diff")?.path ?? "";
      const title = frame.title ?? kind;
      // `kind` is optional and the agent's own word: either one saying `execute`, or a request that
      // names a command, is judged as a command.
      const runs =
        frame.kind === "execute" ||
        announced === "execute" ||
        raw?.["command"] !== undefined ||
        raw?.["cmd"] !== undefined;
      const folder = !runs || raw?.["cwd"] === undefined ? "." : folderInside(cwd, raw["cwd"]);
      const line = runs && folder !== undefined ? commandLine(raw) : undefined;
      const unreadable = runs && line === undefined;
      return commands.decide({
        call: {
          kind: "command",
          callId: next("acp-permission"),
          executable: line === undefined ? input.executable : "/bin/sh",
          // What the person is asked about: the shell command, everything the agent sent when that
          // cannot be read, or the kind of action and what it touches.
          argv:
            line !== undefined
              ? ["-c", line]
              : unreadable
                ? [
                    "unreadable command",
                    argument(title),
                    argument(JSON.stringify(raw) ?? "no input"),
                  ]
                : [kind, ...(target === "" ? [] : [target])],
          cwd: folder ?? ".",
          why: `The agent asks to: ${title}`,
        },
        requestId: AGENT_REQUEST_ID,
        signal,
        ...(unreadable ? { personMustDecide: UNREADABLE } : {}),
      });
    },

    async readText({ path, line, limit }) {
      const result = await tools.read({ callId: next("acp-read"), path: inside(cwd, path) });
      if (result.status !== "completed" || result.operation !== "read") throw refused("a read");
      if (line === undefined && limit === undefined) return result.text;
      const lines = result.text.split("\n");
      const from = Math.max(0, (line ?? 1) - 1);
      return lines.slice(from, limit === undefined ? undefined : from + limit).join("\n");
    },

    async writeText({ path, content }) {
      if (tools.write === undefined) throw refused("a write");
      const shown = inside(cwd, path);
      let revision: string | null = null;
      if (existsSync(resolve(cwd, shown))) {
        const current = await tools.read({ callId: next("acp-read"), path: shown });
        if (current.status !== "completed" || current.operation !== "read")
          throw refused("a write");
        revision = current.revision;
      }
      const result = await tools.write({
        callId: next("acp-write"),
        path: shown,
        mode: revision === null ? "create" : "replace",
        expectedRevision: revision,
        content,
      });
      if (result.status !== "completed") throw refused("a write");
    },

    async runCommand({ command, args, cwd: where }): Promise<AcpTerminalResult> {
      if (commands === undefined) throw refused("a command");
      const executable = resolveProgram(command, cwd, env);
      if (executable === undefined) throw refused("a command that is not an installed program");
      const result = await commands.execute({
        call: {
          kind: "command",
          callId: next("acp-command"),
          executable,
          argv: args,
          cwd: where === undefined ? "." : inside(cwd, where),
          why: "The agent asked to run this command",
        },
        requestId: AGENT_REQUEST_ID,
      });
      if (result.status !== "completed") throw refused("a command");
      const output = clip(`${result.stdout}${result.stderr}`, MAX_OUTPUT_BYTES);
      return {
        output: output.text,
        truncated: output.truncated || result.stdoutTruncated || result.stderrTruncated,
        exitCode: result.exitCode,
        signal: result.signal,
      };
    },
  };
}
