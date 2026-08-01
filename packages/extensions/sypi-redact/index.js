import { createHash } from "node:crypto";
import { basename } from "node:path";

const SECRET_FILE_PATTERNS = [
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
const SECRET_PATH_PATTERNS = [/\.aws\/credentials$/, /\.ssh\/[^/]+$/];
const SECRET_VALUE_PATTERNS = [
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
const SECRET_WORDS = new Set([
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
const KEY_QUALIFIERS = new Set([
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
const PLACEHOLDER =
  /^(\$\{.*\}|\$[A-Za-z_]+|<.*>|(true|false|null|none|changeme|example|xxx+|your[-_].*)|\d{1,5})$/i;
const ASSIGNMENT = /^(\s*(?:export\s+)?"?([A-Za-z_][A-Za-z0-9_.-]*)"?\s*[=:]\s*)("?)(.*)$/;
const TOKEN_RE = /[A-Za-z0-9+/_-]{6,}/g;
const DIGITS = "0123456789";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function entropy(value) {
  if (value.length === 0) return 0;
  const counts = new Map();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    bits -= probability * Math.log2(probability);
  }
  return bits;
}

export function isSecretFile(path) {
  const name = basename(path);
  return (
    SECRET_FILE_PATTERNS.some((pattern) => pattern.test(name)) ||
    SECRET_PATH_PATTERNS.some((pattern) => pattern.test(path))
  );
}

function secretKey(key) {
  const words = key
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  return words.some(
    (word, index) =>
      SECRET_WORDS.has(word) ||
      (word === "key" && index > 0 && KEY_QUALIFIERS.has(words[index - 1])),
  );
}

export function maskValue(real) {
  if (real === "") return real;
  let seed = createHash("sha256").update(real).digest();
  let index = 0;
  const next = () => {
    if (index >= seed.length) {
      seed = createHash("sha256").update(seed).digest();
      index = 0;
    }
    return seed[index++] ?? 0;
  };
  let fake = [...real]
    .map((character) => {
      if (character >= "0" && character <= "9") return DIGITS[next() % 10];
      if (character >= "a" && character <= "z") return LOWER[next() % 26];
      if (character >= "A" && character <= "Z") return UPPER[next() % 26];
      return character;
    })
    .join("");
  if (fake === real) {
    const at = fake.search(/[A-Za-z0-9]/);
    if (at >= 0) {
      const character = fake[at];
      const pool =
        character >= "0" && character <= "9"
          ? DIGITS
          : character >= "a" && character <= "z"
            ? LOWER
            : UPPER;
      fake = `${fake.slice(0, at)}${pool[(pool.indexOf(character) + 1) % pool.length]}${fake.slice(at + 1)}`;
    }
  }
  return fake;
}

export function maskContent(text) {
  const map = new Map();
  const mask = (real) => {
    const fake = maskValue(real);
    map.set(fake, real);
    return fake;
  };
  let masked = text
    .split("\n")
    .map((line) => {
      const match = ASSIGNMENT.exec(line);
      if (match === null || !secretKey(match[2] ?? "")) return line;
      const prefix = match[1] ?? "";
      const quote = match[3] ?? "";
      let rest = match[4] ?? "";
      const closing = quote === "" ? /\s*(#.*)?$/ : new RegExp(`${quote}\\s*[,;]?\\s*(#.*)?$`);
      const end = closing.exec(rest);
      const trailing = end === null || end.index === undefined ? "" : rest.slice(end.index);
      if (end !== null && end.index !== undefined) rest = rest.slice(0, end.index);
      return rest === "" || rest.length < 6 || PLACEHOLDER.test(rest)
        ? line
        : `${prefix}${quote}${mask(rest)}${trailing}`;
    })
    .join("\n");
  for (const pattern of SECRET_VALUE_PATTERNS)
    masked = masked.replace(new RegExp(pattern.source, "g"), (token) =>
      map.has(token) ? token : mask(token),
    );
  return { masked, map };
}

export class SecretMemory {
  #hashes = new Set();
  #lengths = new Set();
  remember(value) {
    if (value !== "") {
      this.#hashes.add(createHash("sha256").update(value).digest("hex"));
      this.#lengths.add(value.length);
    }
  }
  recalls(value) {
    return (
      this.#lengths.has(value.length) &&
      this.#hashes.has(createHash("sha256").update(value).digest("hex"))
    );
  }
  get size() {
    return this.#hashes.size;
  }
}

export class Allowlist {
  constructor(values = [], patterns = []) {
    this.values = new Set(values.filter((value) => typeof value === "string"));
    this.patterns = patterns
      .filter((value) => typeof value === "string")
      .flatMap((source) => {
        try {
          return [new RegExp(source)];
        } catch {
          return [];
        }
      });
  }
  allows(value) {
    return this.values.has(value) || this.patterns.some((pattern) => pattern.test(value));
  }
}

function configAllowlist(ctx) {
  const raw =
    typeof ctx.readScopedSettings === "function" ? ctx.readScopedSettings("redact") : undefined;
  const record = typeof raw === "object" && raw !== null ? raw : {};
  return new Allowlist(
    Array.isArray(record.values) ? record.values : [],
    Array.isArray(record.patterns) ? record.patterns : [],
  );
}

function highEntropy(value) {
  return (
    value.length >= 20 &&
    value.length <= 256 &&
    /[0-9]/.test(value) &&
    /[A-Za-z]/.test(value) &&
    entropy(value) >= 4.3
  );
}
function markers(masked, map) {
  let text = masked;
  const output = new Map();
  for (const [fake, real] of [...map].toSorted(([left], [right]) => right.length - left.length)) {
    if (!text.includes(fake)) continue;
    const marker = `[redacted:${fake}]`;
    text = text.split(fake).join(marker);
    output.set(marker, real);
  }
  return { text, map: output };
}

export function redactContent(content, memory, allow) {
  const blocks =
    typeof content === "string"
      ? [{ type: "text", text: content }]
      : Array.isArray(content)
        ? content
        : [];
  let hadText = false;
  let changed = false;
  const redacted = blocks.map((block) => {
    if (
      typeof block !== "object" ||
      block === null ||
      block.type !== "text" ||
      typeof block.text !== "string"
    )
      return block;
    hadText = true;
    const { masked, map } = maskContent(block.text);
    let text = masked;
    for (const [fake, real] of map)
      if (allow.allows(real)) {
        text = text.split(fake).join(real);
        map.delete(fake);
      }
    text = text.replace(TOKEN_RE, (token) => {
      if (map.has(token) || allow.allows(token) || (!memory.recalls(token) && !highEntropy(token)))
        return token;
      const fake = maskValue(token);
      map.set(fake, token);
      return fake;
    });
    for (const real of map.values()) memory.remember(real);
    const marked = markers(text, map).text;
    if (marked !== block.text) changed = true;
    return { ...block, text: marked };
  });
  return { content: redacted, hadText, changed };
}

export default function redact(pi) {
  const memory = new SecretMemory();
  let allow;
  pi.on("tool_result", async (event, ctx) => {
    allow ??= configAllowlist(ctx);
    const result = redactContent(event.content, memory, allow);
    if (!result.hadText || !result.changed) return undefined;
    return { content: result.content };
  });
}
