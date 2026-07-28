/**
 * jardopi-stdin — pipe a command's output straight into the first turn.
 *
 * `cat error.log | agent`: Pi's interactive TUI reads keystrokes from the
 * terminal, so piped stdin (not a TTY) is otherwise orphaned. On
 * `session_start`, if stdin is piped and non-empty, this reads it once
 * (bounded by size and time) and delivers it as the session's first user
 * message. Only active in `tui` mode — in `rpc`/`json`/`print` Pi itself
 * owns stdin as its protocol channel.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { deliverUserMessage } from "../../core/index.ts";

/** Hard ceiling on ingested stdin — generous for a log tail, bounded enough
 *  that a stray multi-MB pipe never floods the context. */
export const MAX_STDIN_BYTES = 128 * 1024;

/** How long to wait for a pipe to reach EOF before ingesting what we have,
 *  so a streaming source never holds session start hostage. */
export const READ_TIMEOUT_MS = 2_000;

/** The minimal readable-stream surface this extension reads stdin through.
 *  Structural so tests drive a fake pipe without a real TTY. */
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

/** Read piped stdin once, bounded by size and time. Resolves `undefined`
 *  (never rejects) for a TTY, an already-drained stream, a read error, or an
 *  empty/whitespace-only pipe; otherwise the decoded content. */
export function readPipedStdin(
  stream: StdinStream,
  options: ReadOptions = {},
): Promise<PipedStdin | undefined> {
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
      stream.pause();
    }

    function finish(): void {
      if (settled) return;
      settled = true;
      cleanup();
      const text = Buffer.concat(chunks).toString("utf8");
      if (text.trim() === "") {
        resolve(undefined);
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

/** Whether Pi leaves piped stdin free for us. Only the interactive TUI does;
 *  in `rpc`/`json`/`print` the host consumes stdin as its own protocol channel. */
export function pipedStdinAllowed(mode: string): boolean {
  return mode === "tui";
}

/** Ingest piped stdin as the first user turn, if any. Returns whether a
 *  message was delivered. */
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

/** Wire the one-shot stdin ingest to `session_start`. */
export function registerStdin(pi: ExtensionAPI, stream?: StdinStream): void {
  const source = stream ?? (process.stdin as unknown as StdinStream);
  let ran = false;
  pi.on("session_start", async (_event, ctx): Promise<void> => {
    if (ran) return;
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
