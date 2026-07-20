/**
 * jardopi-bash-timeout — default + max bash timeout policy (PLAN ext #17).
 *
 * A cheap safety net: give every bash call a default timeout when it has none,
 * and cap any over-long timeout at a hard maximum so a runaway command can't
 * hang the session. Pure policy in `applyTimeout`, wired to `tool_call`.
 *
 * When that cap fires, Pi's bash tool SIGKILLs the command and returns an error
 * result — but a bare "Command timed out" reads like a dead end. `timeoutHint`
 * (wired to `tool_result`) appends a nudge so the model re-runs with a longer
 * timeout instead of retrying the same doomed command.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { activeProfile, readProfile } from "../../core/index.ts";

/** Applied when a bash call specifies no timeout (code-default fallback). */
export const DEFAULT_TIMEOUT_MS = 120_000;
/** Hard ceiling; any larger request is capped to this (code-default fallback). */
export const MAX_TIMEOUT_MS = 600_000;

/** Pi's bash tool measures its `timeout` param in SECONDS (bash.js multiplies it
 *  by 1000 before spawning, and its kill message reports that same seconds
 *  value). This policy works in milliseconds, so we convert at the injection
 *  boundary: requested seconds in, resolved cap in seconds out. */
export const MS_PER_SECOND = 1000;

export interface TimeoutPolicy {
  timeout: number;
  changed: boolean;
}

/** Resolve the effective timeout for a (possibly missing) requested value. */
export function applyTimeout(requested: unknown, defaultMs: number, maxMs: number): TimeoutPolicy {
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested <= 0) {
    return { timeout: defaultMs, changed: true };
  }
  if (requested > maxMs) return { timeout: maxMs, changed: true };
  return { timeout: requested, changed: false };
}

/** Requested `timeout` values arrive in Pi's unit (seconds); the policy math is
 *  in milliseconds. Scale numeric requests up; pass non-numbers through so
 *  applyTimeout still treats them as missing and defaults. */
export function requestedToMs(timeout: unknown): unknown {
  return typeof timeout === "number" ? timeout * MS_PER_SECOND : timeout;
}

interface BashCallEvent {
  toolName: string;
  input: Record<string, unknown>;
}

/** Signature Pi's bash tool writes when a command hits its timeout cap
 *  (pi bash.js: `Command timed out after N seconds`). */
const TIMEOUT_KILL = /Command timed out after (\d+) seconds/;

/** Flatten (string | text-block[]) tool-result content to searchable text. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      typeof block === "object" &&
      block !== null &&
      typeof (block as { text?: unknown }).text === "string"
        ? (block as { text: string }).text
        : "",
    )
    .join("");
}

/** The retry hint for a timeout-killed bash result, or undefined when the result
 *  is not a timeout kill. Echoes the cap Pi reported so it matches the line the
 *  model already sees. */
export function timeoutHint(content: unknown): string | undefined {
  const secs = TIMEOUT_KILL.exec(resultText(content))?.[1];
  if (secs === undefined) return undefined;
  return `killed at ${secs}s cap — re-run with a longer timeout (profile bashTimeout)`;
}

interface BashResultEvent {
  toolName: string;
  content: unknown;
}

/** The tool-result content blocks we return — literal `type` so the patch is
 *  assignable to Pi's `(TextContent | ImageContent)[]`. Non-text blocks pass
 *  through untouched. */
type ResultBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export default function (pi: ExtensionAPI): void {
  pi.on("tool_call", async (event, _ctx) => {
    const typed = event as unknown as BashCallEvent;
    if (typed.toolName !== "bash") return undefined;
    const profile = readProfile(activeProfile());
    const defaultMs = profile?.bashTimeout?.defaultMs ?? DEFAULT_TIMEOUT_MS;
    const maxMs = profile?.bashTimeout?.maxMs ?? MAX_TIMEOUT_MS;
    const policy = applyTimeout(requestedToMs(typed.input["timeout"]), defaultMs, maxMs);
    // Inject in Pi's seconds unit so the resolved ms cap is the real wall-clock.
    if (policy.changed) typed.input["timeout"] = policy.timeout / MS_PER_SECOND;
    return undefined;
  });

  pi.on("tool_result", async (event, _ctx) => {
    const typed = event as unknown as BashResultEvent;
    if (typed.toolName !== "bash") return undefined;
    const hint = timeoutHint(typed.content);
    if (hint === undefined) return undefined;
    const blocks: ResultBlock[] = Array.isArray(typed.content)
      ? (typed.content as ResultBlock[])
      : typeof typed.content === "string"
        ? [{ type: "text", text: typed.content }]
        : [];
    const hintBlock: ResultBlock = { type: "text", text: `\n\n${hint}` };
    return { content: [...blocks, hintBlock] };
  });
}
