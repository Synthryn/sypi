import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

export class PinRefusal extends Error {
  constructor(kind, message, fix) {
    super(message);
    this.kind = kind;
    this.fix = fix;
  }
}

/** Characters one string of a tool's arguments or result can hold; a longer one is never delivered. */
const WIRE_STRING = { inputSchema: 16_384, outputSchema: 65_000 };

/** Every string limit a manifest's tools declare above what a host frame carries, one line each. */
export function unsendableStrings(manifest) {
  const found = [];
  const visit = (value, path, limit) => {
    if (value === null || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if (key === "maxLength" && typeof item === "number") {
        if (item > limit) found.push(`${path}.maxLength is ${item}; at most ${limit} fits`);
      } else visit(item, `${path}.${key}`, limit);
    }
  };
  for (const tool of manifest.tools ?? [])
    for (const [schema, limit] of Object.entries(WIRE_STRING))
      visit(tool[schema], `${tool.contributionId}.${schema}`, limit);
  return found;
}

/**
 * Why `plugins/<id>` is not the tree of its pinned commit, or undefined when it is. A commit this
 * clone does not hold, and a git that failed, are not changed sources.
 */
export function pinRefusal(root, id, revision) {
  const run = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
  const failed = ({ status, stderr }) =>
    new PinRefusal("git", "git failed", `git exited with ${status}: ${stderr.trim()}`);
  const held = run("cat-file", "-e", `${revision}^{commit}`);
  if (held.status !== 0) {
    const repository = run("rev-parse", "--git-dir");
    if (repository.status !== 0) return failed(repository);
    return new PinRefusal(
      "history",
      "pinned commit is not in this clone",
      `pin ${revision.slice(0, 9)} is not in this clone; run git fetch --depth=1 origin ${revision}, or clone in full`,
    );
  }
  const diff = run("diff", "--exit-code", revision, "--", `plugins/${id}`);
  if (diff.status !== 0 && diff.status !== 1) return failed(diff);
  const untracked = run("ls-files", "--others", "--exclude-standard", "--", `plugins/${id}`);
  if (untracked.status !== 0) return failed(untracked);
  if (diff.status === 0 && !untracked.stdout.trim()) return undefined;
  return new PinRefusal(
    "source",
    "sources differ from the catalog commit",
    `plugins/${id} changed after ${revision.slice(0, 9)}; commit it, point source at its latest commit and review manifestSha256`,
  );
}

// Packs every entry even after a refusal, so a change to shared code that every bundle inlines is
// reported once. Refusals come back in catalog order whatever order the packs finish in.
export async function packEach(entries, pack, concurrency = 1) {
  const outcomes = Array.from({ length: entries.length });
  let next = 0;
  async function worker() {
    while (next < entries.length) {
      const index = next++;
      const entry = entries[index];
      try {
        await pack(entry);
      } catch (error) {
        outcomes[index] =
          error instanceof PinRefusal
            ? { id: entry.id, kind: error.kind, fix: error.fix }
            : {
                id: entry.id,
                kind: "error",
                fix: error instanceof Error ? error.message : String(error),
              };
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(concurrency, entries.length)) }, worker),
  );
  return outcomes.filter((outcome) => outcome !== undefined);
}

export function report(refusals) {
  return [
    `Catalog verification refused ${refusals.length} package(s):`,
    ...refusals.map(({ id, kind, fix }) => `  ${id}: ${kind}: ${fix}`),
    "After fixing any source or build lines, run: node scripts/catalog.mjs --update",
  ].join("\n");
}

// Names the repository files a fresh bundle inlines that changed since the commit that recorded
// the pinned digest; the pinned archive was packed from that tree.
export function archiveDrift(root, cwd, bundles, artifactSha256) {
  const drift = inlinedDrift(
    root,
    cwd,
    bundles.map((bundle) => readFileSync(bundle, "utf8")),
    artifactSha256,
  );
  if (!drift.pinned) return "pinned digest not found in catalog history; repack";
  if (drift.changed === undefined)
    return `could not diff inlined sources against ${drift.pinned}; repack`;
  return drift.changed.length
    ? `inlined ${drift.changed.join(", ")} changed since ${drift.pinned}; repack`
    : `no inlined source changed since ${drift.pinned}; check dependency and toolchain versions, then repack`;
}

// The repository files inlined in `texts` (bundle sources) that differ from the commit that last
// added `artifactSha256` to the catalog. `changed` is undefined when the diff fails.
export function inlinedDrift(root, cwd, texts, artifactSha256) {
  const pinned = pinCommits(root).get(artifactSha256);
  if (!pinned) return { pinned: undefined, changed: undefined };
  const changedSincePin = changedSince(root, pinned);
  if (!changedSincePin) return { pinned, changed: undefined };
  const changed = new Set();
  for (const text of texts)
    // esbuild heads each inlined module with `// <path>` relative to the package directory.
    for (const match of text.matchAll(/^\/\/ (\S+\.[a-z]+)$/gmu)) {
      const path = relative(root, resolve(cwd, match[1]));
      if (changedSincePin.has(path)) changed.add(path);
    }
  return {
    pinned,
    changed: [...changed].toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0)),
  };
}

// One history pass maps each catalog digest to the newest commit that added it, so checking every
// package costs one git log instead of one search each.
const pins = new Map();
function pinCommits(root) {
  let commits = pins.get(root);
  if (commits) return commits;
  commits = new Map();
  pins.set(root, commits);
  const log = git(root, ["log", "--format=@%h", "-p", "-U0", "--", "catalog/packages.json"]);
  let commit;
  for (const line of log?.split("\n") ?? []) {
    if (line.startsWith("@") && !line.startsWith("@@")) commit = line.slice(1);
    else if (line.startsWith("+") && !line.startsWith("+++"))
      for (const [digest] of line.matchAll(/sha256:[0-9a-f]+/gu))
        if (!commits.has(digest)) commits.set(digest, commit);
  }
  return commits;
}

const changes = new Map();
// Without --no-renames a moved file is listed only under its new name, hiding the inlined path.
function changedSince(root, commit) {
  const key = `${root}\0${commit}`;
  if (!changes.has(key)) {
    const names = git(root, ["diff", "--name-only", "--no-renames", commit]);
    changes.set(key, names === undefined ? undefined : new Set(names.split("\n").filter(Boolean)));
  }
  return changes.get(key);
}

function git(root, args) {
  // The catalog history patch outgrows the default 1 MiB buffer, which would hide every pin.
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 30 });
  return result.status === 0 ? result.stdout.trim() : undefined;
}
