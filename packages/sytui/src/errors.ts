const MAX_ERROR_TEXT_LENGTH = 256;
const MAX_ERROR_CODE_LENGTH = 80;
const DEFAULT_ERROR_REMEDY = "review the application error and try again";
const UNKNOWN_ERROR_CODE = "SYTUI_UNKNOWN_ERROR";
const REDACTED_TEXT = "<redacted>";
const OWNED_PUBLIC_ERRORS = new WeakSet<object>();

/** The serializable error shape exposed by the SyTUI facade. */
export interface SytuiError {
  readonly code: string;
  readonly message: string;
  readonly remedy: string;
  /** A bounded, redacted description of the originating failure when known. */
  readonly cause?: string;
  readonly redacted: true;
}

/** Options for constructing a public application error. */
export interface SytuiAppErrorOptions {
  readonly code: string;
  readonly message: string;
  readonly remedy?: string;
  /** A failure description that is sanitized before it crosses the facade. */
  readonly cause?: unknown;
}

/**
 * A bounded, credential-redacted error owned by the public facade.
 *
 * Host-specific errors and their diagnostic context are implementation
 * details. When a cause is supplied, only a bounded diagnostic string crosses
 * the facade; the original object is never retained.
 */
export class SytuiAppError extends Error implements SytuiError {
  readonly code: string;
  readonly remedy: string;
  readonly cause?: string;
  readonly redacted = true as const;

  constructor(options: SytuiAppErrorOptions);
  constructor(code: string, message: string, remedy?: string, cause?: unknown);
  constructor(
    optionsOrCode: SytuiAppErrorOptions | string,
    message?: string,
    remedy?: string,
    _cause?: unknown,
  ) {
    let code: unknown;
    let rawMessage: unknown;
    let rawRemedy: unknown;
    let rawCause: unknown;
    if (typeof optionsOrCode === "string") {
      code = optionsOrCode;
      rawMessage = message ?? "";
      rawRemedy = remedy;
      rawCause = _cause;
    } else {
      try {
        code = optionsOrCode.code;
        rawMessage = optionsOrCode.message;
        rawRemedy = optionsOrCode.remedy;
        rawCause = optionsOrCode.cause;
      } catch {
        code = undefined;
        rawMessage = undefined;
        rawRemedy = undefined;
        rawCause = undefined;
      }
    }
    const safeCode = sanitizeCode(code);
    const safeMessage = sanitizeDiagnostic(rawMessage, "unexpected application failure");
    const safeRemedy = sanitizeDiagnostic(rawRemedy ?? DEFAULT_ERROR_REMEDY, DEFAULT_ERROR_REMEDY);
    const safeCause =
      rawCause === undefined ? undefined : sanitizeCause(rawCause, "unknown failure cause");
    super(safeMessage);
    this.name = "SytuiAppError";
    this.code = safeCode;
    this.remedy = safeRemedy;
    OWNED_PUBLIC_ERRORS.add(this);
    if (safeCause !== undefined) {
      Object.defineProperty(this, "cause", {
        configurable: false,
        enumerable: true,
        value: safeCause,
        writable: false,
      });
    }
    Object.freeze(this);
  }

  /** Return the stable public shape instead of Error's empty JSON object. */
  toJSON(): SytuiError {
    return Object.freeze({
      code: this.code,
      message: this.message,
      remedy: this.remedy,
      ...(this.cause === undefined ? {} : { cause: this.cause }),
      redacted: true as const,
    });
  }
}

/** Identify an error constructed by this package rather than a forged shape. */
export function isOwnedSytuiAppError(value: unknown): value is SytuiAppError {
  return isRecord(value) && OWNED_PUBLIC_ERRORS.has(value);
}

/** Identify a public SyTUI error, including its serialized form. */
export function isSytuiError(value: unknown): value is SytuiError {
  return readSytuiError(value) !== null;
}

/** Format a public or unknown failure without leaking raw diagnostics. */
export function formatSytuiError(value: unknown): string {
  if (isOwnedSytuiAppError(value)) {
    return formatParts(value.code, value.message, value.remedy);
  }
  return formatParts(UNKNOWN_ERROR_CODE, "unexpected application failure", DEFAULT_ERROR_REMEDY);
}

