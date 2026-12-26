import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const FILE = "startup-notices";

/** Something the runtime repaired while starting, kept until a client has shown it. */
export function addStartupNotice(stateDirectory: string, text: string): void {
  process.stderr.write(`sypi: ${text}\n`);
  appendFileSync(join(stateDirectory, FILE), `${text.replaceAll("\n", " ")}\n`, { mode: 0o600 });
}

/** The waiting notices, each returned once. */
export function takeStartupNotices(stateDirectory: string): readonly string[] {
  const file = join(stateDirectory, FILE);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  rmSync(file, { force: true });
  return text.split("\n").filter(Boolean);
}
