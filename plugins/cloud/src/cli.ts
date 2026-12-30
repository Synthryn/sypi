import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { ACCOUNT, CloudError, REGION, type Configuration, type Provider } from "./config.ts";

export interface Ran {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
}
export interface RunOptions {
  readonly signal: AbortSignal | undefined;
  /** The call may have changed the account by the time it is stopped. */
  readonly writes?: boolean;
}

const USUAL = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/snap/bin"];
const MAX_BYTES = 4_000_000;
/** The clients quote a value they could not parse, which can be a local file's text. */
const withoutFileText = (message: string) =>
  message.replace(/(JSON received:|Received:)[\s\S]*/u, "$1 [cut]");
export const NOUN = { aws: "profile", gcloud: "project", az: "subscription" } as const;

/** What a call is pointed at: the account (AWS profile, GCP project, Azure subscription) and region, pins applied. */
export interface Where {
  readonly provider: Provider;
  readonly account: string | undefined;
  readonly region: string | undefined;
  readonly configuration: string | undefined;
}
export interface Wanted {
  readonly account?: string | undefined;
  readonly region?: string | undefined;
}

/** The settings' pin for a provider; empty strings mean unpinned. */
export function pins(config: Configuration, provider: Provider) {
  if (provider === "aws")
    return { account: config.awsProfile, region: config.awsRegion, configuration: "" };
  if (provider === "gcloud")
    return {
      account: config.gcloudProject,
      region: config.gcloudRegion,
      configuration: config.gcloudConfiguration,
    };
  return { account: config.azureSubscription, region: "", configuration: "" };
}

/** The pinned value, or the call's; a call may not name one other than the pin. */
const pick = (pinned: string, asked: string | undefined, what: string) => {
  if (asked !== undefined && pinned !== "" && asked !== pinned)
    throw new CloudError(
      `The ${what} is pinned to ${pinned} in the package settings; ${asked} is refused.`,
    );
  return pinned || asked;
};

export function pinTo(config: Configuration, provider: Provider, wanted: Wanted): Where {
  const pin = pins(config, provider);
  const noun = NOUN[provider];
  const account = pick(pin.account, wanted.account, noun);
  if (account !== undefined && !ACCOUNT.test(account))
    throw new CloudError(`${account} is not a valid ${noun}.`);
  if (provider === "az" && wanted.region !== undefined)
    throw new CloudError("Azure calls take no region: use the subscription (account).");
  const region = pick(pin.region, wanted.region, "region");
  if (region !== undefined && !REGION.test(region))
    throw new CloudError(`${region} is not a region name.`);
  return { provider, account, region, configuration: pin.configuration || undefined };
}

const folders = (config: Configuration): string[] => [
  ...config.path,
  dirname(process.execPath),
  ...(process.env["PATH"] ?? "").split(delimiter),
  ...USUAL,
];

/** The client's file: a path as given, or the first executable of that name in the search folders. */
export function locate(config: Configuration, provider: Provider): string | undefined {
  const program = config[provider];
  const candidates = program.includes("/")
    ? [program]
    : folders(config)
        .filter(Boolean)
        .map((dir) => join(dir, program));
  return candidates.find((file) => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

const REFUSAL =
  /^(An error occurred|usage:|ERROR:|Error:|Unable to locate credentials|The security token)/imu;

/** The environment and extra arguments that point a client at `where`. */
function aim(where: Where, args: readonly string[]) {
  const env: Record<string, string> = {};
  const extra: string[] = [];
  const { account, region, configuration } = where;
  if (where.provider === "aws") {
    env["AWS_PAGER"] = "";
    env["AWS_CLI_AUTO_PROMPT"] = "off";
    if (account) env["AWS_PROFILE"] = account;
    if (region) {
      env["AWS_REGION"] = region;
      env["AWS_DEFAULT_REGION"] = region;
    }
  } else if (where.provider === "gcloud") {
    env["CLOUDSDK_CORE_DISABLE_PROMPTS"] = "1";
    env["CLOUDSDK_CORE_DISABLE_USAGE_REPORTING"] = "true";
    if (configuration) env["CLOUDSDK_ACTIVE_CONFIG_NAME"] = configuration;
    if (account) env["CLOUDSDK_CORE_PROJECT"] = account;
    if (region)
      for (const key of ["COMPUTE", "FUNCTIONS", "RUN"]) env[`CLOUDSDK_${key}_REGION`] = region;
  } else {
    env["AZURE_CORE_NO_COLOR"] = "true";
    env["AZURE_CORE_COLLECT_TELEMETRY"] = "false";
    // `az account list` shows every subscription and takes none.
    const listing = args[0] === "account" && (args[1] === "list" || args[1] === "list-locations");
    if (account && !listing) extra.push("--subscription", account);
  }
  return { env, extra };
}

/** Why a program may have failed: set where SyPi runs this package in the command sandbox. */
const sandboxNote = (): string => {
  const note = process.env["SYPI_PLUGIN_SANDBOX_NOTE"];
  return note === undefined ? "" : `\n${note}`;
};

/** Runs a client with no shell until it exits, the timeout passes or the signal aborts. */
export function run(
  config: Configuration,
  where: Where,
  args: readonly string[],
  options: RunOptions,
): Promise<Ran> {
  const program = locate(config, where.provider);
  if (program === undefined)
    return Promise.reject(
      new CloudError(
        `${where.provider} is not installed (${config[where.provider]}). Install it or set ${where.provider} in the package settings to its path; nothing is downloaded.`,
      ),
    );
  const { promise, resolve: finish, reject } = Promise.withResolvers<Ran>();
  const effects = options.writes ? "unknown" : "none";
  const { env, extra } = aim(where, args);
  const child = spawn(program, [...args, ...extra], {
    env: {
      ...process.env,
      PATH: folders(config).filter(Boolean).join(delimiter),
      HOME: process.env["HOME"] ?? homedir(),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  let stopped: string | undefined;
  const stop = (why: string) => {
    stopped ??= why;
    child.kill("SIGKILL");
  };
  const limit = config.timeoutSeconds * 1000;
  const timer = setTimeout(
    () => stop(`${where.provider} ran over ${limit / 1000} s and was stopped`),
    limit,
  );
  const abort = () => stop(`${where.provider} was cancelled`);
  if (options.signal?.aborted) abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (piece: string) => {
    stdout += piece;
    if (stdout.length > MAX_BYTES) stop(`${where.provider} printed more than 4 MB and was stopped`);
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (piece: string) => {
    if (stderr.length < 8000) stderr += piece;
  });
  child.on("error", (error: NodeJS.ErrnoException) => {
    clearTimeout(timer);
    reject(new CloudError(`${where.provider} could not start: ${error.message}`));
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
    if (stopped !== undefined) reject(new CloudError(`${stopped}.`, effects));
    else if (code !== 0)
      reject(
        new CloudError(
          `${where.provider} ${args.slice(0, 2).join(" ")} failed (exit ${code}): ${withoutFileText(stderr.trim() || stdout.trim()).slice(0, 1500)}${sandboxNote()}`,
          // A refused request changed nothing; an unknown failure of a write may have.
          options.writes && !REFUSAL.test(stderr) ? "unknown" : "none",
        ),
      );
    else finish({ stdout, stderr, code });
  });
  return promise;
}
