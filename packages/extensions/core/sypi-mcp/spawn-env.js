/**
 * sypi-mcp/spawn-env — env scoping for stdio MCP server children.
 *
 * A spawned server is arbitrary third-party code, and the host env routinely
 * carries provider credentials. By default a child therefore receives only a
 * minimal safe base env plus the vars its config explicitly declares; the full
 * host `process.env` requires an explicit opt-in.
 */
/**
 * Vars a stdio server child keeps without opting into inheritance: enough
 * platform context to execute at all (binary resolution, HOME, temp, locale),
 * plus the proxy trio — without it a server behind a corporate proxy silently
 * loses networking — and nothing that could carry host provider credentials.
 * Matched case-insensitively so the Windows and lowercase spellings resolve too.
 */
const SAFE_SPAWN_ENV_VARS = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "COMSPEC",
  "PATHEXT",
  "WINDIR",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
]);
/**
 * Resolve the env a stdio server child receives: the minimal safe base plus
 * the config's declared vars, or the full host env only under an explicit
 * `inheritEnv: true` (declared vars still win).
 */
export function resolveSpawnEnv(config) {
  if (config.inheritEnv === true) {
    return config.env === undefined ? { ...process.env } : { ...process.env, ...config.env };
  }
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && SAFE_SPAWN_ENV_VARS.has(name.toUpperCase())) env[name] = value;
  }
  return config.env === undefined ? env : { ...env, ...config.env };
}
/** Narrow a classified stdio server to the spawn config its transport needs. */
export function stdioSpawnConfig(server) {
  return {
    command: server.command,
    args: server.args,
    ...(server.env !== undefined ? { env: server.env } : {}),
    ...(server.inheritEnv === true ? { inheritEnv: true } : {}),
  };
}
