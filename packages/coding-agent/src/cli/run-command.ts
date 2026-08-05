/**
 * Explicit, non-interactive contract for `sypi run`.
 *
 * Root positional invocations intentionally stay on the legacy route. This
 * parser only owns an invocation whose first token is `run`.
 */

export interface RunCommand {
  args: string[];
  cwd?: string;
}

export type RunCommandResolution =
  | { kind: "not-run" }
  | { kind: "help" }
  | { kind: "success"; command: RunCommand }
  | { kind: "error"; message: string };

const VALUE_OPTIONS = new Set([
  "--prompt",
  "--cwd",
  "--file",
  "--model",
  "--tool",
  "--session-id",
  "--mode",
]);
const SINGLE_VALUE_OPTIONS = new Set(["--prompt", "--cwd", "--model", "--session-id", "--mode"]);

function optionValue(
  args: readonly string[],
  index: number,
): { value: string; nextIndex: number } | undefined {
  const value = args[index + 1];
  if (value === undefined || value.length === 0 || value === "--" || value.startsWith("--"))
    return undefined;
  return { value, nextIndex: index + 1 };
}

function splitOption(arg: string): { option: string; value?: string } {
  const equals = arg.indexOf("=");
  return equals < 0
    ? { option: arg }
    : { option: arg.slice(0, equals), value: arg.slice(equals + 1) };
}

function isValidSessionId(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/u.test(value);
}

/**
 * Normalize `sypi run` into the existing print runtime without making root
 * positional prompts part of this stricter command surface.
 */
export function resolveRunCommand(args: readonly string[]): RunCommandResolution {
  if (args[0] !== "run") return { kind: "not-run" };
  const runArgs = args.slice(1);
  if (runArgs.includes("--help") || runArgs.includes("-h")) return { kind: "help" };

  const values = new Map<string, string[]>();
  for (let index = 0; index < runArgs.length; index++) {
    const token = runArgs[index];
    if (token === undefined) continue;
    const { option, value: inlineValue } = splitOption(token);
    if (!VALUE_OPTIONS.has(option)) {
      return { kind: "error", message: `run only accepts named options; received "${token}"` };
    }
    const read =
      inlineValue === undefined
        ? optionValue(runArgs, index)
        : { value: inlineValue, nextIndex: index };
    if (read === undefined || read.value.length === 0) {
      return { kind: "error", message: `${option} requires a value` };
    }
    if (SINGLE_VALUE_OPTIONS.has(option) && values.has(option)) {
      return { kind: "error", message: `${option} may only be provided once` };
    }
    values.set(option, [...(values.get(option) ?? []), read.value]);
    index = read.nextIndex;
  }

  const prompt = values.get("--prompt")?.[0];
  if (prompt === undefined) return { kind: "error", message: "run requires --prompt <text>" };
  const mode = values.get("--mode")?.[0] ?? "text";
  if (mode !== "text" && mode !== "json") {
    return { kind: "error", message: `--mode must be one of text, json; received "${mode}"` };
  }
  const session = values.get("--session-id")?.[0];
  if (session !== undefined && !isValidSessionId(session)) {
    return {
      kind: "error",
      message: `--session-id must be a stable session id; received "${session}"`,
    };
  }

  const normalized = ["--print", "--mode", mode];
  if (session === undefined) {
    normalized.push("--no-session");
  } else {
    normalized.push("--session-id", session);
  }
  const model = values.get("--model")?.[0];
  if (model !== undefined) normalized.push("--model", model);
  const tools = values.get("--tool");
  if (tools !== undefined) normalized.push("--tools", tools.join(","));
  for (const file of values.get("--file") ?? []) normalized.push(`@${file}`);
  normalized.push("--", prompt);

  const cwd = values.get("--cwd")?.[0];
  return {
    kind: "success",
    command: { args: normalized, ...(cwd === undefined ? {} : { cwd }) },
  };
}
