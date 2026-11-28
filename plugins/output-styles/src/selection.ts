import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const KEEP = 200;

/** The style each session picked with /style; one small file in the package's data folder. */
export class Selection {
  private readonly file: string;
  private readonly chosen = new Map<string, string>();
  constructor(directory: string) {
    this.file = join(directory, "selection.json");
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as Record<string, unknown>;
      for (const [session, name] of Object.entries(parsed))
        if (typeof name === "string") this.chosen.set(session, name);
    } catch {
      // No file yet, or one that cannot be read: every session starts on the default.
    }
  }

  get(sessionId: string): string | undefined {
    return this.chosen.get(sessionId);
  }

  set(sessionId: string, name: string): void {
    this.chosen.delete(sessionId);
    this.chosen.set(sessionId, name);
    while (this.chosen.size > KEEP) this.chosen.delete(this.chosen.keys().next().value as string);
    mkdirSync(join(this.file, ".."), { recursive: true });
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, JSON.stringify(Object.fromEntries(this.chosen)));
    renameSync(temporary, this.file);
  }
}
