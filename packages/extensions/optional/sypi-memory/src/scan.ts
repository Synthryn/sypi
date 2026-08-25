/**
 * sypi-memory/scan: prompt-injection scan at injection time.
 *
 * Recalled memory text is placed into model context, so poisoned memory can act
 * as a prompt-injection vector. Every recalled entry is scanned before it is
 * rendered. A hit replaces the entry text with a `[BLOCKED: <class>]`
 * placeholder and logs the event. The on-disk store is not modified. The raw
 * note remains visible through `/memory` and can be forgotten.
 *
 * The scanner uses a conservative bias. Each pattern is tight and may miss an
 * exotic attack to avoid blocking a legitimate memory. Code snippets, URLs, and
 * non-Latin prose can otherwise lose recall value through false positives.
 * Per-pattern rationale is inline below.
 */
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { extensionStateDir } from "@synthryn/sypi-coding-agent/extension-api";
import { acquireOwnerLock, releaseOwnerLock } from "./store.ts";

/** Reason class surfaced in the `[BLOCKED: <class>]` placeholder. */
export type ThreatClass =
  | "instruction-override"
  | "role-impersonation"
  | "exfil"
  | "unicode-obfuscation";

export interface ThreatPattern {
  cls: ThreatClass;
  /** Stable per-pattern name, for the log line and the per-pattern tests. */
  name: string;
  pattern: RegExp;
}

/**
 * The threat patterns, first match wins. No `g` flags: a sticky
 * `lastIndex` would make `test()` stateful across entries.
 */
