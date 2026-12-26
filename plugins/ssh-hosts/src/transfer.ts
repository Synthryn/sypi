import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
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
  /** The system scp with exactly these arguments; `stop` kills it. */
  scp(argv: string[], stop?: AbortSignal): Promise<RunResult>;
  /** What a local path is, with its size; undefined when nothing is there. */
  stat(path: string): { kind: "file" | "dir" | "other"; size: number } | undefined;
  /** Moves a local file over `to`, replacing it in one step. */
  rename(from: string, to: string): void;
  /** Deletes a local file; nothing is there afterwards. */
  remove(path: string): void;
  /** Asks the user through the host; only an explicit yes is true. */
  confirm(title: string, message: string): Promise<boolean>;
  /** The path with every symlink resolved; undefined when nothing is there. */
  realpath(path: string): string | undefined;
  /** Folders whose files move without a question: the workspace and the plugin's data folder. */
  roots: readonly string[];
}

export interface TransferOutcome {
  /** Why nothing moved; undefined once scp ran. */
  refusal?: string;
  result?: RunResult;
  bytes: number;
}

const MIB = 1024 * 1024;
const WATCH_MS = 50;
const refuse = (refusal: string): TransferOutcome => ({ refusal, bytes: 0 });
const hasParent = (path: string) => path.split(/[\\/]/u).includes("..");
const dirOf = (path: string) => path.slice(0, Math.max(1, path.lastIndexOf("/")));
// Whitespace, shell metacharacters and glob characters: none can be a plain file name here.
const UNSAFE = /[\s`$;&|<>(){}[\]*?!\\"'#^]/u;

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

/** Where `path` really is: symlinks resolved, also for a file that does not exist yet. */
function real(path: string, deps: TransferDeps): string {
  const found = deps.realpath(path);
  if (found !== undefined) return found;
  const parent = dirname(path);
  return parent === path ? path : join(real(parent, deps), basename(path));
}

const below = (root: string, path: string) => {
  const rest = relative(root, path);
  return rest === "" || (rest.split("/")[0] !== ".." && !isAbsolute(rest));
};

/** Why the user has to allow this local path; undefined when it needs no question. */
function localRisk(local: string, home: string, deps: TransferDeps): string | undefined {
  const target = real(local, deps);
  // The path as written and as resolved: a link out of or into a dot-folder both count.
  const dotted = (base: string, path: string) =>
    below(base, path) && relative(base, path)[0] === ".";
  if (home !== "" && (dotted(home, local) || dotted(real(home, deps), target)))
    return "It is a hidden file or folder in your home folder, where keys and tokens live.";
  if (!deps.roots.some((root) => below(real(root, deps), target)))
    return "It is outside the workspace.";
  return undefined;
}

/**
 * Checks a transfer against its rules and runs scp. Refused before anything moves: a local path
 * that is not absolute, a remote path with whitespace, shell, glob or control characters, a missing
 * or non-regular source, a file over the size cap, and, unless the user confirms in a host dialog,
 * a `..` in a path, a local path outside the workspace or in a home dot-folder, or an existing target. A download lands in a temp file beside the target and is
 * renamed into place only when the bytes received are within the cap.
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
  // A leading ~ or ~/ is the remote home; any other character here would reach a shell or a glob.
  if (UNSAFE.test(remote) || remote.split("").some((c) => c < " " || c === "\x7f"))
    return refuse(
      "remotePath must not contain spaces, shell or glob characters (` $ ; & | < > ( ) { } [ ] * ? ! \\ \" ' # ^) or control characters.",
    );
  const what = `${direction} ${direction === "upload" ? local : remote} ${direction === "upload" ? "to" : "from"} ${host.alias}`;
  const ask = (title: string, message: string) =>
    deps.confirm(title, `${message}\n${what}\nlocal: ${local}\nremote: ${remote}`);
  if (
    (hasParent(local) || hasParent(remote)) &&
    !(await ask('Allow ".." in a transfer path?', 'A path climbs out of its folder with "..".'))
  )
    return refuse('A path contains ".." and the user did not allow it.');
  const risk = localRisk(local, home, deps);
  if (
    risk !== undefined &&
    !(await ask("Use this local file?", `${risk} It is ${real(local, deps)}.`))
  )
    return refuse(`${local}: ${risk} The user did not allow it.`);
  const cap = settings.maxTransferMb * MIB;
  const tooBig = (size: number) =>
    refuse(`File is ${size} bytes; the transfer cap is ${cap} bytes (maxTransferMb).`);
  const declined = (path: string) =>
    refuse(`${path} exists and the user did not allow replacing it.`);
  const target = remotePath(remote);

  if (direction === "upload") {
    const source = deps.stat(local);
    if (source?.kind !== "file") return refuse(`Not a regular local file: ${local}`);
    // The local size is checked here, at read time; the far side only receives what scp reads.
    if (source.size > cap) return tooBig(source.size);
    // Exit 0: a file is there; 1: nothing; 3: a folder, where scp would put the file inside it.
    const there = await deps.ssh(
      script(
        `p=${target}; if [ -d "$p" ]; then exit 3; elif [ -e "$p" ]; then exit 0; else exit 1; fi`,
        `check ${remote}`,
      ).text,
    );
    if (there.exitCode === 3) return refuse(`${remote} is a folder; name the file.`);
    if (there.exitCode !== 0 && there.exitCode !== 1)
      return refuse(`Cannot check ${remote}: ${there.stderr || `exit ${there.exitCode}`}`);
    if (
      there.exitCode === 0 &&
      !(await ask("Replace the remote file?", `${remote} already exists.`))
    )
      return declined(remote);
    return {
      result: await deps.scp(scpArgs(host, settings, direction, local, remote, home)),
      bytes: source.size,
    };
  }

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
  const existing = deps.stat(local);
  if (existing?.kind === "dir") return refuse(`${local} is a folder; name the file.`);
  if (deps.stat(dirOf(local))?.kind !== "dir")
    return refuse(`The folder for ${local} does not exist.`);
  if (existing !== undefined && !(await ask("Replace the local file?", `${local} already exists.`)))
    return declined(local);

  // The remote size above can be stale or wrong: the cap is enforced on what actually arrived,
  // and scp is stopped as soon as its temp file outgrows the cap so a lying remote cannot fill the disk.
  const temp = `${local}.${randomUUID().slice(0, 8)}.part`;
  const stop = new AbortController();
  const watch = setInterval(() => {
    if ((deps.stat(temp)?.size ?? 0) > cap) stop.abort();
  }, WATCH_MS);
  let result: RunResult;
  try {
    result = await deps.scp(scpArgs(host, settings, direction, temp, remote, home), stop.signal);
  } finally {
    clearInterval(watch);
  }
  const got = deps.stat(temp);
  if (stop.signal.aborted) {
    if (got !== undefined) deps.remove(temp);
    return refuse(`Download exceeded the transfer cap of ${cap} bytes (maxTransferMb); stopped.`);
  }
  if (result.exitCode !== 0 || got?.kind !== "file") {
    if (got !== undefined) deps.remove(temp);
    return { result, bytes: 0 };
  }
  if (got.size > cap) {
    deps.remove(temp);
    return tooBig(got.size);
  }
  deps.rename(temp, local);
  return { result, bytes: got.size };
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
