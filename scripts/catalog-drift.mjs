// Catalog verification reports every refused package at once, with the reason and the fix, so a
// change to shared code that every bundle inlines is named once instead of failing one package.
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

// Packs every entry even after a refusal and returns the refusals in catalog order.
export function packEach(entries, pack) {
  const refusals = [];
  for (const entry of entries) {
    try {
      pack(entry);
    } catch (error) {
      refusals.push(
        error instanceof PinRefusal
          ? { id: entry.id, kind: error.kind, fix: error.fix }
          : {
              id: entry.id,
              kind: "error",
              fix: error instanceof Error ? error.message : String(error),
            },
      );
    }
  }
  return refusals;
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
  // -S also lists the commit that later replaced the digest; the pin is the latest one adding it.
  const pinned = git(root, [
    "log",
    "--format=%h",
    `-S${artifactSha256}`,
    "--",
    "catalog/packages.json",
  ])
    ?.split("\n")
    .find((commit) =>
      git(root, ["show", `${commit}:catalog/packages.json`])?.includes(artifactSha256),
    );
  if (!pinned) return "pinned digest not found in catalog history; repack";
  const sources = new Set();
  for (const bundle of bundles)
    // esbuild heads each inlined module with `// <path>` relative to the package directory.
    for (const match of readFileSync(bundle, "utf8").matchAll(/^\/\/ (\S+\.[a-z]+)$/gmu)) {
      const path = relative(root, resolve(cwd, match[1]));
      // Paths outside the repository (the host archive install) would make git diff fail.
      if (!path.startsWith("..")) sources.add(path);
    }
  const changed = sources.size ? git(root, ["diff", "--name-only", pinned, "--", ...sources]) : "";
  if (changed === undefined) return `could not diff inlined sources against ${pinned}; repack`;
  return changed
    ? `inlined ${changed.split("\n").join(", ")} changed since ${pinned}; repack`
    : `no inlined source changed since ${pinned}; check dependency and toolchain versions, then repack`;
}

function git(root, args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : undefined;
}
