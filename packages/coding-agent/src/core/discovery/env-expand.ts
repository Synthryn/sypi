/**
 * Environment helpers for discovery. ${VAR} references in MCP command/args/env
 * values are substituted from the scan environment; PATH-style values keep
 * their native separator so expanded values stay usable for executable lookup.
 * Undefined variables are left literal so a malformed reference stays visible
 * in the discovered entry instead of silently vanishing.
 */
export function makeEnvExpander(
  env: Readonly<Record<string, string | undefined>>,
): (value: string) => string {
  return (value) =>
    value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string) => {
      const resolved = env[name];
      return resolved === undefined ? match : resolved;
    });
}
