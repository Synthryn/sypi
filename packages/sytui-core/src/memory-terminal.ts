import {
  type MemoryHostResult,
  type MemoryTerminalOptions,
  type MemoryTerminalSnapshot,
  type MemoryViewport,
} from "./memory-host-types.ts";
import {
  memoryFailure,
  memorySuccess,
  validateViewport,
  validateViewportOrThrow,
} from "./memory-host-support.ts";

export class MemoryTerminal {
  #viewport: MemoryViewport;
  readonly #maxBytes: number;
  readonly #bytes: number[] = [];

  constructor(options: MemoryTerminalOptions = {}) {
    const viewport = validateViewportOrThrow(options.viewport ?? { columns: 80, rows: 24 });
    const maxBytes = options.maxBytes ?? 16 * 1024 * 1024;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
      throw new RangeError("memory terminal maxBytes must be a positive safe integer");
    }
    this.#viewport = viewport;
    this.#maxBytes = maxBytes;
  }

  get viewport(): MemoryViewport {
    return this.#viewport;
  }

  append(bytes: Uint8Array): MemoryHostResult<null> {
    if (this.#bytes.length + bytes.byteLength > this.#maxBytes) {
      return memoryFailure(
        "SYTUI_MEMORY_LIMIT_EXCEEDED",
        "host-failure",
        "writer.write",
        "a memory terminal buffer within maxBytes",
        `buffer length ${this.#bytes.length + bytes.byteLength}`,
        "reduce the transaction or increase the explicit memory terminal limit",
        "failed",
      );
    }
    for (const byte of bytes) this.#bytes.push(byte);
    return memorySuccess(null);
  }

  replace(bytes: Uint8Array): MemoryHostResult<null> {
    if (bytes.byteLength > this.#maxBytes) {
      return memoryFailure(
        "SYTUI_MEMORY_LIMIT_EXCEEDED",
        "host-failure",
        "writer.write",
        "a replacement frame within maxBytes",
        `frame length ${bytes.byteLength}`,
        "reduce the transaction or increase the explicit memory terminal limit",
        "failed",
      );
    }
    this.clear();
    return this.append(bytes);
  }

  clear(): void {
    this.#bytes.length = 0;
  }

  resize(viewport: MemoryViewport): MemoryHostResult<MemoryTerminalSnapshot> {
    const checked = validateViewport(viewport);
    if (!checked.ok) return checked;
    this.#viewport = checked.value;
    this.clear();
    return memorySuccess(this.snapshot());
  }

  snapshot(): MemoryTerminalSnapshot {
    const bytes = Object.freeze([...this.#bytes]);
    return Object.freeze({
      viewport: this.#viewport,
      maxBytes: this.#maxBytes,
      bytes,
      text: new TextDecoder().decode(Uint8Array.from(bytes)),
    });
  }
}
