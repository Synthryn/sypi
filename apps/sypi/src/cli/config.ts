import { SETTINGS } from "../config/definitions.ts";
import { sypiHome } from "../config/home.ts";
import { configFrom } from "../config/schema.ts";
import type { SettingDefinition } from "../config/registry.ts";
import { Redactor } from "../../../../packages/runtime/src/redaction/redactor.ts";
import { formatProblem, type Effective, type Provenance } from "../config/settings.ts";
import { APPROVE_ALL_WARNING } from "./overrides.ts";
import {
  openSettings,
  processIo,
  splitFlags,
  whereFrom,
  WHERE_FLAGS,
  type Io,
} from "./shared-io.ts";
import { distance } from "./parse.ts";
import { UsageError } from "./usage.ts";

const USAGE = `usage: sypi --config get <key>
       sypi --config set <key> <value> [--scope global|project|profile]
       sypi --config list [--changed] [prefix]
Also: --config-file <file>, --workspace <dir>
`;
const HIDDEN = "<hidden>";
const redactor = new Redactor();

const text = (v: unknown): string => JSON.stringify(v) ?? "null";

/**
 * A value safe to show: secrets are masked, and a changed sensitive value that could hold one is
 * hidden. An on/off or choice setting cannot, and a person has to see which is in force.
 */
export function maskedValue(definition: SettingDefinition, value: unknown): unknown {
  const closed = definition.type === "boolean" || definition.type === "enum";
  if (definition.sensitive && !closed && text(value) !== text(definition.default)) return HIDDEN;
  return redactor.data("display", value);
}

const displayValue = (definition: SettingDefinition, value: unknown): string => {
  const shown = maskedValue(definition, value);
  return shown === HIDDEN ? HIDDEN : (JSON.stringify(shown) ?? "null");
};

export const where = (source: Provenance): string =>
  source.layer === "default"
    ? "default"
    : `${source.layer}${source.file === undefined ? "" : ` ${source.file}${source.line === undefined ? "" : `:${source.line}`}`}`;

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
    ? `unknown setting "${key}"; \`sypi --config list\` shows every setting`
    : `unknown setting "${key}"; closest: ${ranked.map((item) => item.id).join(", ")}`;
}

/** Why `id` names no theme that loads, or `undefined` when it does. */
async function unknownTheme(directory: string, id: string): Promise<string | undefined> {
  // Not static imports: only setting a theme needs the theme code.
  const [{ loadUserThemes }, { buildCatalog }, { builtinThemes }] = await Promise.all([
    import("../theme/spec.ts"),
    import("../theme/registry.ts"),
    import("../theme/themes/builtin.ts"),
  ]);
  const user = await loadUserThemes(directory);
  const catalog = buildCatalog(builtinThemes(), user.specs, user.problems);
  if (catalog.get(id) !== undefined) return undefined;
  const available = catalog.themes.map((theme) => theme.id).join(", ");
  return [`unknown theme "${id}"; available: ${available}`, ...user.problems].join("\n");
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

export async function run(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(args, ["--scope", ...WHERE_FLAGS], ["--changed"]);
  if (typeof parsed === "string") {
    io.err(`sypi --config: ${parsed}\n${USAGE}`);
    return 2;
  }
  const [verb, key, value, ...extra] = parsed.positional;
  let settings: ReturnType<typeof openSettings>;
  try {
    settings = openSettings(io, whereFrom(parsed.values));
  } catch (error) {
    io.err(`sypi --config: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  for (const problem of settings.problems) io.err(`sypi --config: ${formatProblem(problem)}\n`);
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
      if (definition.id === "theme.id") {
        const { directory } = configFrom(settings, sypiHome(io.env)).theme;
        const problem = await unknownTheme(directory, value);
        if (problem !== undefined) throw new UsageError(problem, false);
      }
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
    io.err(`sypi --config: ${error.message}\n${error.usage ? USAGE : ""}`);
    return 2;
  } finally {
    settings.close();
  }
}
