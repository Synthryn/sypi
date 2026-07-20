/**
 * jardopi-stdin — pipe a command's output straight into the first turn (T-245).
 *
 * The Unix-native gesture for a CLI-heavy workflow is `cat error.log | agent`:
 * feed a command's output into the session as context instead of copy-pasting it
 * into the prompt. Pi's interactive TUI reads keystrokes from the terminal, so
 * when stdin is a *pipe* (not a TTY) that piped content is otherwise orphaned —
 * nobody reads it. This extension closes that gap.
 *
 * On `session_start`, if stdin is piped and carries content, it reads that
 * content once (bounded) and delivers it as the session's first user message via
 * the fail-closed `deliverUserMessage` core helper (L1 — core is the only import).
 *
 * Guards, in order:
 *  - Only in `tui` mode. In `rpc`/`json`/`print` Pi itself owns stdin as its
 *    protocol channel; reading it would double-read the host's input. The run
 *    mode IS the feature-detection for "does Pi already drain stdin".
 *  - Only when stdin is NOT a TTY. An interactive terminal is left completely
 *    untouched — we never block waiting on, or consume, the REPL's keyboard input.
 *  - Only when there is real content; an empty or whitespace-only pipe no-ops.
 *
 * Deliberately token-cheap and NOT local-LLM-forward: zero model tokens, no tool
 * on the model surface (L2), no state written anywhere (L3). The read is capped
 * in bytes so a piped multi-MB file can't blow context, and bounded in time so a
 * never-closing pipe (`tail -f | agent`) can never hang session start.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { deliverUserMessage } from "../../core/index.ts";

/** Hard ceiling on ingested stdin. 128 KiB (~32k tokens) is generous for a log
 * tail yet bounded enough that a stray multi-MB pipe never floods the context. */
export const MAX_STDIN_BYTES = 128 * 1024;

/** How long to wait for a pipe to reach EOF before ingesting what we have. A
 * finite `cat file` hits EOF immediately; this only bounds a streaming source so
 * session start is never held hostage. */
export const READ_TIMEOUT_MS = 2_000;

/** The minimal readable-stream surface this extension reads stdin through. Kept
 * structural so tests drive a fake pipe without needing a real TTY. */
export interface StdinStream {
  /** True only for an interactive terminal; absent/false for a pipe. */
  readonly isTTY?: boolean;
  /** True once the stream has already been consumed to EOF by someone else. */
  readonly readableEnded?: boolean;
  on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
  off(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  off(event: "end", listener: () => void): unknown;
  off(event: "error", listener: (err: Error) => void): unknown;
  pause(): unknown;
}

/** Content read from a pipe. `truncated` marks a byte-cap or timeout cutoff. */
export interface PipedStdin {
  text: string;
  truncated: boolean;
}

/** Tunables for a single read; both default to the module constants. */
export interface ReadOptions {
  maxBytes?: number;
  timeoutMs?: number;
}

/**
 * Read piped stdin once, bounded by size and time. Resolves `undefined` (never
 * rejects) when there is nothing to ingest: an interactive terminal (`isTTY`), an
 * already-drained stream, a read error, or an empty / whitespace-only pipe.
 * Otherwise resolves the decoded content and whether it was cut short.
 */
export function readPipedStdin(
  stream: StdinStream,
  options: ReadOptions = {},
): Promise<PipedStdin | undefined> {
  // An interactive terminal owns the keyboard; never touch it. An already-drained
  // stream (e.g. a host that read stdin first) leaves nothing for us to take.
  if (stream.isTTY === true) return Promise.resolve(undefined);
  if (stream.readableEnded === true) return Promise.resolve(undefined);

  const maxBytes = options.maxBytes ?? MAX_STDIN_BYTES;
  const timeoutMs = options.timeoutMs ?? READ_TIMEOUT_MS;

  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let truncated = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      const remaining = maxBytes - total;
      if (buf.length >= remaining) {
        chunks.push(buf.subarray(0, remaining));
        total = maxBytes;
        truncated = true;
        finish();
        return;
      }
      chunks.push(buf);
      total += buf.length;
    };
    const onEnd = (): void => finish();
    const onError = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(undefined); // degrade quiet — a broken pipe is simply "no stdin"
    };

    function cleanup(): void {
      if (timer !== undefined) clearTimeout(timer);
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", onError);
      stream.pause(); // stop consuming any input we won't use
    }

    function finish(): void {
      if (settled) return;
      settled = true;
      cleanup();
      const text = Buffer.concat(chunks).toString("utf8");
      if (text.trim() === "") {
        resolve(undefined); // empty or whitespace-only pipe — nothing to ingest
        return;
      }
      resolve({ text, truncated });
    }

    timer = setTimeout(() => {
      if (total > 0) truncated = true; // stopped a still-open stream mid-flow
      finish();
    }, timeoutMs);

    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("error", onError);
  });
}

/** Human-readable cap size for the truncation note (e.g. `128 KB`). */
function formatCap(bytes: number): string {
  return bytes % 1024 === 0 ? `${bytes / 1024} KB` : `${bytes} bytes`;
}

/** Frame the piped content as the first user message, noting any truncation. */
export function formatStdinMessage(piped: PipedStdin, maxBytes: number = MAX_STDIN_BYTES): string {
  const header = piped.truncated
    ? `Piped stdin (truncated to the first ${formatCap(maxBytes)}):`
    : "Piped stdin:";
  return `${header}\n\n${piped.text}`;
}

/** Whether Pi leaves piped stdin free for us. Only the interactive TUI does; in
 * `rpc`/`json`/`print` the host consumes stdin as its own protocol channel. */
export function pipedStdinAllowed(mode: string): boolean {
  return mode === "tui";
}

/**
 * Ingest piped stdin as the first user turn, if any. Returns whether a message
 * was delivered. No-ops (returns false) when the run mode owns stdin, when stdin
 * is a TTY / empty, or when there is otherwise nothing to ingest.
 */
export async function ingestStdin(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  stream: StdinStream,
  options: ReadOptions = {},
): Promise<boolean> {
  if (!pipedStdinAllowed(ctx.mode)) return false;
  const piped = await readPipedStdin(stream, options);
  if (piped === undefined) return false;
  const message = formatStdinMessage(piped, options.maxBytes ?? MAX_STDIN_BYTES);
  await deliverUserMessage(pi, ctx, message);
  return true;
}

/** Wire the one-shot stdin ingest to `session_start` (fires once per session). */
export function registerStdin(pi: ExtensionAPI, stream?: StdinStream): void {
  // Single seam between Node's stdin and the typed reader. `process.stdin` is a
  // TTY ReadStream at runtime; the cast narrows it to the surface we consume.
  const source = stream ?? (process.stdin as unknown as StdinStream);
  let ran = false;
  pi.on("session_start", async (_event, ctx): Promise<void> => {
    if (ran) return; // one Pi session fires session_start once; guard re-entry anyway
    ran = true;
    try {
      await ingestStdin(pi, ctx, source);
    } catch {
      // Best-effort: piped stdin never interrupts session start.
    }
  });
}

export default function (pi: ExtensionAPI): void {
  registerStdin(pi);
}
