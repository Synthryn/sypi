import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SEGMENTS, type SegmentId } from "./config.ts";

/** The segments a preset turned on; kept in the package's data folder, and cleared to fall back to the package settings. */
export class Enabled {
  private value: readonly SegmentId[] | undefined;
  private loaded = false;
  constructor(private readonly directory: string) {}

  private get file() {
    return join(this.directory, "segments.json");
  }
  get(): readonly SegmentId[] | undefined {
    if (!this.loaded) {
      this.loaded = true;
      try {
        const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
        if (Array.isArray(parsed))
          this.value = parsed.filter((id): id is SegmentId =>
            (SEGMENTS as readonly unknown[]).includes(id),
          );
      } catch {
        // No file yet: the package settings decide.
      }
    }
    return this.value;
  }
  set(value: readonly SegmentId[] | undefined) {
    this.loaded = true;
    this.value = value;
    mkdirSync(this.directory, { recursive: true });
    writeFileSync(this.file, JSON.stringify(value ?? null));
  }
}
