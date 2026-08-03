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
      resolve(text.trim() === "" ? undefined : { text, truncated });
    };
    const onData = (chunk: Buffer | string): void => {
      const value = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      const remaining = maxBytes - total;
      if (value.length >= remaining) {
        chunks.push(value.subarray(0, remaining));
        total = maxBytes;
        truncated = true;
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
      if (total > 0) truncated = true;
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
): string {
  const header = piped.truncated
    ? `Piped stdin (truncated to the first ${formatByteCap(maxBytes)}):`
    : "Piped stdin:";
  return `${header}\n\n${piped.text}`;
}
