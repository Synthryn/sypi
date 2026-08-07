/**
 * The command run behind `PackageInstallHost.runCommand` — npm and git
 * installs share this one non-capturing spawn. Stdout is handed straight to
 * the real terminal exactly as before (raw fd inheritance, or the takeover
 * fd during an interactive session), so live install/clone progress looks
 * unchanged. Stderr is additionally piped and teed: every chunk still goes
 * out live to the same destination it always did, while a bounded copy is
 * kept so a non-zero exit can report the tool's own reason instead of only
 * its exit code.
 */

import { getEnv, spawnProcess, waitForChildProcess } from "../utils/child-process.ts";
import { isStdoutTakenOver } from "./output-guard.ts";

// Bounds memory while the command runs, independent of how much of that
// ends up displayed (below) — a chatty but ultimately successful command
// must not grow this without limit.
const MAX_CAPTURED_STDERR_CHARS = 65536;
// A failure notice is not a log viewer: keep only enough of the tail to
// show the tool's own reason, and say plainly when more was cut.
const MAX_REASON_CHARS = 2000;

// Registry credentials a failed npm request can echo back into its own
// stderr: an `.npmrc`-style scoped token assignment, HTTP basic auth
// embedded in the request URL, and an Authorization header value from
// verbose/debug output. Stripped before any command's stderr becomes a
// displayed failure reason. This is deliberately a small, targeted list
// rather than a reuse of core/tool-result-redaction.ts's ToolResultRedactor:
// that redactor is session-owned (a persistent secret memory and marker map
// keyed by agentDir) built to keep secrets out of model-visible tool
// output across a whole session — a different, heavier contract than a
// one-shot, human-facing failure message that must never round-trip back
// through a "restore the real value" map.
const NPMRC_TOKEN_ASSIGNMENT = /(\/\/\S*\/:_(?:authToken|password|auth)=)\S+/gi;
const URL_BASIC_AUTH = /(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi;
const AUTH_HEADER_VALUE = /(authorization\s*[:=]\s*(?:bearer|basic)\s+)\S+/gi;

function redactCommandOutput(text: string): string {
  return text
    .replace(NPMRC_TOKEN_ASSIGNMENT, "$1[redacted]")
    .replace(URL_BASIC_AUTH, "$1[redacted]@")
    .replace(AUTH_HEADER_VALUE, "$1[redacted]");
}

/** The bounded failure reason to append to an error message, or undefined when the command said nothing on stderr. Redaction happens once, over the whole assembled message — see {@link runManagedCommand}. */
function describeFailure(capturedStderr: string): string | undefined {
  const trimmed = capturedStderr.trim();
  if (trimmed === "") return undefined;
  if (trimmed.length <= MAX_REASON_CHARS) return trimmed;
  return `[output truncated to the last ${MAX_REASON_CHARS} characters]\n${trimmed.slice(-MAX_REASON_CHARS)}`;
}

/**
 * Run one command to completion with no output captured for the caller —
 * npm and git both write their own progress straight through, exactly as a
 * direct shell invocation would. Rejects on a non-zero exit (or a spawn
 * error) with the command's own stderr appended when it said anything.
 */
export function runManagedCommand(
  command: string,
  args: string[],
  options?: { cwd?: string },
): Promise<void> {
  const child = spawnProcess(command, args, {
    cwd: options?.cwd,
    stdio: isStdoutTakenOver() ? ["ignore", 2, "pipe"] : ["inherit", "inherit", "pipe"],
    env: getEnv(),
  });
  let capturedStderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    process.stderr.write(chunk);
    capturedStderr = (capturedStderr + chunk.toString("utf-8")).slice(-MAX_CAPTURED_STDERR_CHARS);
  });
  return waitForChildProcess(child).then((code) => {
    if (code === 0) return;
    const reason = describeFailure(capturedStderr);
    const message = `${command} ${args.join(" ")} failed with code ${code}${reason === undefined ? "" : `: ${reason}`}`;
    // Redact the whole message, not just the captured-stderr part: the argv
    // echo above can itself carry a credential (an install spec that is a
    // URL with embedded basic auth, for one).
    throw new Error(redactCommandOutput(message));
  });
}
