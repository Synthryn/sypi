import { parse, TomlError } from "smol-toml";

export type TomlResult =
  | { readonly ok: true; readonly table: Record<string, unknown> }
  | { readonly ok: false; readonly line: number; readonly message: string };

export function parseToml(text: string): TomlResult {
  try {
    return { ok: true, table: parse(text) };
  } catch (error) {
    if (error instanceof TomlError) {
      return {
        ok: false,
        line: error.line,
        message: error.message.split("\n")[0] ?? "invalid TOML",
      };
    }
    return { ok: false, line: 1, message: error instanceof Error ? error.message : String(error) };
  }
}

const KEY_LINE = /^\s*([A-Za-z0-9_.-]+)\s*=/u;
const TABLE_LINE = /^\s*\[\s*([A-Za-z0-9_.-]+)\s*\]/u;

/**
 * 1-based line where `table.key` is defined in `text` (the key itself, a dotted key that starts
 * with it, or a `[table.key...]` header), so errors can point at it. Quoted keys are not located.
 */
export function locateKey(text: string, table: string, key: string): number | undefined {
  const wanted = key === "" ? table : `${table}.${key}`;
  const within = (path: string): boolean => path === wanted || path.startsWith(`${wanted}.`);
  let current = "";
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const header = TABLE_LINE.exec(line);
    if (header?.[1] !== undefined && !line.trimStart().startsWith("[[")) {
      current = header[1];
      if (within(current)) return index + 1;
      continue;
    }
    const entry = KEY_LINE.exec(line);
    if (entry?.[1] !== undefined && within(current === "" ? entry[1] : `${current}.${entry[1]}`)) {
      return index + 1;
    }
  }
  return undefined;
}
