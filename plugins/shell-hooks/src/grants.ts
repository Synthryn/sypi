import { readFileSync, rmSync } from "node:fs";
import type { Host } from "./host.ts";

const KEY = "grants";

interface Stored {
  readonly revision: string | null;
  readonly value: unknown;
}

const digests = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];

/**
 * The digests the person approved. They live in the host's state, which a command sandbox hides:
 * a hook runs with what the plugin's own process may write, so a file of the plugin's could be
 * written by a granted hook to grant another. Settings are a file anyone can paste into, so they
 * cannot hold grants either.
 */
export class Grants {
  private approved: readonly string[] = [];
  private revision: string | null = null;

  constructor(
    private readonly host: Pick<Host, "effect">,
    /** Where grants were kept before; read into the first state written and removed. */
    private readonly legacy: string,
  ) {}

  has(digest: string): boolean {
    return this.approved.includes(digest);
  }

  /** Reads the grants again; call before asking `has`. */
  async load(occurrenceId: string): Promise<void> {
    const stored = await this.read(occurrenceId);
    if (stored.revision !== null) return this.keep(stored);
    // Written even when empty, and before any hook runs: a file made later is never read.
    try {
      await this.write(occurrenceId, this.old());
    } catch (error) {
      // Another call of this process wrote it first.
      const written = await this.read(occurrenceId);
      if (written.revision === null) throw error;
      this.keep(written);
    }
    rmSync(this.legacy, { force: true });
  }

  async set(occurrenceId: string, digest: string, on: boolean): Promise<void> {
    await this.load(occurrenceId);
    const rest = this.approved.filter((item) => item !== digest);
    await this.write(occurrenceId, on ? [...rest, digest] : rest);
  }

  private async read(occurrenceId: string): Promise<Stored> {
    return (await this.host.effect(occurrenceId, {
      kind: "state.read",
      key: KEY,
    })) as unknown as Stored;
  }

  private keep({ revision, value }: Stored) {
    this.revision = revision;
    this.approved = digests(value);
  }

  private async write(occurrenceId: string, approved: readonly string[]) {
    const written = (await this.host.effect(occurrenceId, {
      kind: "state.compare-exchange",
      key: KEY,
      expectedRevision: this.revision,
      value: [...approved],
    })) as unknown as { readonly revision: string };
    this.keep({ revision: written.revision, value: approved });
  }

  /** A missing or damaged file grants nothing. */
  private old(): readonly string[] {
    try {
      return digests(JSON.parse(readFileSync(this.legacy, "utf8")));
    } catch {
      return [];
    }
  }
}
