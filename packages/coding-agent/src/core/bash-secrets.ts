import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { maskValue, parseDotenv } from "./secrets.ts";

const MARKER_OPEN = "[redacted:";
const MARKER_CLOSE = "]";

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
