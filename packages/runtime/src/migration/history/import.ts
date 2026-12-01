import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { parseClaudeCode } from "./claude-code.ts";
import { parseCodex } from "./codex.ts";
import {
  HISTORY_LIMITS,
  sha256Hex,
  isRecord,
  type HistoryProduct,
  type ImportedSession,
} from "./model.ts";
import { parseOpenCode } from "./opencode.ts";
import { parsePiSession } from "./pi.ts";
import type { ImportedHistoryStore, ImportProvenance, PersistOutcome } from "./store.ts";

export const HISTORY_PRODUCTS: readonly HistoryProduct[] = [
  "claude-code",
  "codex",
  "pi",
  "oh-my-pi",
  "opencode",
];

/** Read one regular file without following links, under the source size cap. */
async function readBounded(path: string, budget: { remaining: number }): Promise<Buffer> {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink())
    throw new Error(`Not a regular file: ${basename(path)}`);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size > budget.remaining)
      throw new Error("History source exceeds the size limit");
    const bytes = await handle.readFile();
    if (bytes.byteLength > budget.remaining)
      throw new Error("History source exceeds the size limit");
    budget.remaining -= bytes.byteLength;
    return bytes;
  } finally {
    await handle.close();
  }
}

async function jsonFiles(directory: string, limit: number): Promise<string[]> {
  let names: string[];
  try {
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return [];
    names = await readdir(directory);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .toSorted()
    .slice(0, limit);
}

async function readOpenCode(path: string, budget: { remaining: number }) {
  const hashes: string[] = [];
  const read = async (file: string): Promise<unknown> => {
    const bytes = await readBounded(file, budget);
    hashes.push(`${basename(file)}:${sha256Hex(bytes)}`);
    return JSON.parse(bytes.toString("utf8"));
  };
  const session = await read(path);
  const id = isRecord(session) && typeof session["id"] === "string" ? session["id"] : undefined;
  if (!id || !/^[\w-]{1,128}$/u.test(id)) throw new Error("OpenCode session file has no usable id");
  const storage = dirname(dirname(dirname(path)));
  const messages: { info: unknown; parts: unknown[] }[] = [];
  for (const name of await jsonFiles(join(storage, "message", id), 20_000)) {
    const info = await read(join(storage, "message", id, name));
    const messageId = isRecord(info) && typeof info["id"] === "string" ? info["id"] : undefined;
    if (!messageId || !/^[\w-]{1,128}$/u.test(messageId)) continue;
    const parts: unknown[] = [];
    for (const partName of await jsonFiles(join(storage, "part", messageId), 5_000))
      parts.push(await read(join(storage, "part", messageId, partName)));
    messages.push({ info, parts });
  }
  return { session, messages, sha256: sha256Hex(hashes.join("\n")) };
}

interface ImportOutcome {
  readonly status: PersistOutcome["status"];
  readonly provenance: ImportProvenance;
}

/**
 * Import one session from `path` (a session file; for OpenCode its `session/<project>/<id>.json`
 * file) into a fresh namespace of `store`. The source is opened read-only and never modified.
 */
export async function importHistory(input: {
  readonly product: HistoryProduct;
  readonly path: string;
  readonly store: ImportedHistoryStore;
  readonly now?: () => Date;
  /** Binds the import to a profile, so that profile alone can read it through `@history`. */
  readonly profileId?: string;
}): Promise<ImportOutcome> {
  if (!HISTORY_PRODUCTS.includes(input.product)) throw new Error("Unknown history product");
  const budget = { remaining: HISTORY_LIMITS.sourceBytes };
  let session: ImportedSession;
  let sha256: string;
  let bytes: number;
  if (input.product === "opencode") {
    if (!input.path.endsWith(".json"))
      throw new Error(
        "OpenCode import reads the JSON storage session file; SQLite storage is not supported",
      );
    const source = await readOpenCode(input.path, budget);
    session = parseOpenCode(source);
    sha256 = source.sha256;
    bytes = HISTORY_LIMITS.sourceBytes - budget.remaining;
  } else {
    const raw = await readBounded(input.path, budget);
    const text = raw.toString("utf8");
    session =
      input.product === "claude-code"
        ? parseClaudeCode(text)
        : input.product === "codex"
          ? parseCodex(text)
          : parsePiSession(text, input.product);
    sha256 = sha256Hex(raw);
    bytes = raw.byteLength;
  }
  if (session.nodes.length === 0) throw new Error("No importable conversation records were found");
  const outcome = await input.store.persist(
    session,
    { displayName: basename(input.path).slice(0, 256), bytes, sha256 },
    input.now,
    input.profileId,
  );
  return { status: outcome.status, provenance: outcome.provenance };
}
