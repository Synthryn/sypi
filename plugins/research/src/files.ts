import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Saved } from "./panel.ts";

const folder = (data: string) => join(data, "reports");

/** Writes the report into the data folder (never over an earlier one) and returns its path. */
export function saveReport(data: string, name: string, markdown: string): string {
  mkdirSync(folder(data), { recursive: true, mode: 0o700 });
  const base = name.replace(/\.md$/u, "");
  for (let attempt = 0; ; attempt++) {
    const path = join(folder(data), attempt === 0 ? name : `${base}-${attempt + 1}.md`);
    try {
      writeFileSync(path, markdown, { flag: "wx", mode: 0o600 });
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt > 99) throw error;
    }
  }
}

/** The newest saved reports, newest first. */
export function listReports(data: string, limit: number): Saved[] {
  if (limit === 0) return [];
  try {
    return readdirSync(folder(data))
      .filter((name) => name.endsWith(".md"))
      .map((name) => ({
        name,
        path: join(folder(data), name),
        at: statSync(join(folder(data), name)).mtimeMs,
      }))
      .toSorted((a, b) => b.at - a.at || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
      .slice(0, limit)
      .map(({ name, path }) => ({ name, path }));
  } catch {
    return [];
  }
}
