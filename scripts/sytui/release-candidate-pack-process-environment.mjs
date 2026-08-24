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
  return Object.fromEntries(
    CHILD_ENVIRONMENT_KEYS.map((key) => [key, environment[key]]).filter(
      ([, value]) => typeof value === "string",
    ),
  );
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
