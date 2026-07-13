/** `jardopi list` — installed vs available (ready) vs ignored. */
import { readCatalog, readManifest, type CliEnv } from "./lib.ts";

export function listCommand(env: CliEnv): number {
  const catalog = readCatalog(env.repoRoot);
  const manifest = readManifest(env);
  const lines: string[] = [];
  for (const ext of catalog.extensions.toSorted((a, b) => a.tier - b.tier)) {
    const installed = manifest.extensions[ext.name] !== undefined;
    const ignored = manifest.ignore.includes(ext.name);
    const status = ignored ? "ignored" : installed ? "installed" : ext.ready ? "available" : "wip";
    lines.push(`${status.padEnd(10)} tier-${ext.tier}  ${ext.name}`);
  }
  lines.push(
    `\ncore: ${manifest.core !== undefined ? `installed (${manifest.core.hash})` : "not installed"}`,
  );
  console.log(lines.join("\n"));
  return 0;
}
