import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configFile, sandboxNote, type Host } from "./hosts.ts";
import type { Settings } from "./state.ts";

const STDERR_BYTES = 4000;

/** ssh could not be started at all (missing binary, permissions): nothing ran anywhere. */
export class SpawnFailure extends Error {}
// The plugin does not inherit the shell environment, so ssh gets a fixed, minimal one.
const SYSTEM_PATH = "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin";

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
const word = (value: string) => (/^[A-Za-z0-9_./:=@%+,-]+$/u.test(value) ? value : quote(value));

export interface Remote {
  text: string;
  /** What to show people instead of the wrapper (`sh -c ...`). */
  display: string;
}

/** Wraps a POSIX script so any login shell (fish, csh) runs it the same way. */
export const script = (body: string, display: string): Remote => ({
  text: `sh -c ${quote(body)}`,
  display,
});

export function execRemote(input: { command?: string; argv?: string[]; cwd?: string }): Remote {
  if ((input.command === undefined) === (input.argv === undefined))
    throw new Error("Give exactly one of command or argv");
  const body = input.command ?? (input.argv ?? []).map(word).join(" ");
  if (body.trim() === "") throw new Error("Empty command");
  const display = input.cwd ? `cd ${word(input.cwd)} && ${body}` : body;
  return {
    text: input.cwd ? `cd -- ${quote(input.cwd)} && ${body}` : body,
    display,
  };
}

/** A remote path as shell text: `~` and `~/x` start at the remote home, everything else is one quoted word. */
export const remotePath = (path: string): string =>
  path === "~"
    ? '"$HOME"'
    : path.startsWith("~/")
      ? `"$HOME"/${quote(path.slice(2))}`
      : quote(path);

export function readRemote(input: {
  path: string;
  startLine?: number;
  lineCount?: number;
  maxBytes: number;
}): Remote {
  const path = remotePath(input.path);
  const ranged = input.startLine !== undefined || input.lineCount !== undefined;
  const pipeline = ranged
    ? `tail -n +${input.startLine ?? 1} -- ${path}${input.lineCount === undefined ? "" : ` | head -n ${input.lineCount}`} | head -c ${input.maxBytes + 1}`
    : `head -c ${input.maxBytes + 1} -- ${path}`;
  return script(
    `[ -f ${path} ] && [ -r ${path} ] || { echo "cannot read regular file: "${path} >&2; exit 66; }; ${pipeline}`,
    `read ${word(input.path)}`,
  );
}

export function lsRemote(path: string): Remote {
  return script(`cd -- ${remotePath(path)} && LC_ALL=C ls -1Ap`, `ls ${word(path)}`);
}

/** Creates or replaces one regular file with what arrives on standard input; an existing file keeps its mode. */
export function writeRemote(path: string): Remote {
  const target = remotePath(path);
  return script(
    `p=${target}; d=$(dirname -- "$p"); [ -d "$d" ] || { echo "no such folder: $d" >&2; exit 66; }; if [ -e "$p" ]; then [ -f "$p" ] || { echo "not a regular file: $p" >&2; exit 66; }; fi; cat > "$p"`,
    `write ${word(path)}`,
  );
}

export interface RunResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
  durationMs: number;
}

/**
 * Private directory for shared connections. Short and fixed because a socket path is limited to about
 * 104 bytes; refused (no sharing) when another user owns it or others can enter it.
 */
function controlDir(): string {
  const dir = `/tmp/sypi-ssh-${process.getuid?.() ?? 0}`;
  try {
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const stat = lstatSync(dir);
    return stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0
      ? dir
      : "";
  } catch {
    return "";
  }
}

/**
 * Reuse one connection per host for a minute. ssh keeps the first value it reads, so the user's own
 * config comes first through `Include` and any Control* options it sets win over these defaults.
 */
function sharedConfig(userConfig: string): string {
  const dir = controlDir();
  if (dir === "") return userConfig;
  const text = `${userConfig === "/dev/null" ? "" : `Include "${userConfig}"\n`}Host *\n  ControlMaster auto\n  ControlPath ${dir}/%C\n  ControlPersist 60\n`;
  const path = join(dir, `config-${createHash("sha256").update(text).digest("hex").slice(0, 16)}`);
  try {
    if (!existsSync(path)) writeFileSync(path, text, { mode: 0o600 });
    return path;
  } catch {
    return userConfig;
  }
}

/**
 * ssh reads the same config the panel lists: `-F` the alternate path, else the file under `home`
 * when it exists, else `/dev/null` so ssh never falls back to the passwd home's config. ssh finds
 * `~` through the passwd entry, not HOME, so known_hosts is pinned under `home` explicitly (identity
 * files named in the config with `~` still resolve through passwd; absolute paths are unaffected).
 */
