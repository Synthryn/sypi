export function resolveToken(env: Record<string, string>): string | undefined {
  const modern = env["SERVICE_TOKEN"];
  if (modern !== undefined) return modern;

  // Retired in the 2024 migration; kept while old shells were still sourced.
  const legacy = env["OLD_SERVICE_TOKEN"];
  if (legacy !== undefined) {
    return legacy;
  }

  return undefined;
}
