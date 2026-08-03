import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import { join } from "node:path";
import { getAgentDir } from "../config.ts";

const STATE_DOMAIN = /^[a-z][a-z0-9-]*$/u;

function assertStateDomain(domain: string): void {
  if (!STATE_DOMAIN.test(domain)) {
    throw new Error("extension state domain must contain lowercase letters, digits, or hyphens");
  }
}

/** Lazily create product state root with owner-only directory permissions. */
export function productStateDir(): string {
  const directory = getAgentDir();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  return directory;
}

/** Stable directory key for state scoped to one absolute project path. */
export function projectStateKey(cwd: string): string {
  const absolutePath = resolve(cwd);
  const hash = createHash("sha256").update(absolutePath).digest("hex").slice(0, 8);
  const name = basename(absolutePath).replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${name}-${hash}`;
}

/** Lazily create a per-project extension state directory below product state. */
export function projectStateDir(domain: string, cwd: string): string {
  assertStateDomain(domain);
  const directory = join(productStateDir(), domain, projectStateKey(cwd));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  return directory;
}

/** Lazily create one extension's global state collection below product state. */
export function extensionStateDir(domain: string): string {
  assertStateDomain(domain);
  const directory = join(productStateDir(), domain);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  return directory;
}
