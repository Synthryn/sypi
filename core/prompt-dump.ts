/**
 * jardopi-core/prompt-dump — env-gated debug dump of the exact composed system
 * prompt (T-311). Off by default: a single env read and nothing else when
 * JARDOPI_DUMP_PROMPT is unset, so it costs nothing on the hot path.
 *
 * When set, each composed prompt is appended (with a labeled, timestamped
 * header) to a dump file. Two extensions tap this — jardopi-prompt dumps the
 * base composition at before_agent_start; jardopi-anthropic-billing dumps the
 * OAuth/API system variant it actually sends — so the helper lives in core.
 * Subagents inherit the env and the same jardopi home, so their prompts append
 * to the same file automatically.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { scratchRoot } from "./paths.ts";

/** Env var gating the dump. Unset/empty → disabled. */
export const DUMP_PROMPT_ENV = "JARDOPI_DUMP_PROMPT";

/** Truthy flags that mean "on, use the default path" rather than a target path. */
const ON_FLAGS = new Set(["1", "true", "yes", "on"]);

/**
 * The dump target path, or undefined when dumping is off. A bare on-flag
 * (`1`/`true`/…) selects the default file under the scratch state dir; any other
 * value is taken as the explicit target path.
 */
export function dumpPromptTarget(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env[DUMP_PROMPT_ENV]?.trim();
  if (raw === undefined || raw === "") return undefined;
  if (ON_FLAGS.has(raw.toLowerCase())) return join(scratchRoot(), "prompt-dump.txt");
  return raw;
}

/**
 * Append one labeled prompt section to the dump file when JARDOPI_DUMP_PROMPT is
 * set; a no-op (single env read) otherwise. Best-effort — a write failure is
 * swallowed so debug tracing never breaks a real request.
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
