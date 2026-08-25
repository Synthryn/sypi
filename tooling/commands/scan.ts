/**
 * commands scan - the mechanical floor under the command bar
 * (site/docs/build/command-bar.md). Discovers every command and model-facing tool the
 * tree actually registers, reconciles it against `registry.json`, and holds the
 * counted command and tool surfaces to their recorded budgets.
 *
 * Discovery reads source text rather than loading extensions: an extension
 * registers inside a factory that wants a live host, and a gate that has to
 * boot the product to count its commands is a gate nobody runs.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { measureCoreToolSchemas, type ToolSchemaMeasurement } from "./schema-budget.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REGISTRY = "tooling/commands/registry.json";
const OPTIONAL_PACKAGES = "packages/extensions";
const OPTIONAL_TIERS = ["core", "optional"] as const;
const BUILTINS = "packages/coding-agent/src/core/command-manifest.ts";
const CORE_TOOL_OWNER = "packages/coding-agent/src/core/agent-session.ts";

/** A per-extension `test.ts`, or any `*.test.ts` beside the module it covers. */
const TEST_FILE = /(?:^|\/|\.)test\.ts$/u;

const REGISTER_COMMAND = /registerCommand\(\s*(["'`])([^"'`]+)\1/gu;
// The type arguments are optional at the call site, so a shape that only
// matches the bare call misses every generic registration - which is how two
// live model-facing tools stayed out of this roster.
const REGISTER_TOOL = /registerTool\s*(?:<[^(]*>)?\s*\(/gu;
/** `name:` inside a tool literal, or the name `toolCardRenderers` is keyed on. */
const TOOL_NAME = /name\s*:\s*(["'`])([^"'`]+)\1/u;
const TOOL_CARD_NAME = /toolCardRenderers\(\s*(["'`])([^"'`]+)\1/u;
/** Hashline's package factory keeps the stable `edit` name out of the extension body. */
const HASHLINE_TOOL_FACTORY = /registerTool\s*\(\s*createHashlineToolDefinition\s*\(/u;
/** The subagent tool adds renderers around its stable factory definition. */
const SUBAGENT_TOOL_FACTORY = /registerTool\s*\(\s*\{\s*\.\.\.createSubagentToolDefinition\s*\(/u;
/** How far past `registerTool(` a name may sit before the match is unresolved. */
const TOOL_NAME_WINDOW = 400;

/** `slash: { name: "x", ... }` rows in the host's command manifest. */
const BUILTIN_NAME = /slash:\s*\{\s*name:\s*"([a-z][\w-]*)"/gu;
const BUILTIN_ALIASES = /aliases:\s*\[([^\]]*)\]/gu;
/** Alias names are either bare strings or object `name` fields, never routes. */
const BUILTIN_ALIAS_NAME =
  /(?:name\s*:\s*"([a-z][\w-]*)"|(?:^|,)\s*"([a-z][\w-]*)"(?=\s*(?:,|$)))/gu;
const CORE_TOOL_NAME = /_baseToolDefinitions\.set\(\s*"([a-z_][\w-]*)"/gu;

export type CommandKind = "command" | "alias" | "scheduled" | "rejected";

export interface BarVerdicts {
  readonly b1: boolean;
  readonly b2: boolean;
  readonly b3: boolean;
  readonly b4: boolean;
}

export interface CommandEntry {
  readonly name: string;
  readonly kind: CommandKind;
  readonly surface: string;
  readonly why: string;
  readonly bar?: BarVerdicts | undefined;
  readonly aliasOf?: string | undefined;
  readonly instead?: string | undefined;
  readonly expires?: string | undefined;
  readonly optional?: boolean | undefined;
}

export interface ToolEntry {
  readonly name: string;
  readonly domain: string;
  readonly surface: string;
  readonly why: string;
  readonly optional?: boolean;
  readonly dynamic?: boolean;
}

export interface Budget {
  readonly max: number;
  /**
   * Unused command capacity tolerated without failing. Only a scheduled cut
   * that has not landed yet justifies raising it above zero.
   */
  readonly maxUnused: number;
  readonly raises: ReadonlyArray<{
    readonly date: string;
    readonly max: number;
    readonly reason: string;
  }>;
  readonly tools: {
    readonly max: number;
    readonly maxBytes: number;
    readonly raises: ReadonlyArray<{
      readonly date: string;
      readonly max: number;
      readonly maxBytes: number;
      readonly reason: string;
    }>;
  };
}

export interface Registry {
  readonly budget: Budget;
  readonly commands: readonly CommandEntry[];
  readonly tools: readonly ToolEntry[];
}

export class RegistryError extends Error {
  public override readonly name = "RegistryError";
}

function requireString(value: unknown, where: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new RegistryError(`${REGISTRY}: ${where} must be a non-empty string`);
  }
  return value;
}

function asRecord(value: unknown, where: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new RegistryError(`${REGISTRY}: ${where} must be an object`);
  }
  return value as Record<string, unknown>;
}

function optionalString(value: unknown, where: string): string | undefined {
  if (value === undefined) return undefined;
  return requireString(value, where);
}

function parseBar(value: unknown, where: string): BarVerdicts | undefined {
  if (value === undefined) return undefined;
  const raw = asRecord(value, where);
  const read = (key: keyof BarVerdicts): boolean => {
    const v = raw[key];
    if (typeof v !== "boolean")
      throw new RegistryError(`${REGISTRY}: ${where}.${key} must be a boolean`);
    return v;
  };
  return { b1: read("b1"), b2: read("b2"), b3: read("b3"), b4: read("b4") };
}

const KINDS: ReadonlySet<string> = new Set(["command", "alias", "scheduled", "rejected"]);

export function parseRegistry(raw: string): Registry {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new RegistryError(`${REGISTRY}: not valid JSON - ${(error as Error).message}`);
  }
  const root = asRecord(parsed, "root");
  const budgetRaw = asRecord(root["budget"], "budget");
  const max = budgetRaw["max"];
  if (typeof max !== "number" || !Number.isInteger(max) || max < 0) {
    throw new RegistryError(`${REGISTRY}: budget.max must be a non-negative integer`);
  }
  const maxUnused = budgetRaw["maxUnused"];
  if (typeof maxUnused !== "number" || !Number.isInteger(maxUnused) || maxUnused < 0) {
    throw new RegistryError(`${REGISTRY}: budget.maxUnused must be a non-negative integer`);
  }
  const raisesRaw = budgetRaw["raises"];
  if (!Array.isArray(raisesRaw) || raisesRaw.length === 0) {
    throw new RegistryError(`${REGISTRY}: budget.raises must record at least the opening balance`);
  }
  const raises = raisesRaw.map((entry, i) => {
    const row = asRecord(entry, `budget.raises[${i}]`);
    const rowMax = row["max"];
    if (typeof rowMax !== "number" || !Number.isInteger(rowMax)) {
      throw new RegistryError(`${REGISTRY}: budget.raises[${i}].max must be an integer`);
    }
    return {
      date: requireString(row["date"], `budget.raises[${i}].date`),
      max: rowMax,
      reason: requireString(row["reason"], `budget.raises[${i}].reason`),
    };
  });

  const toolBudgetRaw = asRecord(budgetRaw["tools"], "budget.tools");
  const toolMax = toolBudgetRaw["max"];
  if (typeof toolMax !== "number" || !Number.isInteger(toolMax) || toolMax < 0) {
    throw new RegistryError(`${REGISTRY}: budget.tools.max must be a non-negative integer`);
  }
  const toolMaxBytes = toolBudgetRaw["maxBytes"];
  if (typeof toolMaxBytes !== "number" || !Number.isInteger(toolMaxBytes) || toolMaxBytes < 0) {
    throw new RegistryError(`${REGISTRY}: budget.tools.maxBytes must be a non-negative integer`);
  }
  const toolRaisesRaw = toolBudgetRaw["raises"];
  if (!Array.isArray(toolRaisesRaw) || toolRaisesRaw.length === 0) {
    throw new RegistryError(
      `${REGISTRY}: budget.tools.raises must record at least the opening balance`,
    );
  }
  const toolRaises = toolRaisesRaw.map((entry, i) => {
    const row = asRecord(entry, `budget.tools.raises[${i}]`);
    const rowMax = row["max"];
    const rowMaxBytes = row["maxBytes"];
    if (typeof rowMax !== "number" || !Number.isInteger(rowMax)) {
      throw new RegistryError(`${REGISTRY}: budget.tools.raises[${i}].max must be an integer`);
    }
    if (typeof rowMaxBytes !== "number" || !Number.isInteger(rowMaxBytes)) {
      throw new RegistryError(`${REGISTRY}: budget.tools.raises[${i}].maxBytes must be an integer`);
    }
    return {
      date: requireString(row["date"], `budget.tools.raises[${i}].date`),
      max: rowMax,
      maxBytes: rowMaxBytes,
      reason: requireString(row["reason"], `budget.tools.raises[${i}].reason`),
    };
  });

  const commandsRaw = root["commands"];
  if (!Array.isArray(commandsRaw))
    throw new RegistryError(`${REGISTRY}: commands must be an array`);
  const commands = commandsRaw.map((entry, i): CommandEntry => {
    const row = asRecord(entry, `commands[${i}]`);
    const kind = requireString(row["kind"], `commands[${i}].kind`);
    if (!KINDS.has(kind)) {
      throw new RegistryError(`${REGISTRY}: commands[${i}].kind "${kind}" is not a known kind`);
    }
    return {
      name: requireString(row["name"], `commands[${i}].name`),
      kind: kind as CommandKind,
      surface: requireString(row["surface"], `commands[${i}].surface`),
      why: requireString(row["why"], `commands[${i}].why`),
      bar: parseBar(row["bar"], `commands[${i}].bar`),
      aliasOf: optionalString(row["aliasOf"], `commands[${i}].aliasOf`),
      instead: optionalString(row["instead"], `commands[${i}].instead`),
      expires: optionalString(row["expires"], `commands[${i}].expires`),
      optional: row["optional"] === true,
    };
  });

  const toolsRaw = root["tools"];
  if (!Array.isArray(toolsRaw)) throw new RegistryError(`${REGISTRY}: tools must be an array`);
  const tools = toolsRaw.map((entry, i): ToolEntry => {
    const row = asRecord(entry, `tools[${i}]`);
    return {
      name: requireString(row["name"], `tools[${i}].name`),
      domain: requireString(row["domain"], `tools[${i}].domain`),
      surface: requireString(row["surface"], `tools[${i}].surface`),
      why: requireString(row["why"], `tools[${i}].why`),
      optional: row["optional"] === true,
      dynamic: row["dynamic"] === true,
    };
  });

  return {
    budget: {
      max,
      maxUnused,
      raises,
      tools: { max: toolMax, maxBytes: toolMaxBytes, raises: toolRaises },
    },
    commands,
    tools,
  };
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    // `skills/` is scaffold material, not shipped surfaces: the bundled
    // create-extension skill's template registers `{{command}}` placeholders
    // that only become real commands in the user's copy.
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === "skills" ||
      entry.name.startsWith(".")
    ) {
      continue;
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(path, out);
    else if (
      (entry.name.endsWith(".ts") || entry.name.endsWith(".js")) &&
      !entry.name.endsWith(".d.ts") &&
      !TEST_FILE.test(entry.name)
    ) {
      out.push(path);
    }
  }
  return out;
}

export interface Discovered {
  /** Command name to the extension directory (or `builtin`) registering it. */
  readonly commands: ReadonlyMap<string, string>;
  /** Tool name to the extension directory registering it. */
  readonly tools: ReadonlyMap<string, string>;
  /** `registerTool` sites whose name is computed rather than literal. */
  readonly dynamicTools: readonly string[];
}

export function discover(root: string): Discovered {
  const commands = new Map<string, string>();
  const tools = new Map<string, string>();
  const dynamicTools: string[] = [];

  let builtins = "";
  try {
    builtins = readFileSync(join(root, BUILTINS), "utf8");
  } catch {
    throw new RegistryError(`commands: cannot read the built-in table at ${BUILTINS}`);
  }
  for (const match of builtins.matchAll(BUILTIN_NAME)) commands.set(match[1] ?? "", "builtin");
  for (const match of builtins.matchAll(BUILTIN_ALIASES)) {
    for (const alias of (match[1] ?? "").matchAll(BUILTIN_ALIAS_NAME)) {
      commands.set(alias[1] ?? alias[2] ?? "", "builtin");
    }
  }

  let coreTools = "";
  try {
    coreTools = readFileSync(join(root, CORE_TOOL_OWNER), "utf8");
  } catch {
    throw new RegistryError(`commands: cannot read the core tool owner at ${CORE_TOOL_OWNER}`);
  }
  for (const match of coreTools.matchAll(CORE_TOOL_NAME)) tools.set(match[1] ?? "", "builtin");

  const packageRoot = join(root, OPTIONAL_PACKAGES);
  for (const tier of OPTIONAL_TIERS) {
    const tierRoot = join(packageRoot, tier);
    for (const file of sourceFiles(tierRoot)) {
      const owner = `${OPTIONAL_PACKAGES}/${tier}/${file.slice(tierRoot.length + 1).split("/")[0] ?? ""}`;
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(REGISTER_COMMAND)) {
        const name = match[2] ?? "";
        commands.set(name, owner);
      }
      for (const match of text.matchAll(REGISTER_TOOL)) {
        const window = text.slice(match.index, match.index + TOOL_NAME_WINDOW);
        const name = TOOL_NAME.exec(window) ?? TOOL_CARD_NAME.exec(window);
        if (name?.[2] !== undefined) {
          tools.set(name[2], owner);
        } else if (HASHLINE_TOOL_FACTORY.test(window)) {
          tools.set("edit", owner);
        } else if (SUBAGENT_TOOL_FACTORY.test(window)) {
          tools.set("agent", owner);
        } else {
          dynamicTools.push(owner);
        }
      }
    }
  }
  return { commands, tools, dynamicTools };
}

export interface ScanResult {
  readonly failures: readonly string[];
  readonly warnings: readonly string[];
  /** Commands counted against the budget: the default install, aliases excluded. */
  readonly counted: number;
  readonly optionalCounted: number;
  /** Unique required tool schemas, including package core and registered domains. */
  readonly toolCounted: number;
  readonly optionalToolCounted: number;
  readonly coreSchemaBytes: number;
}

const BAR_KEYS: ReadonlyArray<keyof BarVerdicts> = ["b1", "b2", "b3", "b4"];

export function reconcile(
  registry: Registry,
  found: Discovered,
  schemaMeasurement: ToolSchemaMeasurement,
): ScanResult {
  const failures: string[] = [];
  const warnings: string[] = [];
  const byName = new Map<string, CommandEntry>();

  for (const entry of registry.commands) {
    if (byName.has(entry.name)) {
      failures.push(
        `/${entry.name}: listed twice in the registry - keep one entry and delete the duplicate`,
      );
    }
    byName.set(entry.name, entry);
  }

  for (const entry of registry.commands) {
    const registered = found.commands.has(entry.name);
    if (entry.kind === "rejected") {
      if (registered) {
        failures.push(
          `/${entry.name}: recorded as rejected but still registered in ${found.commands.get(entry.name) ?? "?"}` +
            ` - make the cut or change the verdict`,
        );
      }
      continue;
    }
    if (!registered) {
      failures.push(`/${entry.name}: in the registry but nothing registers it - delete the entry`);
      continue;
    }
    if (entry.kind === "alias") {
      const target = entry.aliasOf === undefined ? undefined : byName.get(entry.aliasOf);
      if (entry.aliasOf === undefined) {
        failures.push(
          `/${entry.name}: an alias must name its aliasOf - set aliasOf to the name of the command it points at`,
        );
      } else if (target === undefined || target.kind === "rejected" || target.kind === "alias") {
        failures.push(
          `/${entry.name}: aliasOf "${entry.aliasOf}" is not a live command` +
            " - point aliasOf at a live command in the registry",
        );
      }
      continue;
    }
    if (entry.bar === undefined) {
      failures.push(
        `/${entry.name}: a ${entry.kind} entry must record all four bar verdicts` +
          " - record b1, b2, b3, and b4 per site/docs/build/command-bar.md",
      );
      continue;
    }
    const failed = BAR_KEYS.filter((key) => entry.bar?.[key] === false);
    if (entry.kind === "command" && failed.length > 0) {
      failures.push(
        `/${entry.name}: kind "command" but ${failed.join(", ")} recorded false` +
          ` - route it per site/docs/build/command-bar.md, or record it as scheduled with an expiry`,
      );
    }
    if (entry.kind === "scheduled") {
      if (failed.length === 0) {
        failures.push(`/${entry.name}: scheduled but clears the bar - it is a command`);
      }
      if (entry.expires === undefined || entry.instead === undefined) {
        failures.push(
          `/${entry.name}: a scheduled entry needs both "instead" and "expires"` +
            " - set both fields so the retirement stays scheduled",
        );
      }
    }
  }

  for (const [name, owner] of found.commands) {
    if (!byName.has(name)) {
      failures.push(
        `/${name}: registered in ${owner} with no entry in ${REGISTRY}` +
          ` - answer the bar in site/docs/build/command-bar.md and record the verdict`,
      );
    }
  }

  const toolByName = new Map(registry.tools.map((tool) => [tool.name, tool]));
  const domains = new Map<string, string[]>();
  for (const tool of registry.tools) {
    const owners = domains.get(tool.domain) ?? [];
    owners.push(tool.name);
    domains.set(tool.domain, owners);
    if (tool.dynamic) continue;
    if (!found.tools.has(tool.name)) {
      failures.push(
        `tool ${tool.name}: in the registry but nothing registers it - register the tool or delete the registry entry`,
      );
    }
  }
  for (const [domain, names] of domains) {
    if (names.length > 1) {
      failures.push(
        `domain "${domain}" registers ${names.length} model-facing tools (${names.join(", ")})` +
          " - only one is allowed - merge them into one tool with a discriminated op, or move the extras to another domain",
      );
    }
  }
  for (const [name, owner] of found.tools) {
    if (!toolByName.has(name)) {
      failures.push(
        `tool ${name}: registered in ${owner} with no entry in ${REGISTRY}` +
          " - record the tool in the registry with its surface and domain",
      );
    }
  }
  const foundDynamicSurfaces = new Set(found.dynamicTools);
  const declaredDynamicSurfaces = new Set(
    registry.tools.filter((tool) => tool.dynamic).map((tool) => tool.surface),
  );
  for (const surface of foundDynamicSurfaces) {
    if (!declaredDynamicSurfaces.has(surface)) {
      failures.push(
        `${surface}: registerTool names a computed tool but that surface has no dynamic registry entry` +
          " - add a dynamic entry for that surface in the registry",
      );
    }
  }
  for (const tool of registry.tools.filter((entry) => entry.dynamic)) {
    if (!foundDynamicSurfaces.has(tool.surface)) {
      failures.push(
        `tool ${tool.name}: declared dynamic in ${tool.surface} but that surface has no computed registerTool site` +
          " - add the computed registerTool site or drop the dynamic declaration",
      );
    }
  }

  const counted = registry.commands.filter(
    (entry) => (entry.kind === "command" || entry.kind === "scheduled") && entry.optional !== true,
  ).length;
  const optionalCounted = registry.commands.filter(
    (entry) => (entry.kind === "command" || entry.kind === "scheduled") && entry.optional === true,
  ).length;
  const shippedToolNames = new Set(schemaMeasurement.coreToolNames);
  for (const tool of registry.tools) {
    if (tool.optional !== true && tool.dynamic !== true) shippedToolNames.add(tool.name);
  }
  const toolCounted = shippedToolNames.size;
  const optionalToolCounted = registry.tools.filter((tool) => tool.optional === true).length;

  if (counted > registry.budget.max) {
    failures.push(
      `command count ${counted} exceeds the budget of ${registry.budget.max}` +
        ` - append a budget.raises entry saying why the palette should grow, or do not grow it`,
    );
  }
  const last = registry.budget.raises.at(-1);
  if (last !== undefined && last.max !== registry.budget.max) {
    failures.push(
      `budget.max is ${registry.budget.max} but the last raise recorded ${last.max}` +
        ` - the log is how growth stays visible, so it has to match`,
    );
  }
  const unused = registry.budget.max - counted;
  if (unused > registry.budget.maxUnused) {
    failures.push(
      `command advisory debt grew to ${unused} unused slot(s), above the recorded ${registry.budget.maxUnused}` +
        " - lower the command budget or fill an existing slot",
    );
  }
  if (unused > 0) {
    warnings.push(
      `budget has ${unused} unused slot(s) - a ceiling above the real count is a ceiling nobody feels`,
    );
  }

  if (toolCounted > registry.budget.tools.max) {
    failures.push(
      `shipped tool count ${toolCounted} exceeds the budget of ${registry.budget.tools.max}` +
        ` - append a budget.tools.raises entry saying why the schema should grow, or do not grow it`,
    );
  }
  if (schemaMeasurement.totalBytes > registry.budget.tools.maxBytes) {
    failures.push(
      `core tool schemas use ${schemaMeasurement.totalBytes} bytes, above the budget of ${registry.budget.tools.maxBytes}` +
        ` - append a budget.tools.raises entry with the new byte cost, or shrink the schemas`,
    );
  }
  const lastToolRaise = registry.budget.tools.raises.at(-1);
  if (
    lastToolRaise !== undefined &&
    (lastToolRaise.max !== registry.budget.tools.max ||
      lastToolRaise.maxBytes !== registry.budget.tools.maxBytes)
  ) {
    failures.push(
      `budget.tools is ${registry.budget.tools.max} tools/${registry.budget.tools.maxBytes} bytes` +
        ` but the last raise recorded ${lastToolRaise.max} tools/${lastToolRaise.maxBytes} bytes` +
        ` - the append-only log must match both live ceilings`,
    );
  }
  const unusedTools = registry.budget.tools.max - toolCounted;
  if (unusedTools > 0) {
    warnings.push(
      `tool budget has ${unusedTools} unused slot(s) - a ceiling above the real count is a ceiling nobody feels`,
    );
  }
  const unusedSchemaBytes = registry.budget.tools.maxBytes - schemaMeasurement.totalBytes;
  if (unusedSchemaBytes > 0) {
    warnings.push(
      `core tool schema budget has ${unusedSchemaBytes} unused byte(s) - lower the ceiling after a schema shrinks`,
    );
  }

  return {
    failures,
    warnings,
    counted,
    optionalCounted,
    toolCounted,
    optionalToolCounted,
    coreSchemaBytes: schemaMeasurement.totalBytes,
  };
}

export function loadRegistry(root: string): Registry {
  return parseRegistry(readFileSync(join(root, REGISTRY), "utf8"));
}

function main(): void {
  const registry = loadRegistry(ROOT);
  const found = discover(ROOT);
  const schemaMeasurement = measureCoreToolSchemas(ROOT);
  const {
    failures,
    warnings,
    counted,
    optionalCounted,
    toolCounted,
    optionalToolCounted,
    coreSchemaBytes,
  } = reconcile(registry, found, schemaMeasurement);

  for (const warning of warnings) console.error(`    WARN ${warning}`);
  if (failures.length > 0) {
    console.error(`\ncommands: ${failures.length} problem(s)\n`);
    for (const failure of failures) console.error(`    ${failure}`);
    console.error(`\n  The bar is site/docs/build/command-bar.md; the roster is ${REGISTRY}.\n`);
    process.exit(1);
  }
  console.log(
    `commands: ok - ${counted}/${registry.budget.max} counted, ` +
      `${registry.commands.filter((entry) => entry.kind === "alias").length} aliases, ` +
      `${optionalCounted} behind optional extensions; ` +
      `${toolCounted}/${registry.budget.tools.max} shipped tools, ` +
      `${optionalToolCounted} optional tools, ` +
      `${coreSchemaBytes}/${registry.budget.tools.maxBytes} core schema bytes ` +
      `(${schemaMeasurement.schemas.map((schema) => `${schema.name}:${schema.bytes}`).join(", ")})`,
  );
}

if (import.meta.main) {
  main();
}
