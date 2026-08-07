/**
 * sypi-coding-agent/core/secrets — secret detection (file-based + value-based) and
 * deterministic shape-preserving masking. `maskValue` hash-seeds a fake so
 * the same secret always masks the same; the fake→real map stays with the caller.
 *
 * This is the only place a token shape or credential-file name is declared. The three
 * consumers reach different surfaces — core/tool-result-redaction masks what the model
 * sees, core/bash-secrets masks shell output, core/permission-state decides whether a
 * read prompts — so a shape added to only one of them leaks through the other two.
 */
import { createHash } from "node:crypto";
import { basename } from "node:path";

const SECRET_FILE_PATTERNS: RegExp[] = [
  /^\.env$/,
  /^\.env\..+/,
  /\.pem$/,
  /\.key$/,
  /^id_rsa/,
  /^id_ed25519/,
  /^credentials$/,
  /^\.npmrc$/,
  /^\.netrc$/,
  /service-account.*\.json$/,
  /^secrets\./,
  /^\.htpasswd$/,
];

// `.git/config` holds credentials whenever a remote is an https url with a token
// in it, which is the normal shape after `gh auth` or a CI checkout.
const SECRET_PATH_PATTERNS: RegExp[] = [/\.aws\/credentials$/, /\.ssh\/[^/]+$/, /\.git\/config$/];

export function isSecretFile(path: string): boolean {
  const name = basename(path);
  if (SECRET_FILE_PATTERNS.some((re) => re.test(name))) return true;
  return SECRET_PATH_PATTERNS.some((re) => re.test(path));
}

/** Known secret-token shapes (provider prefixes, JWTs, PEM bodies). */
export const SECRET_VALUE_PATTERNS: RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bgh[poushr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g,
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
];

/** Whole-word secret indicators — safe standalone (e.g. `TOKEN=`, `SECRET=`). */
const SECRET_KEY_STRONG_WORDS = new Set([
  "secret",
  "password",
  "passwd",
  "pwd",
  "credential",
  "credentials",
  "token",
  "auth",
  "apikey",
]);
/** Qualifiers that only signal a secret when paired with a bare "key" in the
 *  same identifier — bare "key" alone collides with i18n keys, sort/primary/
 *  cache keys, too common to trust standalone (`labelKey`, `sortKey`). */
const SECRET_KEY_QUALIFIERS = new Set([
  "api",
  "secret",
  "access",
  "private",
  "auth",
  "client",
  "encryption",
  "signing",
  "session",
  "refresh",
]);

/** Split a camelCase/snake_case/kebab-case identifier into lowercase words. */
function splitIdentifierWords(id: string): string[] {
  return id
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "");
}

/** Does this property/env-var name look like it holds a secret? Whole-word
 *  match only, so `labelKey`/`author`/`accessibility` don't false-positive on
 *  a bare `key`/`auth`/`access` substring. */
