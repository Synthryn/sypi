import { openSync, writeSync } from "node:fs";

/** What OSC 7501 reports about the agent. */
export type RunState = "idle" | "working" | "blocked" | "done" | "error";

const ST = "\x1b\\";
/** Indeterminate progress, and cleared (OSC 9;4). */
export const PROGRESS_ACTIVE = "\x1b]9;4;3\x07";
export const PROGRESS_CLEAR = "\x1b]9;4;0;\x07";
/** Removes every status record the terminal holds for this program. */
export const STATUS_CLEAR = `\x1b]7501;state=clear${ST}`;

/** The Program Status Protocol record: `state=<state>:app=sypi`; a blocked run says what it waits on. */
export const statusRecord = (state: RunState, kind?: "permission" | "question"): string =>
  `\x1b]7501;state=${state}${state === "blocked" && kind ? `:kind=${kind}` : ""}:app=sypi${ST}`;

/** tmux forwards a sequence only inside its DCS passthrough, with every ESC doubled. */
export const forMultiplexer = (sequence: string, env: NodeJS.ProcessEnv = process.env): string =>
  env["TMUX"] ? `\x1bPtmux;${sequence.replaceAll("\x1b", "\x1b\x1b")}${ST}` : sequence;

/**
 * Writes to the controlling terminal, skipping the app's captured stdout. Silent where there is
 * none (no TTY, headless, CI).
 */
export function ttyWriter(): (text: string) => void {
  let fd: number | null | undefined;
  return (text) => {
    if (fd === undefined) {
      try {
        fd = process.stdout.isTTY ? openSync("/dev/tty", "w") : null;
      } catch {
        fd = null;
      }
    }
    if (fd === null) return;
    try {
      writeSync(fd, text);
    } catch {
      fd = null;
    }
  };
}
