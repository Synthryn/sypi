/**
 * jardopi-core/prompt-dump — env-gated debug dump of the exact composed
 * system prompt. Off by default (a single env read) when JARDOPI_DUMP_PROMPT
 * is unset. Shared in core since two extensions tap it.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { scratchRoot } from "./paths.ts";

export const DUMP_PROMPT_ENV = "JARDOPI_DUMP_PROMPT";

/** Truthy flags that mean "on, use the default path" rather than a target path. */
const ON_FLAGS = new Set(["1", "true", "yes", "on"]);

/**
 * The dump target path, or undefined when off. A bare on-flag selects the
 * default scratch file; any other value is the explicit target path.
 */
export function dumpPromptTarget(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env[DUMP_PROMPT_ENV]?.trim();
  if (raw === undefined || raw === "") return undefined;
  if (ON_FLAGS.has(raw.toLowerCase())) return join(scratchRoot(), "prompt-dump.txt");
  return raw;
}

/**
 * Append one labeled prompt section to the dump file when enabled; a no-op
 * otherwise. Best-effort — a write failure never breaks a real request.
 */
export function dumpPrompt(
  label: string,
  text: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const target = dumpPromptTarget(env);
  if (target === undefined) return;
  try {
    mkdirSync(dirname(target), { recursive: true });
    const stamp = new Date().toISOString();
    appendFileSync(target, `\n===== ${stamp} :: ${label} =====\n${text}\n`, "utf8");
  } catch {
    // debug dump is best-effort; a write error must never surface into a request
  }
}
