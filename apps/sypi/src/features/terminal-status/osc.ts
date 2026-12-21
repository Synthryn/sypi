import { openSync, writeSync } from "node:fs";

/** What OSC 7501 reports about the agent. */
export type RunState = "idle" | "working" | "blocked" | "done" | "error";

const ST = "\x1b\\";
/** Indeterminate progress, and cleared (OSC 9;4). */
export const PROGRESS_ACTIVE = "\x1b]9;4;3\x07";
export const PROGRESS_CLEAR = "\x1b]9;4;0;\x07";
/** Removes every status record the terminal holds for this program. */
export const STATUS_CLEAR = `\x1b]7501;state=clear${ST}`;

/** Terminals known to read OSC 7501 and 7577: Rex sets `REX_BLOCK`, and a token means a host that reads resume records. */
export const supportsStatusProtocol = (env: NodeJS.ProcessEnv): boolean =>
  env["REX_BLOCK"] !== undefined || (env["OSC7577_TOKEN"] ?? "") !== "";

/** Makes a value safe as a record field: no control bytes, and `%`, `:`, `=`, `;` percent-encoded so fields split cleanly. */
export function escapeField(value: string): string {
  return value.replace(
    /[\p{Cc}%:=;]/gu,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );
}

/** What one OSC 7501 record says; the optional fields are left out when absent. */
export interface StatusFields {
  readonly state: RunState;
  readonly kind?: "permission" | "question" | undefined;
  readonly msg?: string | undefined;
  readonly model?: string | undefined;
  readonly tokens?: number | undefined;
  /** Set for a child (subagent) record: its run ID and label. */
  readonly id?: string | undefined;
  readonly title?: string | undefined;
}

const MSG_LIMIT = 120;
const clip = (text: string): string => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > MSG_LIMIT ? `${flat.slice(0, MSG_LIMIT - 1)}…` : flat;
};

/** The Program Status Protocol record: `state=<state>:app=sypi` plus what is known; a blocked run says what it waits on. */
export function statusRecord(fields: StatusFields): string {
  const parts = [`state=${fields.state}`];
  if (fields.state === "blocked" && fields.kind) parts.push(`kind=${fields.kind}`);
  parts.push("app=sypi");
  if (fields.id !== undefined) parts.push(`id=${escapeField(fields.id)}`);
  if (fields.title) parts.push(`title=${escapeField(clip(fields.title))}`);
  if (fields.msg) parts.push(`msg=${escapeField(clip(fields.msg))}`);
  if (fields.model) parts.push(`model=${escapeField(fields.model)}`);
  if (fields.tokens !== undefined) parts.push(`tokens=${Math.max(0, Math.round(fields.tokens))}`);
  return `\x1b]7501;${parts.join(":")}${ST}`;
}

/** Removes the record of one child that is gone. */
export const childClear = (id: string): string =>
  `\x1b]7501;state=clear:id=${escapeField(id)}${ST}`;

/** The resume record OSC 7577: the command that continues the session, under the host's token. */
export const resumeRecord = (token: string, sessionId: string, cwd: string): string =>
  `\x1b]7577;token=${escapeField(token)}:app=sypi:cmd=${escapeField(`sypi --resume ${sessionId}`)}:cwd=${escapeField(cwd)}${ST}`;

/** Drops the resume record: sent on a deliberate quit. */
export const resumeClear = (token: string): string =>
  `\x1b]7577;token=${escapeField(token)}:clear=1${ST}`;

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
