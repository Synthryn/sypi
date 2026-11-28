import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseThemeSpec } from "../../theme/spec.ts";
import type { ThemeSpec } from "../../theme/tokens.ts";

export interface ThemeFile {
  readonly file: string;
  readonly spec: ThemeSpec;
}

/** A theme file's spec, or why it is not one. */
export function readThemeFile(path: string): { spec: ThemeSpec } | { problems: string[] } {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return { problems: [`${path}: ${error instanceof Error ? error.message : String(error)}`] };
  }
  return parseThemeSpec(json);
}

/** Every valid user theme in `directory` with the file it came from; a missing folder has none. */
export function listThemeFiles(directory: string): ThemeFile[] {
  let names: string[];
  try {
    names = readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .toSorted();
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const file = join(directory, name);
    const read = readThemeFile(file);
    return "spec" in read ? [{ file, spec: read.spec }] : [];
  });
}

/** Writes `spec` to `path` through a temporary file, so a reader never sees half a theme. */
export function writeThemeFile(path: string, spec: ThemeSpec): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(spec, null, 2)}\n`);
  renameSync(temporary, path);
}

/** The file holding user theme `id` (whatever it is called), else where a new one goes. */
export function themePath(directory: string, id: string): string {
  return (
    listThemeFiles(directory).find((entry) => entry.spec.id === id)?.file ??
    join(directory, `${id}.json`)
  );
}

export function deleteThemeFile(directory: string, id: string): void {
  for (const entry of listThemeFiles(directory)) {
    if (entry.spec.id === id) rmSync(entry.file, { force: true });
  }
}
