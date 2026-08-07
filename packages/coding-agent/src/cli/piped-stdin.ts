/** A bounded read of stdin used before an interactive session starts. */
export const MAX_PIPED_STDIN_BYTES = 128 * 1024;
export const PIPED_STDIN_TIMEOUT_MS = 2_000;

export interface PipedStdinStream {
  readonly isTTY?: boolean;
  readonly readableEnded?: boolean;
  on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  off(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  off(event: "end", listener: () => void): unknown;
  off(event: "error", listener: (error: Error) => void): unknown;
  pause(): unknown;
}

export interface PipedStdin {
  text: string;
  truncated: boolean;
  /**
   * Why the read stopped short of the stream's natural end. Only set when
   * `truncated` is true: "cap" means the byte cap was actually reached,
   * "timeout" means the read window elapsed first — the cap was never hit,
   * so a message naming the cap would be wrong.
   */
  truncatedReason?: "cap" | "timeout";
}

export interface ReadPipedStdinOptions {
  maxBytes?: number;
  timeoutMs?: number;
}

/** Read a non-terminal stdin stream without allowing it to hold startup open. */
export function readInteractivePipedStdin(
  stream: PipedStdinStream,
  options: ReadPipedStdinOptions = {},
): Promise<PipedStdin | undefined> {
  if (stream.isTTY === true || stream.readableEnded === true) return Promise.resolve(undefined);

  const maxBytes = options.maxBytes ?? MAX_PIPED_STDIN_BYTES;
  const timeoutMs = options.timeoutMs ?? PIPED_STDIN_TIMEOUT_MS;
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let truncated = false;
    let truncatedReason: "cap" | "timeout" | undefined;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", onError);
      stream.pause();
    };
    const finish = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      const text = Buffer.concat(chunks).toString("utf8");
      if (text.trim() === "") {
        resolve(undefined);
        return;
      }
      resolve(truncated ? { text, truncated, truncatedReason } : { text, truncated });
    };
    const onData = (chunk: Buffer | string): void => {
      const value = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      const remaining = maxBytes - total;
      // Strictly greater: a chunk that exactly fills the remaining budget
      // leaves nothing dropped, so it is not truncation by itself — a later
      // chunk (remaining then at 0) or the timeout settles which it was.
      if (value.length > remaining) {
        chunks.push(value.subarray(0, remaining));
        total = maxBytes;
        truncated = true;
        truncatedReason = "cap";
        finish();
        return;
      }
      chunks.push(value);
      total += value.length;
    };
    const onEnd = (): void => finish();
    const onError = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(undefined);
    };

    timer = setTimeout(() => {
      if (total > 0) {
        truncated = true;
        // total can only reach maxBytes without having hit the `>` branch
        // above when a chunk landed exactly on the cap; that is still a
        // real cap-hit, just discovered here instead of in onData.
        truncatedReason = total >= maxBytes ? "cap" : "timeout";
      }
      finish();
    }, timeoutMs);
    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("error", onError);
  });
}

function formatByteCap(bytes: number): string {
  return bytes % 1024 === 0 ? `${bytes / 1024} KB` : `${bytes} bytes`;
}

/** Preserve the interactive pipe turn users receive from the default extension. */
export function formatInteractivePipedStdin(
  piped: PipedStdin,
  maxBytes = MAX_PIPED_STDIN_BYTES,
  timeoutMs = PIPED_STDIN_TIMEOUT_MS,
): string {
  const header =
    piped.truncatedReason === "cap"
      ? `Piped stdin (truncated to the first ${formatByteCap(maxBytes)}):`
      : piped.truncatedReason === "timeout"
        ? `Piped stdin (cut off after a ${timeoutMs / 1000}s read timeout):`
        : "Piped stdin:";
  return `${header}\n\n${piped.text}`;
}