function configArgs(settings: Settings, home: string): string[] {
  const file = configFile(settings.configPath, home);
  const userConfig =
    file !== "" && (settings.configPath !== "" || existsSync(file)) ? file : "/dev/null";
  return [
    "-F",
    settings.multiplexing ? sharedConfig(userConfig) : userConfig,
    ...(home === "" ? [] : ["-o", `UserKnownHostsFile=${join(home, ".ssh", "known_hosts")}`]),
  ];
}

export function sshArgs(host: Host, settings: Settings, remote: string, home = ""): string[] {
  return [
    ...configArgs(settings, home),
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    "PermitLocalCommand=no",
    "-o",
    `ConnectTimeout=${settings.connectTimeout}`,
    "-o",
    "ClearAllForwardings=yes",
    ...(host.port === null ? [] : ["-p", String(host.port)]),
    "--",
    host.destination,
    remote,
  ];
}

/** The settings that name where ssh goes, or code it runs or loads on this machine. */
const APPROVED = [
  "hostname",
  "user",
  "port",
  "proxyjump",
  "proxycommand",
  "knownhostscommand",
  "localcommand",
  "permitlocalcommand",
  "pkcs11provider",
  "securitykeyprovider",
  "xauthlocation",
];

/** ssh's `[ssh://][user@]host[:port]` form of a jump, as arguments to `ssh -G`. */
function jumpArgs(jump: string): string[] {
  const spec = jump
    .trim()
    .replace(/^ssh:\/\//u, "")
    .replace(/\/$/u, "");
  const at = spec.lastIndexOf("@");
  const [, bracketed, name, port] =
    /^(?:\[([^\]]*)\]|([^:]*))(?::(\d+))?$/u.exec(spec.slice(at + 1)) ?? [];
  return [
    ...(at < 0 ? [] : ["-l", spec.slice(0, at)]),
    ...(port === undefined ? [] : ["-p", port]),
    "--",
    bracketed ?? name ?? spec.slice(at + 1),
  ];
}

type Setting = readonly [name: string, value: string];
/** `ssh -v -G` lists every option and every config line it reads. */
const RESOLVE_BYTES = 262_144;

/**
 * The settings of one destination as `ssh -G` reads them, with the `Match exec` commands it ran on the
 * way (only `-v` shows them).
 */
async function effective(target: string[], settings: Settings, home: string) {
  const result = await runProgram(
    settings.sshPath,
    [...configArgs(settings, home), "-v", "-G", ...target],
    settings,
    { timeoutMs: 10_000, outputBytes: RESOLVE_BYTES, stderrBytes: RESOLVE_BYTES, home },
  );
  const values = new Map(
    result.stdout.split("\n").map((line) => {
      const space = line.indexOf(" ");
      return [line.slice(0, space), line.slice(space + 1)];
    }),
  );
  if (result.exitCode !== 0 || !values.has("hostname")) {
    const said = result.stderr.replaceAll(/^(?:debug\d|OpenSSH_).*\n?/gmu, "").trim();
    throw new Error(`ssh cannot resolve ${target.at(-1)}: ${said.slice(0, 200)}${sandboxNote()}`);
  }
  // What was cut off could name a program nobody was shown.
  if (result.truncated || result.stderrTruncated)
    throw new Error(`ssh says too much about ${target.at(-1)} to check it all`);
  const approved: Setting[] = [
    ...APPROVED.map((key): Setting => [key, values.get(key) ?? ""]),
    ...[...result.stderr.matchAll(/^debug\d: Executing command: (.*?)\r?$/gmu)].map(
      (match): Setting => ["runs here to choose settings", match[1] ?? ""],
    ),
  ];
  return { values, approved };
}

/** A host with all an approval of it covers: `approval` is the digest of what `resolves` lists. */
export interface ResolvedHost extends Host {
  readonly approval: string;
  readonly resolves: readonly string[];
}

/**
 * What ssh itself would connect to (`ssh -G`, so Host, Match and Include all count), as the digest an
 * approval is bound to. No connection is made. Jump hosts count too: ssh starts them with the same
 * config but without our `-o` options.
 */
export async function resolveHost(
  host: Host,
  settings: Settings,
  home = "",
): Promise<ResolvedHost> {
  const { values, approved } = await effective(
    [...(host.port === null ? [] : ["-p", String(host.port)]), "--", host.destination],
    settings,
    home,
  );
  const seen = new Set<string>();
  const jumps = values.get("proxyjump")?.split(",") ?? [];
  // shortcut: stops after 8 jump hosts; a longer chain is approved by its names only past that.
  for (let at = 0; at < jumps.length && seen.size < 8; at++) {
    const jump = jumps[at] ?? "";
    if (jump === "none" || jump === "" || seen.has(jump)) continue;
    seen.add(jump);
    const next = await effective(jumpArgs(jump), settings, home);
    approved.push(["jump host", jump], ...next.approved);
    jumps.push(...(next.values.get("proxyjump")?.split(",") ?? []));
  }
  const approval = createHash("sha256")
    .update(JSON.stringify([host.source, ...approved.map(([, value]) => value)]))
    .digest("hex");
  const jump = values.get("proxyjump");
  const command = values.get("proxycommand");
  const proxy =
    jump && jump !== "none"
      ? `via ${jump}`
      : command && command !== "none"
        ? `proxy command: ${command}`
        : undefined;
  const resolves = approved.flatMap(([name, value]) => (value === "" ? [] : [`${name}: ${value}`]));
  return { ...host, approval, resolves, ...(proxy === undefined ? {} : { proxy }) };
}

