import { Refusal } from "./cli.ts";
import { ACTIONS } from "./config.ts";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Counts } from "./review.ts";

/** What a saved plan was made for; `tf.apply` runs it only there. */
export interface Saved {
  readonly digest: string;
  readonly dir: string;
  readonly workspace: string;
  readonly tool: string;
  readonly createdAt: number;
  readonly counts: Counts;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isCounts = (value: unknown) =>
  isRecord(value) && ACTIONS.every((action) => Number.isFinite(value[action]));
const isSaved = (value: unknown): value is Saved =>
  isRecord(value) &&
  ["digest", "dir", "workspace", "tool"].every((key) => typeof value[key] === "string") &&
  Number.isFinite(value["createdAt"]) &&
  isCounts(value["counts"]);

const DIGEST = /^[0-9a-f]{32}$/u;
export const isDigest = (value: unknown): value is string =>
  typeof value === "string" && DIGEST.test(value);

/**
 * The plan files Terraform wrote with `-out`, kept in the package's private folder under the digest of
 * their bytes, the directory and the workspace. An apply names the digest, so it can only run a plan
 * that was shown, for the place it was made for, byte for byte.
 */
export class Plans {
  private readonly folder: string;
  constructor(
    dataDirectory: string,
    private readonly now: () => number = Date.now,
  ) {
    this.folder = join(dataDirectory, "plans");
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
  }

  /** A fresh path for Terraform to write a plan to. */
  scratch(): string {
    return join(this.folder, `new-${randomUUID()}.tfplan`);
  }

  file(digest: string): string {
    return join(this.folder, `${digest}.tfplan`);
  }

  private static digestOf(dir: string, workspace: string, bytes: Buffer): string {
    return (
      createHash("sha256")
        .update(`${dir}\n${workspace}\n`)
        .update(bytes)
        .digest("hex")
        // 32 hex characters: a longer run is masked as a credential in tool results.
        .slice(0, 32)
    );
  }

  /** Files the scratch plan under its digest and records what it was made for; keeps the newest `keep` plans. */
  save(scratch: string, made: Omit<Saved, "digest" | "createdAt">, keep: number): Saved {
    const digest = Plans.digestOf(made.dir, made.workspace, readFileSync(scratch));
    const saved: Saved = { ...made, digest, createdAt: this.now() };
    renameSync(scratch, this.file(digest));
    writeFileSync(join(this.folder, `${digest}.json`), JSON.stringify(saved), { mode: 0o600 });
    this.prune(keep);
    return saved;
  }

  /** The saved plan for a digest, or why there is none (unknown, changed on disk, or too old). */
  load(digest: string, maxAgeMs: number): Saved {
    let record: unknown;
    let bytes: Buffer;
    try {
      record = JSON.parse(readFileSync(join(this.folder, `${digest}.json`), "utf8"));
      bytes = readFileSync(this.file(digest));
    } catch {
      throw new Refusal(
        "There is no saved plan with that digest (it was never made, was applied already, or was pruned): run tf.plan again.",
      );
    }
    if (!isSaved(record)) throw new Refusal("The saved plan record is damaged: run tf.plan again.");
    const saved = record;
    if (saved.digest !== digest || Plans.digestOf(saved.dir, saved.workspace, bytes) !== digest)
      throw new Refusal("The saved plan file changed since it was made: run tf.plan again.");
    if (this.now() - saved.createdAt > maxAgeMs)
      throw new Refusal("That plan is older than planMaxAgeMinutes allows: run tf.plan again.");
    return saved;
  }

  drop(digest: string): void {
    rmSync(this.file(digest), { force: true });
    rmSync(join(this.folder, `${digest}.json`), { force: true });
  }

  /** Deletes abandoned scratch files (an hour old) and all but the newest `keep` plans. */
  prune(keep: number): void {
    const entries = readdirSync(this.folder);
    for (const name of entries)
      if (
        name.startsWith("new-") &&
        this.now() - statSync(join(this.folder, name)).mtimeMs > 3_600_000
      )
        rmSync(join(this.folder, name), { force: true });
    const plans = entries
      .filter((name) => name.endsWith(".tfplan") && !name.startsWith("new-"))
      .map((name) => ({ name, at: statSync(join(this.folder, name)).mtimeMs }))
      .toSorted((a, b) => b.at - a.at || a.name.localeCompare(b.name));
    for (const { name } of plans.slice(keep)) this.drop(name.slice(0, -".tfplan".length));
  }
}
