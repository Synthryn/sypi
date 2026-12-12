import { readFileSync } from "node:fs";
import { join } from "node:path";
import { credentialScope } from "./credentials.ts";
import type { SecretBackend, SecretItem } from "./secret-backends.ts";

/** The credential stores of one state directory: provider accounts, plugin secrets, network, MCP. */
const AREAS = ["", "plugin-secrets", "network", "mcp"] as const;
const MISSING = new Set(["ENOENT", "ENOTDIR"]);

export interface PruneReport {
  /** Labeled items whose auth.json is gone or no longer lists them. */
  readonly orphaned: readonly SecretItem[];
  /** Items saved before SyPi recorded their auth.json; their home cannot be told. */
  readonly unlabeled: readonly SecretItem[];
  /** Items of the given homes, or still listed (or unreadable) where they were saved. */
  readonly kept: number;
  readonly removed: number;
}

/** Every account prefix the stores under these state directories use. */
function homeScopes(stateDirectories: readonly string[]): Set<string> {
  return new Set(
    stateDirectories.flatMap((state) =>
      AREAS.map((area) => credentialScope(join(state, area, "auth", "auth.json"))),
    ),
  );
}

/** `false` when `store` is gone or does not list `account`; `undefined` when it cannot be read. */
function listedBy(store: string, account: string): boolean | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(store, "utf8"));
  } catch (error) {
    const gone = error instanceof Error && "code" in error && MISSING.has(String(error.code));
    return gone ? false : undefined;
  }
  if (typeof value !== "object" || value === null || !("credentials" in value)) return undefined;
  if (!Array.isArray(value.credentials)) return undefined;
  const scope = credentialScope(store);
  return value.credentials.some(
    (record: unknown) =>
      typeof record === "object" &&
      record !== null &&
      "id" in record &&
      "revision" in record &&
      "vault" in record &&
      record.vault === "os" &&
      `${scope}/${String(record.id)}/${String(record.revision)}` === account,
  );
}

/**
 * Sorts every SyPi item of the OS store and, with `apply`, removes the orphaned ones (and the
 * unlabeled ones with `includeUnlabeled`). Items of `stateDirectories` are never touched.
 */
export function pruneCredentials(input: {
  readonly backend: SecretBackend;
  readonly stateDirectories: readonly string[];
  readonly apply: boolean;
  readonly includeUnlabeled: boolean;
}): PruneReport {
  const keep = homeScopes(input.stateDirectories);
  const orphaned: SecretItem[] = [];
  const unlabeled: SecretItem[] = [];
  let kept = 0;
  for (const item of input.backend.list()) {
    if (keep.has(item.account.split("/")[0] ?? "")) kept += 1;
    else if (item.store === undefined) unlabeled.push(item);
    else if (listedBy(item.store, item.account) === false) orphaned.push(item);
    else kept += 1;
  }
  let removed = 0;
  if (input.apply)
    for (const item of input.includeUnlabeled ? [...orphaned, ...unlabeled] : orphaned) {
      input.backend.remove(item.account);
      removed += 1;
    }
  return { orphaned, unlabeled, kept, removed };
}
