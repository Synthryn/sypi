import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname } from "node:path";
import { CONTEXT, isProtected, KubeError, NAMESPACE, type Configuration } from "./config.ts";

export interface Ran {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
}
export interface RunOptions {
  readonly signal: AbortSignal | undefined;
  /** The call may have changed the cluster by the time it is stopped. */
  readonly writes?: boolean;
  /** Exit codes that are not failures (`kubectl diff` exits 1 when there is a difference). */
  readonly okCodes?: readonly number[];
  readonly timeoutMs?: number;
}

const USUAL = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
const MAX_BYTES = 4_000_000;

/** Runs kubectl with no shell until it exits, the timeout passes or the signal aborts. */
export function kubectl(
  config: Configuration,
  args: readonly string[],
  options: RunOptions,
): Promise<Ran> {
  const { promise, resolve: finish, reject } = Promise.withResolvers<Ran>();
  const effects = options.writes ? "unknown" : "none";
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: [dirname(process.execPath), process.env["PATH"], ...USUAL]
      .filter(Boolean)
      .join(delimiter),
    HOME: process.env["HOME"] ?? homedir(),
    ...(config.kubeconfig === "" ? {} : { KUBECONFIG: config.kubeconfig }),
  };
  const child = spawn(config.kubectl, [...args], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  let stopped: string | undefined;
  const stop = (why: string) => {
    stopped ??= why;
    child.kill("SIGKILL");
  };
  const limit = options.timeoutMs ?? config.timeoutSeconds * 1000;
  const timer = setTimeout(() => stop(`kubectl ran over ${limit / 1000} s and was stopped`), limit);
  const abort = () => stop("kubectl was cancelled");
  if (options.signal?.aborted) abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (piece: string) => {
    stdout += piece;
    if (stdout.length > MAX_BYTES) stop("kubectl printed more than 4 MB and was stopped");
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (piece: string) => {
    if (stderr.length < 8000) stderr += piece;
  });
  child.on("error", (error: NodeJS.ErrnoException) => {
    clearTimeout(timer);
    reject(
      new KubeError(
        error.code === "ENOENT"
          ? `kubectl is not installed${config.kubectl === "kubectl" ? "" : ` (${config.kubectl})`}. Install it, or set where it is in the package settings.`
          : `kubectl could not start: ${error.message}`,
      ),
    );
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
    if (stopped !== undefined) reject(new KubeError(`${stopped}.`, effects));
    else if (code !== 0 && !(options.okCodes ?? []).includes(code ?? -1))
      reject(
        new KubeError(
          `kubectl ${args.find((arg) => !arg.startsWith("-")) ?? ""} failed (exit ${code}): ${(stderr.trim() || stdout.trim()).slice(0, 1500)}`,
          // A refused request changed nothing; an unknown failure of a write may have.
          options.writes && !/^(error from server|error: )/imu.test(stderr) ? "unknown" : "none",
        ),
      );
    else finish({ stdout, stderr, code });
  });
  return promise;
}

/** Where a call goes: the context kubectl is told to use, and the namespace when one applies. */
export interface Target {
  readonly context: string;
  readonly namespace: string | undefined;
  readonly protected: boolean;
}
export interface Wanted {
  readonly context?: string | undefined;
  readonly namespace?: string | undefined;
}

/** The context kubectl would use now (its current one); undefined when none is set. */
async function currentContext(
  config: Configuration,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const ran = await kubectl(config, ["config", "current-context"], {
    signal,
    okCodes: [1],
    timeoutMs: 10_000,
  });
  const name = ran.stdout.trim();
  return ran.code === 0 && name !== "" ? name : undefined;
}

/** The pinned value, or the call's; a call may not name one other than the pin. */
const pick = (pinned: string, asked: string | undefined, what: string) => {
  if (asked !== undefined && pinned !== "" && asked !== pinned)
    throw new KubeError(
      `The ${what} is pinned to ${pinned} in the package settings; ${asked} is refused.`,
    );
  return pinned || asked;
};

/** Applies the pins: a call may not name a context or namespace other than the pinned one. */
export async function resolve(
  config: Configuration,
  wanted: Wanted,
  signal: AbortSignal | undefined,
): Promise<Target> {
  const named = pick(config.context, wanted.context, "context");
  if (named !== undefined && !CONTEXT.test(named))
    throw new KubeError(`${named} is not a context name.`);
  const namespace = pick(config.namespace, wanted.namespace, "namespace");
  if (namespace !== undefined && !NAMESPACE.test(namespace))
    throw new KubeError(`${namespace} is not a namespace name.`);
  // The context is always passed explicitly, so a switch elsewhere cannot redirect a call that was checked.
  const context = named ?? (await currentContext(config, signal));
  if (context === undefined)
    throw new KubeError(
      "No kubectl context is set: run kubectl config use-context, or pin one in the package settings.",
    );
  return { context, namespace, protected: isProtected(config, context) };
}

/** `--context`/`--namespace` for a namespaced call (`all` lists every namespace instead). */
export const scope = (target: Target, all = false): string[] => [
  `--context=${target.context}`,
  ...(all
    ? ["--all-namespaces"]
    : target.namespace === undefined
      ? []
      : [`--namespace=${target.namespace}`]),
];

/** Refuses a mutation on a protected context unless the settings and the call allow it. */
export function guard(config: Configuration, target: Target, allowProtected: unknown): void {
  if (!target.protected || config.protectedMutations === "allow") return;
  if (config.protectedMutations === "never")
    throw new KubeError(
      `${target.context} is a protected context (it matches protectedContexts) and protectedMutations is "never": nothing was changed.`,
    );
  if (allowProtected !== true)
    throw new KubeError(
      `${target.context} is a protected context (it matches protectedContexts): nothing was changed. If the user really wants this change there, repeat the call with allowProtected: true.`,
    );
}