/** Read and validate the complete public shape as one snapshot. */
function readSytuiError(value: unknown): SytuiError | null {
  if (!isRecord(value)) return null;
  try {
    // A serialized error owns every required field. Accepting inherited marker
    // fields lets an unrelated prototype masquerade as a public error.
    if (
      !Object.hasOwn(value, "redacted") ||
      !Object.hasOwn(value, "code") ||
      !Object.hasOwn(value, "message") ||
      !Object.hasOwn(value, "remedy")
    ) {
      return null;
    }
    const code = value.code;
    const message = value.message;
    const remedy = value.remedy;
    const cause = Object.hasOwn(value, "cause") ? value.cause : undefined;
    if (
      value.redacted !== true ||
      !isSafeCode(code) ||
      !isSafeDiagnostic(message) ||
      !isSafeDiagnostic(remedy) ||
      (cause !== undefined && !isSafeDiagnostic(cause))
    ) {
      return null;
    }
    return Object.freeze({
      code,
      message,
      remedy,
      ...(cause === undefined ? {} : { cause }),
      redacted: true as const,
    });
  } catch {
    // Host objects can expose throwing getters. Treat an unreadable shape as
    // unknown rather than allowing a raw diagnostic through a formatter.
    return null;
  }
}

function formatParts(code: string, message: string, remedy: string): string {
  return `${code}: ${message} — ${remedy}`;
}

function sanitizeCode(value: unknown): string {
  return isSafeCode(value) ? value : "SYTUI_APP_FAILURE";
}

function isSafeCode(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ERROR_CODE_LENGTH &&
    /^[A-Za-z][A-Za-z0-9_.-]*$/u.test(value) &&
    !SECRET_PATTERNS.some((pattern) => pattern.test(value))
  );
}

function isBoundedText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ERROR_TEXT_LENGTH;
}

function isSafeDiagnostic(value: unknown): value is string {
  return isBoundedText(value) && sanitizeDiagnostic(value, "") === value;
}

function sanitizeDiagnostic(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  if (value.length > MAX_ERROR_TEXT_LENGTH) return `<text:length=${value.length}>`;
  const sanitized = replaceTerminalControls(value).replace(/\s+/gu, " ").trim();
  if (sanitized.length === 0) return fallback;
  if (containsSecret(sanitized, value)) return REDACTED_TEXT;
  return sanitized;
}

/**
 * Sanitize opaque strings nested in a public receipt. Ordinary whitespace is
 * preserved, but terminal controls, bidi state, and credential-shaped values
 * must not cross the public boundary.
 */
export function sanitizeSytuiReceiptText(value: string, maximumLength: number): string {
  if (value.length > maximumLength) return `<text:length=${value.length}>`;
  const sanitized = replaceTerminalControls(value);
  return containsSecret(sanitized, value) ? REDACTED_TEXT : sanitized;
}

function sanitizeCause(value: unknown, fallback: string): string {
  if (typeof value === "string") return sanitizeDiagnostic(value, fallback);
  try {
    if (value instanceof Error) return sanitizeDiagnostic(value.message, fallback);
    // Only an own message is provenance we can safely attribute to a plain
    // diagnostic record. Inherited values can be supplied by an unrelated
    // prototype and may execute surprising accessors while crossing the
    // public boundary.
    if (isRecord(value) && Object.hasOwn(value, "message")) {
      return sanitizeDiagnostic(value.message, fallback);
    }
  } catch {
    return fallback;
  }
  return fallback;
}

function replaceTerminalControls(value: string): string {
  let output = "";
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x1b) {
      const end = terminalEscapeEnd(value, index);
      if (end !== null) {
        index = end;
        continue;
      }
      output += "�";
      continue;
    }
    output +=
      code <= 0x1f || (code >= 0x7f && code <= 0x9f) || isBidiControl(code)
        ? "�"
        : value.charAt(index);
  }
  return output;
}

