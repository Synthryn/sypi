import { createHash } from "node:crypto";
import { SEVERITIES, type Configuration, type Severity } from "./config.ts";
import { ASSIGNMENT, classes, entropy, RULES, standIn } from "./rules.ts";

export interface Finding {
  /** Names this exact occurrence (rule, place, secret); safe to publish. */
  readonly id: string;
  /** Names the secret itself, wherever it appears; what the allowlist stores. A truncated hash. */
  readonly fingerprint: string;
  readonly rule: string;
  readonly name: string;
  readonly severity: Severity;
  readonly path: string;
  readonly line: number;
  /** Short commit hash, for a finding in history. */
  readonly commit: string | undefined;
  /** What may be shown of the value: never any of its characters. */
  readonly masked: string;
}

export interface Line {
  readonly n: number;
  readonly text: string;
}

const sha = (text: string, size: number) =>
  createHash("sha256").update(text).digest("hex").slice(0, size);

export const rank = (severity: Severity) => SEVERITIES.indexOf(severity);

/** A value as it may be shown: its kind and, if the setting allows, its length. Never a character of it. */
export function mask(name: string, length: number, showLength: boolean): string {
  return showLength && length > 0 ? `${name} ****** (${length} chars)` : `${name} ******`;
}

/** The secrets in the lines of one file. Findings carry masks and hashes, never the secret. */
export function detect(
  path: string,
  lines: readonly Line[],
  config: Configuration,
  commit?: string,
): Finding[] {
  const off = new Set(config.disabledRules);
  const out: Finding[] = [];
  const seen = new Set<string>();
  const add = (
    rule: string,
    name: string,
    severity: Severity,
    line: number,
    secret: string,
    material = secret,
  ) => {
    if (rank(severity) < rank(config.minSeverity)) return;
    const fingerprint = sha(`${rule}\0${material}`, 16);
    const id = sha(`${fingerprint}\0${path}\0${line}\0${commit ?? ""}`, 12);
    if (seen.has(id)) return;
    seen.add(id);
    out.push({
      id,
      fingerprint,
      rule,
      name,
      severity,
      path,
      line,
      commit,
      masked: mask(name, Array.from(secret).length, config.showLength),
    });
  };
  const generic = !off.has("generic-secret") && config.entropyChecks;
  lines.forEach((entry, at) => {
    const { text } = entry;
    if (text.length > config.maxLineLength || text.length < 8) return;
    const lower = text.toLowerCase();
    const rulesFound = new Set<string>();
    for (const rule of RULES) {
      if (off.has(rule.id) || (rule.hint !== undefined && !lower.includes(rule.hint))) continue;
      for (const match of text.matchAll(rule.pattern)) {
        const secret = match[1] ?? match[0];
        if (standIn(secret) || secret.startsWith("$")) continue;
        const isKey = rule.id === "private-key";
        // A header alone (docs, rule tables) is not a key: a base64 body must follow it.
        const body = isKey
          ? [text.slice((match.index ?? 0) + match[0].length), lines[at + 1]?.text ?? ""]
          : [];
        if (isKey && !body.some((part) => /^(?:\s|\\n)*[A-Za-z0-9+/=]{30,}/u.test(part.trim())))
          continue;
        // A private key's header is public: its own first lines tell two keys apart.
        const material = isKey
          ? lines
              .slice(at, at + 3)
              .map((next) => next.text)
              .join("\n")
          : secret;
        rulesFound.add(secret);
        add(rule.id, rule.name, rule.severity, entry.n, isKey ? "" : secret, material);
      }
    }
    if (!generic) return;
    for (const match of text.matchAll(ASSIGNMENT)) {
      const key = match[1] ?? "";
      const value = match[2] ?? "";
      if (rulesFound.has(value) || value.length < config.minSecretLength) continue;
      const words = key.toLowerCase().split(/[_.-]+/u);
      if (!words.some((word) => config.secretWords.includes(word))) continue;
      // Words and identifiers are letters only; a credential mixes in digits or symbols.
      if (standIn(value) || classes(value) < 2 || !/[^A-Za-z]/u.test(value)) continue;
      if (entropy(value) * 10 < config.minEntropyTenths) continue;
      add(
        "generic-secret",
        "secret-named key with a random-looking value",
        "medium",
        entry.n,
        value,
      );
    }
  });
  return out;
}
