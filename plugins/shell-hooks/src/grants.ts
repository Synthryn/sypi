import { readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * The digests the person approved, kept in the package's own data folder. Settings are a file
 * anyone can paste into, so nothing written there can allow a command to run.
 */
export class Grants {
  constructor(private readonly file: string) {}

  has(digest: string): boolean {
    return this.all().includes(digest);
  }

  set(digest: string, on: boolean) {
    const rest = this.all().filter((item) => item !== digest);
    writeFileSync(`${this.file}.tmp`, JSON.stringify(on ? [...rest, digest] : rest), {
      mode: 0o600,
    });
    renameSync(`${this.file}.tmp`, this.file);
  }

  /** A missing or damaged file grants nothing. */
  private all(): string[] {
    try {
      const stored: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      return Array.isArray(stored) ? stored.filter((item) => typeof item === "string") : [];
    } catch {
      return [];
    }
  }
}
