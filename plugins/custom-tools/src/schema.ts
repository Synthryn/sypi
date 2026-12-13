/** A drop-in tool: one command and a flat schema of the arguments the model may give it. */
export interface Property {
  readonly type: "string" | "integer" | "number" | "boolean";
  readonly description?: string;
  readonly enum?: readonly (string | number | boolean)[];
  readonly maxLength?: number;
  /** A string value may start with `-` when it fills a whole argv element (it could then act as an option). */
  readonly allowOptions?: boolean;
}
export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly inputSchema: Readonly<Record<string, Property>>;
  readonly required: readonly string[];
  readonly timeoutSeconds: number;
}

export const MAX_FILE_BYTES = 8 * 1024;
/**
 * The host ends a nested call 120 s after it is admitted, and the person's approval of the command
 * waits inside that budget. Half is left for the approval, so a command may run for 60 s at most.
 */
export const MAX_TIMEOUT_SECONDS = 60;
export const DEFAULT_TIMEOUT_SECONDS = 30;
export const MAX_REQUIRED = 64;
const MAX_DESCRIPTION = 512;
const DEFAULT_MAX_LENGTH = 4096;
const NAME = /^[a-z][a-z0-9_-]{0,63}$/u;
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/gu;
const TYPES = new Set(["string", "integer", "number", "boolean"]);

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max && !value.includes("\0");
const matches = (value: unknown, type: string) =>
  type === "string"
    ? typeof value === "string"
    : type === "boolean"
      ? typeof value === "boolean"
      : type === "integer"
        ? Number.isSafeInteger(value)
        : typeof value === "number" && Number.isFinite(value);

function parseProperty(name: string, value: unknown): Property {
  if (!record(value) || typeof value["type"] !== "string" || !TYPES.has(value["type"]))
    throw new Error(`property ${name}: type must be string, integer, number or boolean`);
  const type = value["type"] as Property["type"];
  const list = value["enum"];
  if (
    list !== undefined &&
    (!Array.isArray(list) ||
      list.length === 0 ||
      list.length > 64 ||
      !list.every(
        (entry) => matches(entry, type) && (typeof entry !== "string" || !entry.includes("\0")),
      ))
  )
    throw new Error(`property ${name}: enum must list 1 to 64 values of the property's type`);
  const max = value["maxLength"];
  if (max !== undefined && (type !== "string" || !Number.isSafeInteger(max) || (max as number) < 1))
    throw new Error(`property ${name}: maxLength is a positive integer on a string`);
  const options = value["allowOptions"];
  if (options !== undefined && (type !== "string" || typeof options !== "boolean"))
    throw new Error(`property ${name}: allowOptions is true or false on a string`);
  const description = value["description"];
  return {
    type,
    ...(typeof description === "string" ? { description: description.slice(0, 256) } : {}),
    ...(list === undefined ? {} : { enum: list as readonly (string | number | boolean)[] }),
    ...(max === undefined ? {} : { maxLength: max as number }),
    ...(options === true ? { allowOptions: true } : {}),
  };
}

/** Reads one definition file's JSON; throws a one-line reason when it is not a valid definition. */
export function parseDefinition(source: unknown): ToolDefinition {
  if (!record(source)) throw new Error("the file must hold one JSON object");
  const { name, description, command, args, inputSchema, required, timeoutSeconds } = source;
  if (typeof name !== "string" || !NAME.test(name))
    throw new Error("name must be lowercase letters, digits, - and _, starting with a letter");
  if (!text(description, 100_000)) throw new Error("description is required");
  if (!text(command, 1024)) throw new Error("command must be a non-empty string");
  const argv = args ?? [];
  if (
    !Array.isArray(argv) ||
    argv.length > 64 ||
    !argv.every((arg) => typeof arg === "string" && arg.length <= 1024 && !arg.includes("\0"))
  )
    throw new Error("args must be a list of up to 64 strings");
  if (inputSchema !== undefined && !record(inputSchema))
    throw new Error("inputSchema must be an object of properties");
  const properties: Record<string, Property> = {};
  for (const [key, value] of Object.entries(inputSchema ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) || key.length > 64)
      throw new Error(`property name ${JSON.stringify(key.slice(0, 40))} is not an identifier`);
    properties[key] = parseProperty(key, value);
  }
  if (
    required !== undefined &&
    (!Array.isArray(required) ||
      required.length > MAX_REQUIRED ||
      !required.every((key) => typeof key === "string" && Object.hasOwn(properties, key)))
  )
    throw new Error(`required must list up to ${MAX_REQUIRED} declared properties`);
  if (
    timeoutSeconds !== undefined &&
    !(Number.isSafeInteger(timeoutSeconds) && (timeoutSeconds as number) >= 1)
  )
    throw new Error("timeoutSeconds must be a positive integer");
  for (const arg of argv as string[])
    for (const [, placeholder] of arg.matchAll(PLACEHOLDER))
      if (!Object.hasOwn(properties, placeholder as string))
        throw new Error(`args use {${placeholder}}, which inputSchema does not declare`);
  return {
    name,
    description: description.slice(0, MAX_DESCRIPTION),
    command,
    args: argv as string[],
    inputSchema: properties,
    required: (required as string[] | undefined) ?? [],
    timeoutSeconds: Math.min(
      (timeoutSeconds as number | undefined) ?? DEFAULT_TIMEOUT_SECONDS,
      MAX_TIMEOUT_SECONDS,
    ),
  };
}

/** The model's arguments, exactly as the schema allows: no unknown keys, no coercion. Returns the reason on refusal. */
export function validateArguments(tool: ToolDefinition, given: unknown): string | undefined {
  if (!record(given)) return "arguments must be an object";
  for (const key of Object.keys(given))
    if (!Object.hasOwn(tool.inputSchema, key))
      return `unknown argument ${JSON.stringify(key.slice(0, 40))}`;
  for (const key of tool.required)
    if (given[key] === undefined) return `missing required argument ${key}`;
  for (const [key, value] of Object.entries(given)) {
    const property = tool.inputSchema[key] as Property;
    if (!matches(value, property.type)) return `argument ${key} must be a ${property.type}`;
    if (property.enum && !property.enum.includes(value as never))
      return `argument ${key} must be one of ${JSON.stringify(property.enum)}`;
    if (typeof value === "string") {
      if (value.includes("\0")) return `argument ${key} contains a NUL character`;
      if (value.length > (property.maxLength ?? DEFAULT_MAX_LENGTH))
        return `argument ${key} is longer than ${property.maxLength ?? DEFAULT_MAX_LENGTH} characters`;
    }
  }
  // A value that is a whole argv element and starts with "-" would be read as an option by the command.
  for (const arg of tool.args) {
    const key = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/u.exec(arg)?.[1];
    const value = key === undefined ? undefined : given[key];
    if (
      key !== undefined &&
      typeof value === "string" &&
      value.startsWith("-") &&
      !tool.inputSchema[key]?.allowOptions
    )
      return `argument ${key} may not start with "-" (it would be read as an option)`;
  }
  return undefined;
}

/**
 * The command's argv: each `{x}` is replaced inside its own element, so a value is never split or
 * reread by a shell. An element naming an argument that was not given is left out.
 */
export function renderArgv(
  tool: ToolDefinition,
  given: Readonly<Record<string, unknown>>,
): string[] {
  return tool.args.flatMap((arg) => {
    let missing = false;
    const rendered = arg.replace(PLACEHOLDER, (_, key: string) => {
      const value = given[key];
      if (value === undefined) missing = true;
      return String(value);
    });
    return missing ? [] : [rendered];
  });
}
