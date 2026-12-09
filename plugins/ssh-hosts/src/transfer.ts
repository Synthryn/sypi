import { isAbsolute } from "node:path";
import type { PluginHostJson } from "sypi/sdk/host";
import type { Host } from "./hosts.ts";
import { remotePath, scpArgs, script, type RunResult } from "./ssh.ts";
import type { Settings } from "./state.ts";
import { Refusal } from "./tools.ts";

type Args = { readonly [key: string]: PluginHostJson };
export type Direction = "upload" | "download";

/** What a transfer touches outside the plugin; tests give it fakes. */
export interface TransferDeps {
  /** One remote shell command over ssh. */
  ssh(remote: string): Promise<RunResult>;
  /** The system scp with exactly these arguments. */
  scp(argv: string[]): Promise<RunResult>;
  /** What a local path is, with its size; undefined when nothing is there. */
  stat(path: string): { kind: "file" | "dir" | "other"; size: number } | undefined;
}

export interface TransferOutcome {
  /** Why nothing moved; undefined once scp ran. */
  refusal?: string;
  result?: RunResult;
  bytes: number;
}

const MIB = 1024 * 1024;
const refuse = (refusal: string): TransferOutcome => ({ refusal, bytes: 0 });
const hasParent = (path: string) => path.split(/[\\/]/u).includes("..");
const dirOf = (path: string) => path.slice(0, Math.max(1, path.lastIndexOf("/")));

function text(value: unknown, name: string): string {
  if (
    typeof value !== "string" ||
    value === "" ||
    value.length > 4096 ||
    value.includes("\0") ||
    value.includes("\n")
  )
    throw new Refusal(`Invalid ${name}`);
  return value;
}

/** A flag only a literal `true` sets: the model has to say it, and the approval prompt shows it. */
const confirmed = (args: Args, name: string) => args[name] === true;

/**
 * Checks a transfer against its rules and runs scp. Refused before anything moves: a local path
 * that is not absolute, a `..` in either path without `confirmTraversal`, an existing target without
 * `confirmOverwrite`, a missing or non-regular source, and a file over the size cap.
 */
export async function transfer(
  direction: Direction,
  args: Args,
  host: Host,
  settings: Settings,
  home: string,
  deps: TransferDeps,
): Promise<TransferOutcome> {
  const local = text(args["localPath"], "localPath");
  const remote = text(args["remotePath"], "remotePath");
  if (!isAbsolute(local)) return refuse("localPath must be an absolute path");
  if ((hasParent(local) || hasParent(remote)) && !confirmed(args, "confirmTraversal"))
    return refuse('A path contains "..". Set confirmTraversal to true if that is intended.');
  const overwrite = confirmed(args, "confirmOverwrite");
  const cap = settings.maxTransferMb * MIB;
  const tooBig = (size: number) =>
    refuse(`File is ${size} bytes; the transfer cap is ${cap} bytes (maxTransferMb).`);
  const target = remotePath(remote);
  let bytes: number;

  if (direction === "upload") {
    const source = deps.stat(local);
    if (source?.kind !== "file") return refuse(`Not a regular local file: ${local}`);
    if (source.size > cap) return tooBig(source.size);
    bytes = source.size;
    // Exit 0: a file is there; 1: nothing; 3: a folder, where scp would put the file inside it.
    const there = await deps.ssh(
      script(
        `p=${target}; if [ -d "$p" ]; then exit 3; elif [ -e "$p" ]; then exit 0; else exit 1; fi`,
        `check ${remote}`,
      ).text,
    );
    if (there.exitCode === 3) return refuse(`${remote} is a folder; name the file.`);
    if (there.exitCode === 0 && !overwrite)
      return refuse(`${remote} exists. Set confirmOverwrite to true to replace it.`);
    if (there.exitCode !== 0 && there.exitCode !== 1)
      return refuse(`Cannot check ${remote}: ${there.stderr || `exit ${there.exitCode}`}`);
  } else {
    const found = await deps.ssh(
      script(
        `p=${target}; [ -f "$p" ] && [ -r "$p" ] || { echo "cannot read regular file: $p" >&2; exit 66; }; wc -c < "$p"`,
        `size ${remote}`,
      ).text,
    );
    const size = Number(found.stdout.trim());
    if (found.exitCode !== 0 || !Number.isInteger(size))
      return refuse(found.stderr || `Cannot read ${remote}`);
    if (size > cap) return tooBig(size);
    bytes = size;
    const existing = deps.stat(local);
    if (existing?.kind === "dir") return refuse(`${local} is a folder; name the file.`);
    if (existing !== undefined && !overwrite)
      return refuse(`${local} exists. Set confirmOverwrite to true to replace it.`);
    if (deps.stat(dirOf(local))?.kind !== "dir")
      return refuse(`The folder for ${local} does not exist.`);
  }
  return { result: await deps.scp(scpArgs(host, settings, direction, local, remote, home)), bytes };
}

/** The tool result: refusals and scp failures both say why in stderr. */
export function transferResult(args: Args, host: Host, outcome: TransferOutcome): PluginHostJson {
  const path = (key: string) => (typeof args[key] === "string" ? args[key].slice(0, 4096) : "");
  const base = { host: host.alias, localPath: path("localPath"), remotePath: path("remotePath") };
  if (outcome.result === undefined)
    return {
      ...base,
      bytes: 0,
      exitCode: null,
      stderr: (outcome.refusal ?? "").slice(0, 4000),
      durationMs: 0,
      refused: true,
    };
  const { exitCode, stderr, durationMs, timedOut } = outcome.result;
  return {
    ...base,
    bytes: exitCode === 0 ? outcome.bytes : 0,
    exitCode,
    stderr: (timedOut ? `timed out; ${stderr}` : stderr).slice(0, 4000),
    durationMs,
    refused: false,
  };
}
