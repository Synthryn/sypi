import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { productStateDir } from "./state-paths.ts";

export const DUMP_PROMPT_ENV = "SYPI_DUMP_PROMPT";

const ON_FLAGS = new Set(["1", "true", "yes", "on"]);

/** Resolve the opt-in diagnostic output path without creating state while disabled. */
export function dumpPromptTarget(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env[DUMP_PROMPT_ENV]?.trim();
  if (raw === undefined || raw === "") return undefined;
  if (ON_FLAGS.has(raw.toLowerCase())) return join(productStateDir(), "scratch", "prompt-dump.txt");
  return raw;
}

/** Append a diagnostic prompt snapshot without allowing debug I/O to fail a turn. */
export function dumpPrompt(
  label: string,
  text: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const target = dumpPromptTarget(env);
  if (target === undefined) return;
  try {
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString();
    appendFileSync(target, `\n===== ${stamp} :: ${label} =====\n${text}\n`, "utf8");
  } catch {
    // Debug output cannot interrupt a live turn.
  }
}