export function looksLikeSecretKey(key: string): boolean {
  const words = splitIdentifierWords(key);
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === undefined) continue;
    if (SECRET_KEY_STRONG_WORDS.has(word)) return true;
    if (word === "key" && i > 0 && SECRET_KEY_QUALIFIERS.has(words[i - 1] ?? "")) return true;
  }
  return false;
}
/** KEY=value / KEY: value / "KEY": "value" — captures [prefix, value]. */
export const ASSIGNMENT_LINE =
  /^(\s*(?:export\s+)?"?([A-Za-z_][A-Za-z0-9_.-]*)"?\s*[=:]\s*)("?)(.*)$/;

export const PLACEHOLDER =
  /^(\$\{.*\}|\$[A-Za-z_]+|<.*>|(true|false|null|none|changeme|example|xxx+|your[-_].*)|\d{1,5})$/i;

/** Shannon entropy in bits per char. */
export function entropy(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

export function looksSecret(value: string): boolean {
  if (value.length < 8) return false;
  if (PLACEHOLDER.test(value)) return false;
  if (SECRET_VALUE_PATTERNS.some((re) => new RegExp(re.source).test(value))) return true;
  return (
    value.length >= 16 && entropy(value) >= 3.5 && /[0-9]/.test(value) && /[A-Za-z]/.test(value)
  );
}

const DIGITS = "0123456789";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/**
 * Deterministic shape-preserving fake: same length/char-classes, hash-seeded
 * per real value. Guaranteed !== input for non-empty alnum-bearing values.
 */
export function maskValue(real: string): string {
  if (real.length === 0) return real;
  let seed = createHash("sha256").update(real).digest();
  let seedIndex = 0;
  const nextByte = (): number => {
    if (seedIndex >= seed.length) {
      seed = createHash("sha256").update(seed).digest();
      seedIndex = 0;
    }
    const byte = seed[seedIndex];
    seedIndex += 1;
    return byte ?? 0;
  };
  const out: string[] = [];
  for (const ch of real) {
    if (ch >= "0" && ch <= "9") out.push(DIGITS[nextByte() % 10] ?? "0");
    else if (ch >= "a" && ch <= "z") out.push(LOWER[nextByte() % 26] ?? "x");
    else if (ch >= "A" && ch <= "Z") out.push(UPPER[nextByte() % 26] ?? "X");
    else out.push(ch);
  }
  let fake = out.join("");
  if (fake === real) {
    // Vanishingly unlikely, but masking must never be the identity.
    const idx = fake.search(/[A-Za-z0-9]/);
    if (idx >= 0) {
      const ch = fake[idx] ?? "x";
      const pool = ch >= "0" && ch <= "9" ? DIGITS : ch >= "a" && ch <= "z" ? LOWER : UPPER;
      const swap = pool[(pool.indexOf(ch) + 1) % pool.length] ?? "x";
      fake = fake.slice(0, idx) + swap + fake.slice(idx + 1);
    }
  }
  return fake;
}

export interface MaskedContent {
  masked: string;
  /** fake -> real. Session-only in consumers; never persist, never show the model. */
  map: Map<string, string>;
}

function maskToken(real: string, map: Map<string, string>): string {
  const fake = maskValue(real);
  map.set(fake, real);
  return fake;
}

/** Mask every secret-shaped value in a text blob, keys/structure intact. */
export function maskContent(text: string): MaskedContent {
  const map = new Map<string, string>();
  const lines = text.split("\n").map((line) => {
    const match = ASSIGNMENT_LINE.exec(line);
    if (match === null) return line;
    const prefix = match[1] ?? "";
    const key = match[2] ?? "";
    const quote = match[3] ?? "";
    let rest = match[4] ?? "";
    if (!looksLikeSecretKey(key)) return line;
    let trailing = "";
    const closing = quote === "" ? /\s*(#.*)?$/ : new RegExp(`${quote}\\s*[,;]?\\s*(#.*)?$`);
    const end = closing.exec(rest);
    if (end !== null && end.index >= 0) {
      trailing = rest.slice(end.index);
      rest = rest.slice(0, end.index);
    }
    if (rest === "" || PLACEHOLDER.test(rest) || rest.length < 6) return line;
    return `${prefix}${quote}${maskToken(rest, map)}${trailing}`;
  });
  let masked = lines.join("\n");
  for (const pattern of SECRET_VALUE_PATTERNS) {
    masked = masked.replace(new RegExp(pattern.source, "g"), (token) =>
      map.has(token) ? token : maskToken(token, map),
    );
  }
  return { masked, map };
}

/**
 * Parse KEY=VALUE pairs from dotenv-style content (for loading REAL values
 * into a bash exec env). Ignores comments and blank lines.
 */
export function parseDotenv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match === null) continue;
    const key = match[1];
    let value = match[2] ?? "";
    if (key === undefined) continue;
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      const hash = value.indexOf(" #");
      if (hash >= 0) value = value.slice(0, hash).trimEnd();
    }
    env[key] = value;
  }
  return env;
}
