/** Default upper bound for one text clipboard operation. */
export const DEFAULT_CLIPBOARD_MAX_BYTES = 1_048_576;

/** Hard upper bound for one text clipboard operation. */
export const MAX_CLIPBOARD_BYTES = 4_194_304;

export type ClipboardErrorCode =
  | "clipboard-unavailable"
  | "clipboard-invalid-input"
  | "clipboard-limit-exceeded"
  | "clipboard-adapter-failed"
  | "clipboard-rejected";

export interface ClipboardError {
  readonly code: ClipboardErrorCode;
  readonly operation: "clipboard.read-text" | "clipboard.write-text";
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted: true;
}

export type ClipboardResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: ClipboardError }>;

export type ClipboardTextReader = () => string | PromiseLike<string>;

export type ClipboardTextWriter = (text: string) => boolean | void | PromiseLike<boolean | void>;

export interface ClipboardTextAdapter {
  /** Read text from the host-owned clipboard. */
  readonly readText?: ClipboardTextReader;
  /** Write text to the host-owned clipboard. `false` rejects the write. */
  readonly writeText?: ClipboardTextWriter;
  /** Short aliases for adapters that already expose read/write names. */
  readonly read?: ClipboardTextReader;
  readonly write?: ClipboardTextWriter;
}

export interface ClipboardCapabilityOptions extends ClipboardTextAdapter {
  /** Maximum sanitized UTF-8 bytes accepted by either operation. */
  readonly maxBytes?: number;
}

export interface ClipboardTextSanitization {
  readonly text: string;
  readonly bytes: number;
  readonly removedControls: number;
}

export interface ClipboardReadReceipt extends ClipboardTextSanitization {
  readonly operation: "read-text";
  readonly status: "accepted";
}

export interface ClipboardWriteReceipt {
  readonly operation: "write-text";
  readonly status: "accepted";
  readonly bytes: number;
  readonly removedControls: number;
}

/**
 * Framework-neutral text clipboard boundary.
 *
 * The host owns the actual clipboard implementation. This boundary keeps
 * terminal control bytes, malformed UTF-16, and unbounded payloads out of
 * editor state while returning deterministic, redacted operation receipts.
 */
export class ClipboardCapability {
  readonly #reader: ClipboardTextReader | undefined;
  readonly #writer: ClipboardTextWriter | undefined;
  readonly #maxBytes: number;

  constructor(options: ClipboardCapabilityOptions = {}) {
    const maxBytes = options.maxBytes ?? DEFAULT_CLIPBOARD_MAX_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_CLIPBOARD_BYTES) {
      throw new TypeError(`maxBytes must be between 1 and ${MAX_CLIPBOARD_BYTES}`);
    }
    this.#reader = options.readText ?? options.read;
    this.#writer = options.writeText ?? options.write;
    this.#maxBytes = maxBytes;
  }

  get maxBytes(): number {
    return this.#maxBytes;
  }

  readText(): Promise<ClipboardResult<ClipboardReadReceipt>> {
    return this.#readText();
  }

  read(): Promise<ClipboardResult<ClipboardReadReceipt>> {
    return this.#readText();
  }

  writeText(text: string): Promise<ClipboardResult<ClipboardWriteReceipt>> {
    return this.#writeText(text);
  }

  write(text: string): Promise<ClipboardResult<ClipboardWriteReceipt>> {
    return this.#writeText(text);
  }

  async #readText(): Promise<ClipboardResult<ClipboardReadReceipt>> {
    const operation = "clipboard.read-text" as const;
    if (this.#reader === undefined) {
      return clipboardFailure(
        "clipboard-unavailable",
        operation,
        ["a configured clipboard reader"],
        ["unconfigured"],
        "provide a host clipboard reader before requesting paste",
      );
    }
    let value: unknown;
    try {
      value = await this.#reader();
    } catch (cause: unknown) {
      return adapterFailure(operation, cause, "read clipboard text");
    }
    if (typeof value !== "string") {
      return clipboardFailure(
        "clipboard-adapter-failed",
        operation,
        ["a string clipboard value"],
        [typeof value],
        "return text from the injected clipboard reader",
      );
    }
    const sanitized = sanitize(value, this.#maxBytes, operation);
    if (!sanitized.ok) return sanitized;
    return success(
      Object.freeze({
        operation: "read-text" as const,
        status: "accepted" as const,
        ...sanitized.value,
      }),
    );
  }

  async #writeText(text: string): Promise<ClipboardResult<ClipboardWriteReceipt>> {
    const operation = "clipboard.write-text" as const;
    if (this.#writer === undefined) {
      return clipboardFailure(
        "clipboard-unavailable",
        operation,
        ["a configured clipboard writer"],
        ["unconfigured"],
        "provide a host clipboard writer before requesting copy",
      );
    }
    if (typeof text !== "string") {
      return clipboardFailure(
        "clipboard-invalid-input",
        operation,
        ["a string clipboard value"],
        [typeof text],
        "send a string to the clipboard writer",
      );
    }
    const sanitized = sanitize(text, this.#maxBytes, operation);
    if (!sanitized.ok) return sanitized;
    let accepted: unknown;
    try {
      accepted = await this.#writer(sanitized.value.text);
    } catch (cause: unknown) {
      return adapterFailure(operation, cause, "write clipboard text");
    }
    if (accepted !== undefined && typeof accepted !== "boolean") {
      return clipboardFailure(
        "clipboard-adapter-failed",
        operation,
        ["a boolean or undefined writer result"],
        [typeof accepted],
        "return true or undefined after accepting clipboard text",
      );
    }
    if (accepted === false) {
      return clipboardFailure(
        "clipboard-rejected",
        operation,
        ["a host writer that accepts the text"],
        ["rejected"],
        "retry after making the host clipboard available",
      );
    }
    return success(
      Object.freeze({
        operation: "write-text" as const,
        status: "accepted" as const,
        bytes: sanitized.value.bytes,
        removedControls: sanitized.value.removedControls,
      }),
    );
  }
}

