import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { delimiter } from "node:path";
import { GithubError, queryString, type HttpRequest, type HttpResponse } from "./http.ts";

const DEFAULT_LIMIT = 262144;
const AUTH_TTL_MS = 30000;

interface Ran {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Output was longer than the limit and was cut. */
  readonly cut: boolean;
}

export const DEFAULT_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/snap/bin";
const PASSED = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GH_CONFIG_DIR",
  "XDG_CONFIG_HOME",
];
/** What `gh` runs with: a PATH that finds the usual install folders, HOME, and its own settings. */
export function ghEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(PASSED.flatMap((name) => (source[name] ? [[name, source[name]]] : []))),
    PATH: [source["PATH"], DEFAULT_PATH].filter(Boolean).join(delimiter),
    HOME: homedir(),
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    NO_COLOR: "1",
  };
}
function execute(
  command: string,
  args: readonly string[],
  input: string,
  options: { limit: number; timeoutMs: number; signal?: AbortSignal | undefined },
): Promise<Ran> {
  const { promise, resolve, reject } = Promise.withResolvers<Ran>();
  // Plugin processes get no inherited environment: `gh` needs a search path to be found and a home
  // to find its login in; a token variable the user did set is passed on.
  const child = spawn(command, [...args], {
    stdio: ["pipe", "pipe", "pipe"],
    env: ghEnvironment(),
    signal: options.signal,
  });

  const out: Buffer[] = [];
  let size = 0;
  let cut = false;
  let stderr = "";
  const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs);
  child.stdout.on("data", (chunk: Buffer) => {
    if (cut) return;
    const room = options.limit - size;
    out.push(chunk.subarray(0, room));
    size += Math.min(chunk.length, room);
    if (chunk.length > room) {
      cut = true;
      child.kill("SIGTERM");
    }
  });
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderr.length < 4096) stderr += chunk.toString("utf8");
  });
  child.on("error", (error: NodeJS.ErrnoException) => {
    clearTimeout(timer);
    reject(
      error.code === "ENOENT"
        ? new GithubError(`The GitHub CLI (${command}) was not found. Install it or set ghCommand.`)
        : new GithubError(`Could not run ${command}: ${error.message}`),
    );
  });
  child.on("close", (code, signal) => {
    clearTimeout(timer);
    if (signal === "SIGKILL" && !cut)
      reject(new GithubError(`${command} did not answer in ${options.timeoutMs} ms`));
    else resolve({ code, stdout: Buffer.concat(out).toString("utf8"), stderr, cut });
  });
  child.stdin.on("error", () => undefined);
  child.stdin.end(input);
  return promise;
}

/** `gh api -i` prints the status line and headers, a blank line, then the body. */
function parse(stdout: string): { status: number; body: string } | undefined {
  const status = /^HTTP\/[\d.]+ (\d{3})/u.exec(stdout)?.[1];
  const boundary = /\r?\n\r?\n/u.exec(stdout);
  if (!status || !boundary) return undefined;
  return { status: Number(status), body: stdout.slice(boundary.index + boundary[0].length) };
}

/** Sends API requests through the user's `gh`, which holds the login. No shell, fixed arguments. */
export function ghTransport(
  command: string,
  host: string,
  options: { timeoutMs: number; signal?: AbortSignal | undefined },
) {
  return async (request: HttpRequest): Promise<HttpResponse> => {
    const args = [
      "api",
      "--hostname",
      host,
      "-i",
      "-X",
      request.method,
      "-H",
      `Accept: ${request.accept}`,
      "-H",
      "X-GitHub-Api-Version: 2022-11-28",
      ...(request.body === "" ? [] : ["--input", "-"]),
      `${request.path.slice(1)}${queryString(request.query)}`,
    ];
    let ran: Ran;
    try {
      ran = await execute(command, args, request.body, {
        limit: request.limit ?? DEFAULT_LIMIT,
        ...options,
      });
    } catch (error) {
      if (error instanceof GithubError && request.method === "POST")
        throw new GithubError(error.message, "unknown");
      throw error;
    }
    const answer = parse(ran.stdout);
    if (!answer) {
      const said = ran.stderr.trim().slice(0, 300);
      throw new GithubError(
        said || `${command} exited with ${ran.code}`,
        request.method === "POST" ? "unknown" : "none",
      );
    }
    return { status: answer.status, body: answer.body, truncated: ran.cut };
  };
}

export type GhState = "ready" | "signed-out" | "missing";

/** Whether `gh` is installed and logged in for a host; remembered briefly so a burst of calls asks once. */
export class GhAuth {
  private readonly known = new Map<string, { state: GhState; at: number }>();
  async state(command: string, host: string): Promise<GhState> {
    const key = `${command}\0${host}`;
    const seen = this.known.get(key);
    if (seen && Date.now() - seen.at < AUTH_TTL_MS) return seen.state;
    let state: GhState;
    try {
      const ran = await execute(command, ["auth", "status", "--hostname", host], "", {
        limit: 4096,
        timeoutMs: 8000,
      });
      state = ran.code === 0 ? "ready" : "signed-out";
    } catch {
      state = "missing";
    }
    this.known.set(key, { state, at: Date.now() });
    return state;
  }
}
