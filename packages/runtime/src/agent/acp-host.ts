import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AcpHost, AcpTerminalResult } from "../acp/connection.ts";
import { AGENT_REQUEST_ID, type AcpToolFrame } from "../acp/frames.ts";
import { RpcError, INVALID_PARAMS } from "../acp/rpc.ts";
import type { ActionMirror } from "../acp/mirror.ts";
import { UNREADABLE_COMMAND } from "../commands/critical-command.ts";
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

/**
 * The shell command a request names, as the arguments and folder of `sh`, so the safety rules judge
 * what will run. One that cannot be read is marked so a person is asked every time, by its title.
 */
function shellCall(
  raw: Record<string, unknown> | undefined,
  title: string,
  workspace: string,
): { argv: string[]; cwd: string } {
  const command = raw?.["command"];
  const cmd = raw?.["cmd"];
  const line = command ?? cmd;
  const cwd = raw?.["cwd"] === undefined ? "." : folderInside(workspace, raw["cwd"]);
  // Two lines that differ, or separate `args`, leave it open what would really run.
  return cwd !== undefined &&
    typeof line === "string" &&
    line.trim() !== "" &&
    (cmd === undefined || cmd === line) &&
    raw?.["args"] === undefined
    ? { argv: ["-c", line], cwd }
    : { argv: ["-c", UNREADABLE_COMMAND, title], cwd: cwd ?? "." };
}

function clip(text: string): { text: string; truncated: boolean } {
  const bytes = Buffer.from(text);
  return bytes.byteLength <= MAX_OUTPUT_BYTES
    ? { text, truncated: false }
    : { text: bytes.subarray(0, MAX_OUTPUT_BYTES).toString("utf8"), truncated: true };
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
      const kind = frame.kind ?? mirror.kindOf(frame.toolCallId) ?? "other";
      const raw = frame.rawInput as Record<string, unknown> | undefined;
      const target =
        frame.locations[0]?.path ?? frame.content.find((item) => item.type === "diff")?.path ?? "";
      const title = frame.title ?? kind;
      // `kind` is optional and the agent's own word: a request that names a command is judged as one.
      const shell =
        kind === "execute" || raw?.["command"] !== undefined || raw?.["cmd"] !== undefined
          ? shellCall(raw, title, cwd)
          : undefined;
      return commands.decide({
        call: {
          kind: "command",
          callId: next("acp-permission"),
          executable: shell === undefined ? input.executable : "/bin/sh",
          // What the person is asked about: the shell command, or the kind of action and what it touches.
          argv: shell?.argv ?? [kind, ...(target === "" ? [] : [target])],
          cwd: shell?.cwd ?? ".",
          why: `The agent asks to: ${title}`,
        },
        requestId: AGENT_REQUEST_ID,
        signal,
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
      const output = clip(`${result.stdout}${result.stderr}`);
      return {
        output: output.text,
        truncated: output.truncated || result.stdoutTruncated || result.stderrTruncated,
        exitCode: result.exitCode,
        signal: result.signal,
      };
    },
  };
}
