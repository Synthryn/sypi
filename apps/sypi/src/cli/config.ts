import { SETTINGS } from "../config/definitions.ts";
import type { SettingDefinition } from "../config/registry.ts";
import { Redactor } from "../../../../packages/runtime/src/redaction/redactor.ts";
import type { Effective, Provenance } from "../config/settings.ts";
import { APPROVE_ALL_WARNING } from "./overrides.ts";
import {
  openSettings,
  processIo,
  splitFlags,
  whereFrom,
  WHERE_FLAGS,
  type Io,
} from "./shared-io.ts";
import { UsageError } from "./usage.ts";

const USAGE = `usage: sypi config get <key>
       sypi config set <key> <value> [--scope global|project|profile]
       sypi config list [--changed] [prefix]
Also: --config <file>, --workspace <dir>
`;
const HIDDEN = "<hidden>";
const redactor = new Redactor();

const text = (v: unknown): string => JSON.stringify(v) ?? "null";

/** A value safe to show: a changed sensitive setting is hidden, any other has secrets masked. */
export function maskedValue(definition: SettingDefinition, value: unknown): unknown {
  if (definition.sensitive && text(value) !== text(definition.default)) return HIDDEN;
  return redactor.data("display", value);
}

export const displayValue = (definition: SettingDefinition, value: unknown): string => {
  const shown = maskedValue(definition, value);
  return shown === HIDDEN ? HIDDEN : (JSON.stringify(shown) ?? "null");
};

export const where = (source: Provenance): string =>
  source.layer === "default"
    ? "default"
    : `${source.layer}${source.file === undefined ? "" : ` ${source.file}${source.line === undefined ? "" : `:${source.line}`}`}`;

/** Edit distance, for the closest-matches hint. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        (row[j] ?? 0) + 1,
        (next[j - 1] ?? 0) + 1,
        (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

function unknownKey(key: string): string {
  const lower = key.toLowerCase();
  const ranked = SETTINGS.definitions
    .map((d) => ({
      id: d.id,
      score: d.id.toLowerCase().includes(lower) ? 0 : distance(lower, d.id.toLowerCase()),
    }))
    .filter((item) => item.score <= Math.max(3, Math.floor(key.length / 3)))
    .toSorted((a, b) => a.score - b.score || a.id.localeCompare(b.id))
    .slice(0, 5);
  return ranked.length === 0
    ? `unknown setting "${key}"; \`sypi config list\` shows every setting`
    : `unknown setting "${key}"; closest: ${ranked.map((item) => item.id).join(", ")}`;
}

function parseValue(definition: SettingDefinition, raw: string): unknown {
  switch (definition.type) {
    case "boolean":
      return raw === "true" ? true : raw === "false" ? false : raw;
    case "integer":
      return /^-?\d+$/u.test(raw) ? Number(raw) : raw;
    case "object":
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return raw;
      }
    default:
      return raw;
  }
}

const row = (definition: SettingDefinition, effective: Effective<unknown>): string =>
  `${definition.id} = ${displayValue(definition, effective.value)}  [${effective.source.layer}]`;

/**
 * A sensitive setting widens what the agent may do, so only a person at a terminal who confirms
 * the exact change may write it. Returns why not, or `undefined` once confirmed.
 */
async function confirmSensitive(
  io: Io,
  definition: SettingDefinition,
  value: unknown,
): Promise<string | undefined> {
  if (!io.interactive) {
    return `${definition.id} is sensitive; change it in a terminal, where you can confirm it, or in Settings`;
  }
  if (definition.id === "runtime.commandApproval" && value === "approve-all") {
    io.err(APPROVE_ALL_WARNING);
  }
  const shown = JSON.stringify(redactor.data("display", value)) ?? "null";
  const answer = await io.ask(`Set ${definition.id} to ${shown}? [y/N] `);
  return /^y(es)?$/iu.test(answer.trim()) ? undefined : "nothing was changed";
}

/** `sypi config get|set|list`: returns the exit code. */
export async function run(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(args, ["--scope", ...WHERE_FLAGS], ["--changed"]);
  if (typeof parsed === "string") {
    io.err(`sypi config: ${parsed}\n${USAGE}`);
    return 2;
  }
  const [verb, key, value, ...extra] = parsed.positional;
  let settings: ReturnType<typeof openSettings>;
  try {
    settings = openSettings(io, whereFrom(parsed.values));
  } catch (error) {
    io.err(`sypi config: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  try {
    if (verb === "list") {
      const prefix = key ?? "";
      const lines = SETTINGS.definitions
        .filter((d) => d.id.startsWith(prefix))
        .toSorted((a, b) => a.id.localeCompare(b.id))
        .flatMap((d) => {
          const effective = settings.effective(d);
          return parsed.on.has("--changed") && effective.source.layer === "default"
            ? []
            : [row(d, effective)];
        });
      if (value !== undefined) throw new UsageError("list takes at most one prefix");
      io.out(lines.length === 0 ? "no settings match\n" : `${lines.join("\n")}\n`);
      return 0;
    }
    if (verb === "get" || verb === "set") {
      if (key === undefined) throw new UsageError(`${verb} needs a key`);
      const definition = SETTINGS.get(key);
      if (definition === undefined) throw new UsageError(unknownKey(key), false);
      if (verb === "get") {
        if (value !== undefined) throw new UsageError("get takes one key");
        const effective = settings.effective(definition);
        io.out(
          [
            `${definition.id} = ${displayValue(definition, effective.value)}`,
            `source: ${where(effective.source)}`,
            ...effective.shadowed.map((item) => `shadowed: ${where(item.source)}`),
            "",
          ].join("\n"),
        );
        return 0;
      }
      if (value === undefined || extra.length > 0)
        throw new UsageError("set needs a key and one value");
      const scope = parsed.values.get("--scope") ?? "global";
      if (scope !== "global" && scope !== "project" && scope !== "profile")
        throw new UsageError("--scope must be global, project or profile");
      if (scope === "profile" && settings.profile === undefined)
        throw new UsageError("no profile is active; choose one in the app first", false);
      const next = parseValue(definition, value);
      if (definition.sensitive) {
        const checked = definition.parse(next);
        if ("error" in checked) throw new UsageError(`${definition.id} ${checked.error}`, false);
        const refusal = await confirmSensitive(io, definition, checked.value);
        if (refusal !== undefined) throw new UsageError(refusal, false);
      }
      const result = settings.set(definition, next, scope);
      if (!result.ok) throw new UsageError(result.message, false);
      io.out(`${definition.id} = ${displayValue(definition, next)}  [${scope}]\n`);
      return 0;
    }
    throw new UsageError(verb === undefined ? "missing command" : `unknown command "${verb}"`);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`sypi config: ${error.message}\n${error.usage ? USAGE : ""}`);
    return 2;
  } finally {
    settings.close();
  }
}
