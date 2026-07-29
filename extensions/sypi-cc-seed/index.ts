/**
 * sypi-cc-seed: session_start wiring over sypi-core/cc-seed, which owns the
 * lookup, parsing and write logic. Pure convenience; every failure is a
 * silent no-op.
 */
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import {
  findCcCredentials,
  hasAnthropicAuth,
  readAuthForSeed,
  seedAnthropicAuth,
  writeSeededAuth,
} from "../../core/cc-seed.ts";

async function seedIfPossible(pi: ExtensionAPI, ctx: ExtensionContext): Promise<void> {
  const auth = readAuthForSeed();
  if (auth === undefined || hasAnthropicAuth(auth)) return;
  const creds = await findCcCredentials(pi.exec);
  if (creds === undefined) return;
  if (!ctx.hasUI) return; // never seed silently
  const confirmed = await ctx.ui.confirm(
    "Seed Pi auth?",
    "Claude Code credentials were found on this machine. Copy them into Pi's auth.json so /login can be skipped?",
  );
  if (!confirmed) return;
  writeSeededAuth(seedAnthropicAuth(auth, creds));
  ctx.ui.notify("anthropic auth seeded from Claude Code", "info");
}

export default function sypiCcSeed(pi: ExtensionAPI): void {
  pi.on("session_start", async (_event, ctx): Promise<void> => {
    await seedIfPossible(pi, ctx);
  });
}