export function createClipboardCapability(
  options: ClipboardCapabilityOptions = {},
): ClipboardCapability {
  return new ClipboardCapability(options);
}

function sanitize(
  text: string,
  maxBytes: number,
  operation: ClipboardError["operation"],
): ClipboardResult<ClipboardTextSanitization> {
  if (!isWellFormedUtf16(text)) {
    return clipboardFailure(
      "clipboard-invalid-input",
      operation,
      ["well-formed UTF-16 text"],
      ["malformed UTF-16 text"],
      "retry with well-formed Unicode clipboard text",
    );
  }
  const inputBytes = boundedUtf8Bytes(text, maxBytes);
  if (inputBytes === undefined) {
    return clipboardFailure(
      "clipboard-limit-exceeded",
      operation,
      [`at most ${maxBytes} UTF-8 bytes`],
      [`more than ${maxBytes} UTF-8 bytes`],
      "retry with a smaller clipboard payload",
    );
  }
  const output: string[] = [];
  let removedControls = 0;
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) break;
    const width = codePoint > 0xffff ? 2 : 1;
    if (isUnsafeControl(codePoint)) removedControls += 1;
    else output.push(text.slice(index, index + width));
    index += width;
  }
  const sanitized = output.join("");
  const bytes = boundedUtf8Bytes(sanitized, maxBytes);
  if (bytes === undefined) {
    return clipboardFailure(
      "clipboard-limit-exceeded",
      operation,
      [`at most ${maxBytes} UTF-8 bytes after sanitization`],
      [`more than ${maxBytes} UTF-8 bytes`],
      "retry with a smaller clipboard payload",
    );
  }
  return success(
    Object.freeze({
      text: sanitized,
      bytes,
      removedControls,
    }),
  );
}

function boundedUtf8Bytes(text: string, limit: number): number | undefined {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const first = text.charCodeAt(index);
    let codePoint = first;
    if (first >= 0xd800 && first <= 0xdbff) {
      const second = text.charCodeAt(index + 1);
      if (!Number.isFinite(second) || second < 0xdc00 || second > 0xdfff) return undefined;
      codePoint = 0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00);
      index += 1;
    } else if (first >= 0xdc00 && first <= 0xdfff) {
      return undefined;
    }
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes > limit) return undefined;
  }
  return bytes;
}

function isWellFormedUtf16(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const codeUnit = text.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!Number.isFinite(next) || next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function isUnsafeControl(codePoint: number): boolean {
  if (codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d) return false;
  return codePoint <= 0x1f || codePoint === 0x7f || (codePoint >= 0x80 && codePoint <= 0x9f);
}

function success<Value>(value: Value): ClipboardResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function clipboardFailure<Value>(
  code: ClipboardErrorCode,
  operation: ClipboardError["operation"],
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): ClipboardResult<Value> {
  return Object.freeze({
    ok: false as const,
    error: Object.freeze({
      code,
      operation,
      expected: Object.freeze([...expected]),
      received: Object.freeze([...received]),
      remedy,
      redacted: true as const,
    }),
  });
}

function adapterFailure<Value>(
  operation: ClipboardError["operation"],
  cause: unknown,
  action: string,
): ClipboardResult<Value> {
  const description =
    cause instanceof Error ? `${cause.name}:${cause.message.length}` : typeof cause;
  return clipboardFailure(
    "clipboard-adapter-failed",
    operation,
    ["a non-throwing clipboard adapter"],
    [description],
    `repair the injected adapter before retrying ${action}`,
  );
}
