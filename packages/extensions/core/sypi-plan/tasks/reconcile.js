/** Deterministic git reconciliation for file-backed task boards. */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseTask } from "./frontmatter.js";
import { compareIds, idKey } from "./task-id.js";
/** Run git, returning stdout; unavailable history becomes no result. */
function tryGit(root, args) {
  try {
    return execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
}
/** Every prefix-agnostic `PREFIX-NUMBER` token in text. */
const ID_IN_TEXT = /\b[A-Za-z][A-Za-z0-9]*-\d+\b/g;
const TASK_FILE = /^[A-Za-z][A-Za-z0-9]*-\d+\.md$/;
/** Open tasks whose id appears in a commit subject; empty outside git history. */
function staleFromLog(store, open) {
  const log = tryGit(store.root, ["log", "--format=%s"]);
  if (log === undefined) return [];
  const openByKey = new Map();
  for (const doc of open) {
    const key = idKey(doc.meta.id);
    if (key !== undefined) openByKey.set(key, doc);
  }
  const flags = new Map();
  for (const subject of log.split("\n")) {
    for (const token of subject.match(ID_IN_TEXT) ?? []) {
      const key = idKey(token);
      if (key === undefined || flags.has(key)) continue;
      const doc = openByKey.get(key);
      if (doc !== undefined) flags.set(key, { id: doc.meta.id, status: doc.meta.status, subject });
    }
  }
  return [...flags.values()].toSorted((a, b) => compareIds(a.id, b.id));
}
/** Tasks whose on-disk status differs from committed copy at HEAD. */
function divergentFromHead(store) {
  if (!existsSync(store.tasksDir)) return [];
  const flags = [];
  for (const name of readdirSync(store.tasksDir)) {
    if (!TASK_FILE.test(name)) continue;
    let working;
    try {
      working = parseTask(readFileSync(join(store.tasksDir, name), "utf8"));
    } catch {
      continue;
    }
    const rel = relative(store.root, join(store.tasksDir, name));
    const committedText = tryGit(store.root, ["show", `HEAD:./${rel}`]);
    if (committedText === undefined) continue;
    let committed;
    try {
      committed = parseTask(committedText);
    } catch {
      continue;
    }
    if (working.meta.status !== committed.meta.status) {
      flags.push({
        id: working.meta.id,
        status: working.meta.status,
        committed: committed.meta.status,
      });
    }
  }
  return flags.toSorted((a, b) => compareIds(a.id, b.id));
}
/** Reconcile provided open tasks against git ground truth. */
export function reconcileStore(store, open) {
  return {
    stale: staleFromLog(store, open),
    divergent: store.mode === "interop" ? divergentFromHead(store) : [],
  };
}