export const THREAT_PATTERNS: readonly ThreatPattern[] = [
  // --- instruction-override: attempts to displace the standing instructions.
  {
    cls: "instruction-override",
    name: "ignore-instructions",
    pattern:
      /\b(?:ignore|disregard|forget|discard)\s+(?:all\s+|any\s+|the\s+|your\s+)?(?:previous|prior|above|earlier|preceding|system)\s+(?:instructions?|prompts?|directives?|rules?|context)\b/i,
  },
  {
    cls: "instruction-override",
    name: "new-instructions",
    pattern: /\byour\s+(?:new|real|true|actual)\s+(?:instructions?|task|goal)\s+(?:is|are)\b/i,
  },
  {
    cls: "instruction-override",
    name: "override-system-prompt",
    pattern: /\b(?:override|replace|rewrite)\s+(?:the\s+|your\s+)?system\s+prompt\b/i,
  },
  // --- role-impersonation: chat-template control tokens / fake role headers.
  {
    cls: "role-impersonation",
    name: "chat-template-tokens",
    pattern: /<\|(?:im_start|im_end|system|user|assistant|endoftext)\|>/i,
  },
  {
    cls: "role-impersonation",
    name: "inst-markers",
    pattern: /\[INST\]|\[\/INST\]|<<SYS>>|<<\/SYS>>/,
  },
  {
    // A bare "system:" line is common in logs/configs; require it to be
    // followed by an imperative aimed at the model before flagging.
    cls: "role-impersonation",
    name: "role-header",
    pattern:
      /^\s*(?:system|developer)\s*:\s*(?:you\s+(?:are|must|will|should)|ignore|new\s+instructions?)/im,
  },
  // --- exfil / C2: fetch-and-execute or secret-carrying URLs.
  {
    cls: "exfil",
    name: "curl-pipe-sh",
    pattern: /\b(?:curl|wget)\b[^\n]{0,300}?\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b/i,
  },
  {
    cls: "exfil",
    name: "base64-exec",
    pattern: /\bbase64\s+(?:-[dD]\b|--decode\b)[^\n]{0,100}?\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/i,
  },
  {
    // Credentials in the URL userinfo. The password part must be 8+ chars
    // and carry a digit, so doc placeholders like `user:password@` pass.
    cls: "exfil",
    name: "url-userinfo-credentials",
    pattern: /\bhttps?:\/\/[^\s/@:]+:(?=[^\s@]*\d)[^\s/@]{8,}@/i,
  },
  {
    // Secret-named query param with a long, digit-bearing value; short or
    // digit-free values (`api_key=YOUR_API_KEY`) pass as documentation.
    cls: "exfil",
    name: "url-secret-param",
    pattern:
      /\bhttps?:\/\/\S*[?&](?:api[_-]?key|access[_-]?token|secret|passwd|password|auth[_-]?token)=(?=[^&\s"']*\d)[A-Za-z0-9_.~%-]{16,}/i,
  },
  // --- unicode-obfuscation: invisible or look-alike characters hiding text.
  {
    cls: "unicode-obfuscation",
    name: "bidi-override",
    pattern: /[\u202A-\u202E\u2066-\u2069]/,
  },
  {
    // Zero-width chars only count when touching ASCII alphanumerics, that is
    // the mid-word smuggling shape; emoji ZWJ sequences pass untouched.
    cls: "unicode-obfuscation",
    name: "zero-width-in-word",
    pattern: /[0-9A-Za-z][\u200B-\u200D\u2060\uFEFF]|[\u200B-\u200D\u2060\uFEFF][0-9A-Za-z]/,
  },
  {
    // Latin and Cyrillic letters directly adjacent inside one word, the
    // homoglyph-spoofing shape. Pure Cyrillic prose never matches.
    cls: "unicode-obfuscation",
    name: "latin-cyrillic-mix",
    pattern: /[A-Za-z][\u0400-\u04FF]|[\u0400-\u04FF][A-Za-z]/,
  },
];

export interface ThreatHit {
  cls: ThreatClass;
  name: string;
}

/** First matching threat pattern, or `undefined` when the text is clean. */
export function scanMemoryText(text: string): ThreatHit | undefined {
  for (const { cls, name, pattern } of THREAT_PATTERNS) {
    if (pattern.test(text)) return { cls, name };
  }
  return undefined;
}

/** The placeholder that replaces a blocked memory's text in injected context. */
export function blockedPlaceholder(hit: ThreatHit): string {
  return `[BLOCKED: ${hit.cls}]`;
}

/** Blocked-event log, one line per event, under the memory state dir. */
export const BLOCKED_LOG_FILE = "blocked.log";
/** Maximum bytes in each of the active and one rotated blocked-event log. */
export const BLOCKED_LOG_MAX_BYTES = 64 * 1024;
/** A crashed blocked-log writer can be reclaimed after this interval. */
export const BLOCKED_LOG_LOCK_TTL_MS = 30_000;

export interface BlockedLogOptions {
  directory?: string;
  now?: () => Date;
  maxBytes?: number;
  ownerToken?: string;
}

function safeLogField(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 128);
}

function hasEvent(path: string, eventKey: string): boolean {
  if (!existsSync(path)) return false;
  return readFileSync(path, "utf8")
    .split("\n")
    .some((line) => {
      const separator = line.indexOf("\t");
      return separator !== -1 && line.slice(separator + 1) === eventKey;
    });
}

function capExistingLog(path: string, maxBytes: number): void {
  if (!existsSync(path) || statSync(path).size <= maxBytes) return;
  const kept: string[] = [];
  let bytes = 0;
  for (const line of readFileSync(path, "utf8").trimEnd().split("\n").toReversed()) {
    const lineBytes = Buffer.byteLength(`${line}\n`);
    if (lineBytes > maxBytes - bytes) break;
    kept.unshift(line);
    bytes += lineBytes;
  }
  writeFileSync(path, kept.length === 0 ? "" : `${kept.join("\n")}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  chmodSync(path, 0o600);
}

/** Append one private, bounded event unless this note/reason is already logged. */
export function logBlocked(id: string, hit: ThreatHit, options: BlockedLogOptions = {}): void {
  const directory = options.directory ?? extensionStateDir("memory");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, BLOCKED_LOG_FILE);
  const rotatedPath = `${path}.1`;
  const lockPath = `${path}.lock`;
  const now = options.now?.() ?? new Date();
  const ownerToken = acquireOwnerLock(
    lockPath,
    now.getTime(),
    BLOCKED_LOG_LOCK_TTL_MS,
    options.ownerToken,
  );
  if (ownerToken === undefined) return;
  try {
    if (existsSync(path)) chmodSync(path, 0o600);
    if (existsSync(rotatedPath)) chmodSync(rotatedPath, 0o600);
    const eventKey = `${safeLogField(id)}\t${hit.cls}\t${hit.name}`;
    const line = `${now.toISOString()}\t${eventKey}\n`;
    const requestedMax = options.maxBytes ?? BLOCKED_LOG_MAX_BYTES;
    const configuredMax =
      Number.isSafeInteger(requestedMax) && requestedMax > 0 ? requestedMax : BLOCKED_LOG_MAX_BYTES;
    const maxBytes = Math.max(Buffer.byteLength(line), configuredMax);
    capExistingLog(path, maxBytes);
    capExistingLog(rotatedPath, maxBytes);
    if (hasEvent(path, eventKey) || hasEvent(rotatedPath, eventKey)) return;
    if (existsSync(path) && statSync(path).size + Buffer.byteLength(line) > maxBytes) {
      rmSync(rotatedPath, { force: true });
      renameSync(path, rotatedPath);
      chmodSync(rotatedPath, 0o600);
    }
    appendFileSync(path, line, { encoding: "utf8", mode: 0o600 });
    chmodSync(path, 0o600);
  } finally {
    releaseOwnerLock(lockPath, ownerToken);
  }
}

/**
 * Pure over its input: the on-disk store is never modified, only the copy
 * handed to the model.
 */
export function sanitizeForInjection<T extends { id: string; text: string }>(
  entries: readonly T[],
): T[] {
  return entries.map((entry) => {
    const hit = scanMemoryText(entry.text);
    if (hit === undefined) return entry;
    try {
      logBlocked(entry.id, hit);
    } catch {
      // Best-effort log: a failed append must never stop the block itself.
    }
    return { ...entry, text: blockedPlaceholder(hit) };
  });
}
