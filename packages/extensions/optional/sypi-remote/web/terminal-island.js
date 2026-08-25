const textEncoder = new TextEncoder();

export const MAX_TERMINAL_OUTPUT_BYTES = 200_000;

const OUTPUT_TRUNCATION_NOTICE = "[earlier terminal output discarded]\n";

function byteLength(value) {
  return textEncoder.encode(value).byteLength;
}

function suffixWithinBytes(value, limit) {
  if (limit <= 0 || value === "") return "";
  const characters = [...value];
  let bytes = 0;
  let start = characters.length;
  while (start > 0) {
    const characterBytes = byteLength(characters[start - 1]);
    if (bytes + characterBytes > limit) break;
    bytes += characterBytes;
    start -= 1;
  }
  return characters.slice(start).join("");
}

/** A FIFO terminal-output buffer that never retains more than its UTF-8 budget. */
export class TerminalOutputRing {
  #chunks = [];
  #bytes = 0;
  #discarded = false;
  #maxBytes;

  constructor(maxBytes = MAX_TERMINAL_OUTPUT_BYTES) {
    if (!Number.isInteger(maxBytes) || maxBytes < 1)
      throw new Error("terminal output byte limit must be a positive integer");
    this.#maxBytes = maxBytes;
  }

  append(value) {
    if (typeof value !== "string" || value === "") return;
    const incomingBytes = byteLength(value);
    if (incomingBytes > this.#maxBytes) {
      const suffix = suffixWithinBytes(value, this.#maxBytes);
      this.#chunks = [suffix];
      this.#bytes = byteLength(suffix);
      this.#discarded = true;
      return;
    }
    this.#chunks.push(value);
    this.#bytes += incomingBytes;
    while (this.#bytes > this.#maxBytes) {
      const first = this.#chunks.shift();
      if (first === undefined) break;
      this.#bytes -= byteLength(first);
      this.#discarded = true;
    }
  }

  clear() {
    this.#chunks = [];
    this.#bytes = 0;
    this.#discarded = false;
  }

  text() {
    return `${this.#discarded ? OUTPUT_TRUNCATION_NOTICE : ""}${this.#chunks.join("")}`;
  }

  copyText(limit = 20_000) {
    if (!Number.isInteger(limit) || limit < 1) return "";
    return suffixWithinBytes(this.text(), limit);
  }

  get byteLength() {
    return this.#bytes;
  }
}

function terminalCapabilityModule(snapshot) {
  const manifest = snapshot?.capabilities?.manifest;
  const modules = Array.isArray(manifest?.modules) ? manifest.modules : [];
  return modules.find((module) => module && module.id === "terminal");
}

export function terminalCapability(snapshot) {
  if (snapshot?.session?.trusted !== true)
    return { available: false, reason: "terminal access requires a trusted project" };
  const capabilities = snapshot?.capabilities;
  const descriptor = terminalCapabilityModule(snapshot);
  if (descriptor) {
    if (descriptor.status !== "available" || descriptor.available === false)
      return {
        available: false,
        reason:
          typeof descriptor.reason === "string"
            ? descriptor.reason
            : "terminal adapter is unavailable",
      };
    return { available: true };
  }
  if (capabilities?.terminal === true) return { available: true };
  return { available: false, reason: "terminal adapter is unavailable" };
}

export function terminalCanAcceptInput(status, connected, available) {
  return connected && available && (status === "running" || status === "paused");
}

export function terminalIsActive(status) {
  return ["starting", "running", "paused", "stopping", "disconnected"].includes(status);
}

export function terminalStatusLabel(status, pty) {
  const labels = {
    stopped: "Stopped",
    starting: "Starting shell",
    running: pty ? "PTY connected" : "Basic shell connected",
    paused: "Output paused",
    stopping: "Stopping shell",
    disconnected: "Connection lost",
    exited: "Process exited",
  };
  return labels[status] ?? "Stopped";
}