/** scp between a local file and `remote` on the host; non-interactive like every ssh call here. */
export function scpArgs(
  host: Host,
  settings: Settings,
  direction: "upload" | "download",
  local: string,
  remote: string,
  home = "",
): string[] {
  // scp wants an IPv6 address in brackets: user@[::1]:path.
  const at = host.destination.lastIndexOf("@") + 1;
  const name = host.destination.slice(at);
  const far = `${host.destination.slice(0, at)}${name.includes(":") && !name.startsWith("[") ? `[${name}]` : name}:${remote}`;
  return [
    ...configArgs(settings, home),
    "-o",
    "BatchMode=yes",
    "-o",
    "PermitLocalCommand=no",
    "-o",
    `ConnectTimeout=${settings.connectTimeout}`,
    "-o",
    "ClearAllForwardings=yes",
    // SFTP mode: the remote shell never sees the path (older scp rejects -s and fails closed).
    "-s",
    ...(host.port === null ? [] : ["-P", String(host.port)]),
    "--",
    ...(direction === "upload" ? [local, far] : [far, local]),
  ];
}

function limited(chunks: Buffer[], cap: number): { text: string; truncated: boolean } {
  const all = Buffer.concat(chunks);
  const truncated = all.length > cap;
  const text = all.subarray(0, cap).toString("utf8");
  return { text: truncated ? text.replace(/\uFFFD$/u, "") : text, truncated };
}

/**
 * Runs `ssh` once. Output is capped while reading, the child is killed on timeout or abort, and the
 * promise settles when ssh exits even if a lingering control-master keeps the pipes open.
 */
export function runSsh(
  host: Host,
  settings: Settings,
  remote: string,
  options: RunOptions,
): Promise<RunResult> {
  return runProgram(
    settings.sshPath,
    sshArgs(host, settings, remote, options.home),
    settings,
    options,
  );
}

export interface RunOptions {
  timeoutMs: number;
  outputBytes: number;
  stderrBytes?: number;
  signal?: AbortSignal;
  input?: string;
  /** The runtime's home (SYPI_PLUGIN_HOME); "" when the host gave none. */
  home?: string;
}

/** Runs `program` (ssh or scp) with the plugin's fixed environment. */
export function runProgram(
  program: string,
  args: string[],
  settings: Settings,
  options: RunOptions,
): Promise<RunResult> {
  const started = Date.now();
  const { stderrBytes = STDERR_BYTES } = options;
  return new Promise((resolve, reject) => {
    const env: Record<string, string> = { PATH: SYSTEM_PATH };
    if (options.home) env["HOME"] = options.home;
    if (settings.agentSocket !== "") env["SSH_AUTH_SOCK"] = settings.agentSocket;
    const child = spawn(program, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });
    // A remote that exits early closes the pipe; the exit status already says what happened.
    child.stdin.on("error", () => {});
    child.stdin.end(options.input);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    // Keep one byte past the cap so truncation is detectable without buffering unbounded output.
    child.stdout.on("data", (chunk: Buffer) => {
      if (outBytes <= options.outputBytes) out.push(chunk);
      outBytes += chunk.length;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (errBytes <= stderrBytes) err.push(chunk);
      errBytes += chunk.length;
    });
    let timedOut = false;
    let settled = false;
    const kill = () => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 2000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, options.timeoutMs);
    options.signal?.addEventListener("abort", kill, { once: true });
    if (options.signal?.aborted) kill();
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", kill);
      const stdout = limited(out, options.outputBytes);
      const stderr = limited(err, stderrBytes);
      resolve({
        exitCode: code,
        signal,
        stdout: stdout.text,
        // 255 is ssh's own failure; any other status is the remote command's.
        stderr: code === 255 ? `${stderr.text}${sandboxNote()}` : stderr.text,
        truncated: stdout.truncated,
        stderrTruncated: stderr.truncated,
        timedOut,
        durationMs: Date.now() - started,
      });
      child.stdout.destroy();
      child.stderr.destroy();
    };
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const message = `Cannot run ${program}: ${error.message}`;
      reject(child.pid === undefined ? new SpawnFailure(message) : new Error(message));
    });
    // `close` waits for the pipes; after `exit` give trailing output a moment, then settle.
    child.on("close", finish);
    child.on("exit", (code, signal) => setTimeout(() => finish(code, signal), 150).unref());
  });
}
