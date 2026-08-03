import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DIGITS = "0123456789";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const MARKER_OPEN = "[redacted:";
const MARKER_CLOSE = "]";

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
    if (ch >= "0" && ch <= "9") out.push(DIGITS[nextByte() % DIGITS.length] ?? "0");
    else if (ch >= "a" && ch <= "z") out.push(LOWER[nextByte() % LOWER.length] ?? "x");
    else if (ch >= "A" && ch <= "Z") out.push(UPPER[nextByte() % UPPER.length] ?? "X");
    else out.push(ch);
  }
  let fake = out.join("");
  if (fake === real) {
    const index = fake.search(/[A-Za-z0-9]/);
    if (index >= 0) {
      const char = fake[index] ?? "x";
      const pool = char >= "0" && char <= "9" ? DIGITS : char >= "a" && char <= "z" ? LOWER : UPPER;
      const replacement = pool[(pool.indexOf(char) + 1) % pool.length] ?? "x";
      fake = fake.slice(0, index) + replacement + fake.slice(index + 1);
    }
  }
  return fake;
}

function parseDotenv(text: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match === null) continue;
    const key = match[1];
    if (key === undefined) continue;
    let value = match[2] ?? "";
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      const comment = value.indexOf(" #");
      if (comment >= 0) value = value.slice(0, comment).trimEnd();
    }
    environment[key] = value;
  }
  return environment;
}

function loadProjectEnvironment(cwd: string, projectTrusted: boolean): Record<string, string> {
  if (!projectTrusted) return {};
  const environment: Record<string, string> = {};
  for (const name of [".env", ".env.local"]) {
    const path = join(cwd, name);
    if (existsSync(path)) Object.assign(environment, parseDotenv(readFileSync(path, "utf8")));
  }
  return environment;
}

function replaceMarkersInQuotedContent(
  content: string,
  markerVariables: ReadonlyMap<string, string>,
): string {
  let prepared = content;
  for (const [marker, variable] of markerVariables)
    prepared = prepared.replaceAll(marker, variable);
  return prepared;
}

// Only simple double-quoted arguments are eligible. Shell substitutions and
// unquoted positions could reinterpret a dotenv value as command structure.
function restoreQuotedMarkers(
  command: string,
  markerVariables: ReadonlyMap<string, string>,
): string {
  if (command.includes("$(") || command.includes("`")) return command;
  let prepared = "";
  let index = 0;
  while (index < command.length) {
    if (command[index] === "\\") {
      prepared += command.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (command[index] === "'") {
      const end = command.indexOf("'", index + 1);
      if (end < 0) return prepared + command.slice(index);
      prepared += command.slice(index, end + 1);
      index = end + 1;
      continue;
    }
    if (command[index] !== '"') {
      prepared += command[index] ?? "";
      index += 1;
      continue;
    }
    let end = index + 1;
    let escaped = false;
    while (end < command.length) {
      const char = command[end];
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') break;
      end += 1;
    }
    if (end >= command.length) return prepared + command.slice(index);
    const content = command.slice(index + 1, end);
    prepared += `"${replaceMarkersInQuotedContent(content, markerVariables)}"`;
    index = end + 1;
  }
  return prepared;
}

export interface BashSecretPreparation {
  readonly command: string;
  readonly environment: Readonly<Record<string, string>>;
}

/** Replace trusted dotenv values in shell output before it becomes model-visible. */
export function redactBashOutput(
  text: string,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const values = [
    ...new Set(
      Object.values(environment).filter(
        (value): value is string => value !== undefined && value !== "",
      ),
    ),
  ].toSorted((a, b) => b.length - a.length);
  let redacted = text;
  for (const value of values) {
    redacted = redacted.replaceAll(value, `${MARKER_OPEN}${maskValue(value)}${MARKER_CLOSE}`);
  }
  return redacted;
}

/** Load trusted dotenv values and map their deterministic redaction markers to inert shell variables. */
export function prepareBashSecrets(
  cwd: string,
  command: string,
  projectTrusted: boolean,
): BashSecretPreparation {
  const environment = loadProjectEnvironment(cwd, projectTrusted);
  const markerVariables = new Map<string, string>();
  for (const [key, value] of Object.entries(environment)) {
    const marker = `${MARKER_OPEN}${maskValue(value)}${MARKER_CLOSE}`;
    if (!markerVariables.has(marker)) markerVariables.set(marker, `\${${key}}`);
  }

  return { command: restoreQuotedMarkers(command, markerVariables), environment };
}
