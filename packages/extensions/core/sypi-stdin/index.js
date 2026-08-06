export const MAX_STDIN_BYTES = 128 * 1024;
export const READ_TIMEOUT_MS = 2_000;

export function readPipedStdin(stream, options = {}) {
  if (stream.isTTY === true || stream.readableEnded === true) return Promise.resolve(undefined);
  const maxBytes = options.maxBytes ?? MAX_STDIN_BYTES;
  const timeoutMs = options.timeoutMs ?? READ_TIMEOUT_MS;

  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let truncated = false;
    let truncatedReason;
    let settled = false;
    let timer;

    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", onError);
      stream.pause();
    };
    const finish = () => {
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
    const onData = (chunk) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      const remaining = maxBytes - total;
      // Strictly greater: a chunk that exactly fills the remaining budget
      // leaves nothing dropped, so it is not truncation by itself — a later
      // chunk (remaining then at 0) or the timeout settles which it was.
      if (buffer.length > remaining) {
        chunks.push(buffer.subarray(0, remaining));
        total = maxBytes;
        truncated = true;
        truncatedReason = "cap";
        finish();
        return;
      }
      chunks.push(buffer);
      total += buffer.length;
    };
    const onEnd = () => finish();
    const onError = () => {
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

function formatCap(bytes) {
  return bytes % 1024 === 0 ? `${bytes / 1024} KB` : `${bytes} bytes`;
}

export function formatStdinMessage(piped, maxBytes = MAX_STDIN_BYTES, timeoutMs = READ_TIMEOUT_MS) {
  const header =
    piped.truncatedReason === "cap"
      ? `Piped stdin (truncated to the first ${formatCap(maxBytes)}):`
      : piped.truncatedReason === "timeout"
        ? `Piped stdin (cut off after a ${timeoutMs / 1000}s read timeout):`
        : "Piped stdin:";
  return `${header}\n\n${piped.text}`;
}

export function pipedStdinAllowed(mode) {
  return mode === "tui";
}

export async function ingestStdin(api, ctx, stream, options = {}) {
  if (!pipedStdinAllowed(ctx.mode)) return false;
  const piped = await readPipedStdin(stream, options);
  if (piped === undefined) return false;
  await api.sendUserMessage(
    formatStdinMessage(
      piped,
      options.maxBytes ?? MAX_STDIN_BYTES,
      options.timeoutMs ?? READ_TIMEOUT_MS,
    ),
  );
  return true;
}

export function registerStdin(api, stream = process.stdin) {
  let ran = false;
  api.on("session_start", async (_event, ctx) => {
    if (ran) return;
    ran = true;
    try {
      await ingestStdin(api, ctx, stream);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(`stdin: ${message}`, "warning");
    }
  });
}

export default function stdinExtension(api) {
  registerStdin(api);
}
