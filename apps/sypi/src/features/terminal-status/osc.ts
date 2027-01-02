import { createHash } from "node:crypto";
import { openSync, writeSync } from "node:fs";
import { isAbsolute } from "node:path";
import { clipLine } from "../../../../../packages/plugin-sdk/src/text.ts";
import { NON_BLOCKING, writeAvailable } from "../../terminal-write.ts";

/** What OSC 7501 reports about the agent. */
export type RunState = "idle" | "working" | "blocked" | "done" | "error";

const ST = "\x1b\\";
/** Indeterminate progress, paused, and cleared (OSC 9;4). Kitty before 1.0 keeps a bar whose clear ends in `;`. */
export const PROGRESS_ACTIVE = "\x1b]9;4;3\x07";
export const PROGRESS_PAUSED = "\x1b]9;4;4;100\x07";
export const PROGRESS_CLEAR = "\x1b]9;4;0\x07";
/** Removes every status record the terminal holds for this program. */
export const STATUS_CLEAR = `\x1b]7501;state=clear${ST}`;

/** Terminals known to read OSC 7501 and 7577: Rex sets `REX_BLOCK`, and a token means a host that reads resume records. */
export const supportsStatusProtocol = (env: NodeJS.ProcessEnv, token?: string): boolean =>
  env["REX_BLOCK"] !== undefined || token !== undefined;

/**
 * Terminals known to draw OSC 9;4 progress. Others may show each update as a popup (Kitty before
 * 0.38, which the environment cannot tell from a newer one). tmux reads it or swallows it; screen
 * is left out. WezTerm draws it only in builds after 20240203.
 */
export function supportsProgress(env: NodeJS.ProcessEnv): boolean {
  if (env["TMUX"]) return true;
  if (env["STY"]) return false;
  if (env["REX_BLOCK"] !== undefined || env["WT_SESSION"] || env["TERM"] === "xterm-ghostty")
    return true;
  const program = env["TERM_PROGRAM"];
  if (program === "WezTerm") return Number(env["TERM_PROGRAM_VERSION"]?.slice(0, 8)) > 20_240_203;
  return program === "ghostty" || program === "iTerm.app";
}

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
const base64 = (value: string) => Buffer.from(value, "utf8").toString("base64");
/** Free text of a record: base64, and without control characters, for which a terminal drops the whole record. */
const recordText = (value: string) => base64(clipLine(value.replace(/\p{Cc}+/gu, " "), MSG_LIMIT));
/** The Program Status Protocol record: `state=<state>:app=sypi` plus what is known; a blocked run says what it waits on. */
export function statusRecord(fields: StatusFields): string {
  const parts = [`state=${fields.state}`];
  if (fields.state === "blocked" && fields.kind) parts.push(`kind=${fields.kind}`);
  parts.push("app=sypi");
  if (fields.id !== undefined) parts.push(`id=${escapeField(fields.id)}`);
  if (fields.title) parts.push(`title=${recordText(fields.title)}`);
  if (fields.msg) parts.push(`msg=${recordText(fields.msg)}`);
  if (fields.model) parts.push(`model=${escapeField(fields.model)}`);
  if (fields.tokens !== undefined) parts.push(`tokens=${Math.max(0, Math.round(fields.tokens))}`);
  return `\x1b]7501;${parts.join(":")}${ST}`;
}

/** Removes the record of one child that is gone. */
export const childClear = (id: string): string =>
  `\x1b]7501;state=clear:id=${escapeField(id)}${ST}`;

/** The longest OSC 7577 record a terminal accepts. */
const RECORD_LIMIT = 2048;

/** One OSC 7577 record (revision 0.6): the token only signs it and is never written. */
function signed(token: string, keys: string, pid: number, time: number): string {
  const body = `pid=${pid}:time=${time}:${keys}`;
  const mac = createHash("sha256").update(`${body}:${token}`).digest("hex");
  return `\x1b]7577;${body}:mac=${mac}${ST}`;
}

const now = () => Math.floor(Date.now() / 1000);

/** Drops the resume record: sent on a deliberate quit. */
export const resumeClear = (token: string, pid = process.pid, time = now()): string =>
  signed(token, "clear=1", pid, time);

/**
 * The command that continues the session. A folder the record cannot carry (control characters, or
 * too long) clears the record instead, so an older session is not offered back.
 */
export function resumeRecord(
  token: string,
  sessionId: string,
  cwd: string,
  /** The flags of the runtime that holds the session. */
  runtimeFlags: readonly string[] = [],
  pid = process.pid,
  time = now(),
): string {
  const argv = ["sypi", ...runtimeFlags, `--resume=${sessionId}`];
  if (isAbsolute(cwd) && ![...argv, cwd].some((value) => /\p{Cc}/u.test(value))) {
    const keys = `argv=${argv.map(base64).join(",")}:cwd=${base64(cwd)}`;
    const record = signed(token, keys, pid, time);
    if (Buffer.byteLength(record) <= RECORD_LIMIT) return record;
  }
  return resumeClear(token, pid, time);
}

/** tmux forwards a sequence only inside its DCS passthrough, with every ESC doubled. */
export const forMultiplexer = (sequence: string, env: NodeJS.ProcessEnv = process.env): string =>
  env["TMUX"] ? `\x1bPtmux;${sequence.replaceAll("\x1b", "\x1b\x1b")}${ST}` : sequence;

/**
 * Writes to the controlling terminal, skipping the app's captured stdout. Silent where there is
 * none (no TTY, headless, CI).
 */
export function ttyWriter(platform: NodeJS.Platform = process.platform): (text: string) => void {
  // Windows has no /dev/tty; CONOUT$ is the console output of the process.
  const windows = platform === "win32";
  let fd: number | null | undefined;
  return (text) => {
    if (fd === undefined) {
      try {
        fd = process.stdout.isTTY
          ? openSync(windows ? "\\\\.\\CONOUT$" : "/dev/tty", windows ? "w" : NON_BLOCKING)
          : null;
      } catch {
        fd = null;
      }
    }
    if (fd === null) return;
    try {
      if (windows) writeSync(fd, text);
      else writeAvailable(fd, text);
    } catch {
      fd = null;
    }
  };
}

/** The app's own writer for complete OSC strings; only the newer SyTUI has one. */
type WriteSequence = (
  sequence: string,
) => Promise<{ readonly written: boolean; readonly reason?: string }>;

let queued: WriteSequence | undefined;

/** Hands {@link liveWriter} the running app; none once it has left the terminal. */
export function queueThrough(app: object | undefined): void {
  const live: { readonly writeSequence?: WriteSequence } | undefined = app;
  queued = live?.writeSequence;
}

/**
 * The writer for the OSC strings sent while the app runs (9;4, 7501, 7577): through SyTUI's
 * `writeSequence`, which keeps each one in order with frames. `direct` writes where the app has no
 * such call (the published SyTUI), is not started, or has no terminal of its own to queue on.
 * Records sent while quitting stay on {@link ttyWriter}, which writes at once.
 */
export function liveWriter(
  direct: (sequence: string) => void = ttyWriter(),
): (sequence: string) => void {
  return (sequence) => {
    if (queued === undefined) return direct(sequence);
    void queued(sequence)
      .then((receipt) => {
        if (!receipt.written && receipt.reason === "unavailable") direct(sequence);
        return undefined;
      })
      .catch(() => direct(sequence));
  };
}
