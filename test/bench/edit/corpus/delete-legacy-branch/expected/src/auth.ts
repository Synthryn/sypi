export function resolveToken(env: Record<string, string>): string | undefined {
  const modern = env["SERVICE_TOKEN"];
  if (modern !== undefined) return modern;

  return undefined;
}