function containsSecret(sanitized: string, original: string): boolean {
  if (SECRET_PATTERNS.some((pattern) => pattern.test(sanitized))) return true;
  const normalized = normalizeSecretCandidate(original);
  return normalized !== original && SECRET_PATTERNS.some((pattern) => pattern.test(normalized));
}

function normalizeSecretCandidate(value: string): string {
  return value.normalize("NFKC").replace(BIDI_CONTROLS, "");
}

const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

function isBidiControl(code: number): boolean {
  return (
    code === 0x061c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

function terminalEscapeEnd(value: string, start: number): number | null {
  const next = value.charCodeAt(start + 1);
  if (next === 0x5b) {
    for (let index = start + 2; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code >= 0x40 && code <= 0x7e) return index;
    }
    return null;
  }
  if (next === 0x5d || next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
    for (let index = start + 2; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code === 0x07) return index;
      if (code === 0x1b && value.charCodeAt(index + 1) === 0x5c) return index + 1;
    }
    return null;
  }
  return next >= 0x40 && next <= 0x5f ? start + 1 : null;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  // Provider prefixes are intentionally conservative: arbitrary high-entropy
  // text is not a reliable secret signal, but these prefixes are credential
  // identifiers in their respective protocols.
  /\b(?:gh[oprsu]|github_pat|glpat|npm|pk|rk|sk|xox[baprs])[-_][A-Za-z0-9_-]{4,}\b/iu,
  // AKIA is a long-lived AWS access key and ASIA is the temporary STS form.
  // SDK errors often print only the credential identifier, with no field
  // name, so this value provenance check stands on its own.
  /\b(?:AKIA|ASIA)[0-9A-Z]{16,}\b/u,
  /\bAIza[0-9A-Za-z_-]{20,}\b/u,
  /\b(?:Bearer|Basic|JWT)\s+[^\s,;}"]+/iu,
  // Human-oriented diagnostics sometimes print a password without a JSON or
  // shell separator. Keep this form limited to password labels so ordinary
  // prose mentioning tokens remains readable.
  /\b(?:password|passwd|passphrase)\s+[^\s,;}"]+/iu,
  /\b(?:token|secret|credential)\s+(?=[^\s,;}"]*[\d_=-])[^\s,;}"]+/iu,
  /\b(?:authorization|proxy-authorization)\b["']?\s*[:=]\s*[^\s,;}"]+/iu,
  // Presigned and OAuth callback URLs carry credentials in query or fragment
  // values even when their authority has no user-info component.
  /\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s]*[?#&](?:access[_-]?token|api[_-]?key|auth(?:orization)?|client[_-]?secret|credential|password|private[_-]?key|refresh[_-]?token|secret|session[_-]?token|(?:x[-_]?(?:amz|goog(?:le)?)[-_])?sig(?:nature)?|token)\s*=\s*[^\s&#]+/iu,
  /(?<![A-Za-z0-9])(?:access(?:[_-]?(?:key|token)(?:[_-]?(?:id|secret|value))?)?|account[_-]?key|api(?:[_-]|\s)?(?:key|secret|token)|auth(?:[_-]?(?:key|token|secret))?|client[_-]?secret|connection[_-]?string|credential(?:s)?|id[_-]?token|jwt|oauth[_-]?token|passwd|password|private[_-]?key|refresh[_-]?token|sas[_-]?token|secret(?:[_-]?(?:key|token))?|security[_-]?token|session[_-]?token|shared[_-]?access[_-]?signature|signing[_-]?key|storage[_-]?key|token)\b["']?\s*[:=]\s*["']?[^\s,;}"]+/iu,
  /\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/@:]*:[^\s/@]+@/u,
  // JWT compact serialization is three-to-five base64url segments. The
  // common `eyJ`/`eyI` prefix identifies a JSON header without trusting a
  // caller-provided field name.
  /\b(?:eyJ|eyI)[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+){2,4}(?=$|[^A-Za-z0-9_-])/u,
  /-----BEGIN\s+(?:EC\s+|OPENSSH\s+|RSA\s+)?PRIVATE\s+KEY-----/iu,
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
