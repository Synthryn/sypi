import {
  canonicalJson,
  digestText,
  npmCommand,
  runCommand,
} from "./release-candidate-pack-support.mjs";

const CHILD_ENVIRONMENT_KEYS = Object.freeze([
  "PATH",
  "HOME",
  "USERPROFILE",
  "TMPDIR",
  "TMP",
  "TEMP",
  "SystemRoot",
  "ComSpec",
  "PATHEXT",
  "LANG",
  "LC_ALL",
  "TZ",
  "CI",
  "npm_config_audit",
  "npm_config_cache",
  "npm_config_fund",
  "npm_config_loglevel",
  "npm_config_offline",
  "npm_config_progress",
  "npm_config_update_notifier",
  "npm_config_userconfig",
]);
const SENSITIVE_ENVIRONMENT_KEY =
  /(auth|credential|key|node_options|password|proxy|secret|token)/iu;
const MAX_CHILD_FAILURE_OUTPUT = 4096;
const TRUNCATED_CHILD_FAILURE_SUFFIX = "…[truncated]";

export function createChildEnvironment(environment) {
  const child = {};
  for (const key of CHILD_ENVIRONMENT_KEYS) {
    const value = environment[key];
    if (typeof value === "string") child[key] = value;
  }
  return child;
}

function redactEnvironmentSecrets(message, environment) {
  let redacted = message;
  for (const [key, value] of Object.entries(environment)) {
    if (!SENSITIVE_ENVIRONMENT_KEY.test(key) || typeof value !== "string" || value.length === 0)
      continue;
    redacted = redacted.replaceAll(value, "[redacted]");
  }
  return redacted;
}

export function redactChildFailure(error, environment) {
  const message = error instanceof Error ? error.message : String(error);
  const redacted = redactEnvironmentSecrets(message, environment);
  if (redacted.length <= MAX_CHILD_FAILURE_OUTPUT) return redacted;
  return `${redacted.slice(0, MAX_CHILD_FAILURE_OUTPUT - TRUNCATED_CHILD_FAILURE_SUFFIX.length)}${TRUNCATED_CHILD_FAILURE_SUFFIX}`;
}

function runConsumerCommand(command, args, options, environment) {
  try {
    return runCommand(command, args, options);
  } catch (error) {
    throw new Error(redactChildFailure(error, environment), { cause: error });
  }
}

export function installConsumer(consumer, environment, registryUrl) {
  runConsumerCommand(
    npmCommand(),
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      `--registry=${registryUrl}`,
      "--loglevel=error",
    ],
    {
      cwd: consumer,
      env: createChildEnvironment({ ...environment, npm_config_offline: "false" }),
      label: "installing release candidate consumer",
    },
    environment,
  );
}

export function runConsumer(consumer, environment, artifact) {
  const output = runConsumerCommand(
    process.execPath,
    ["verify.mjs"],
    {
      cwd: consumer,
      env: createChildEnvironment(environment),
      label: "running release candidate consumer",
    },
    environment,
  );
  const line = output
    .split(/\r?\n/u)
    .find((candidate) => candidate.startsWith("sytui-release-consumer: "));
  if (line === undefined) throw new Error("release candidate consumer did not emit a receipt");
  let receipt;
  try {
    receipt = JSON.parse(line.slice("sytui-release-consumer: ".length));
  } catch (error) {
    throw new Error("release candidate consumer emitted malformed receipt", { cause: error });
  }
  if (receipt.artifactDigest !== digestText(canonicalJson(artifact))) {
    throw new Error("release candidate consumer receipt is stale for the artifact");
  }
  return receipt;
}
