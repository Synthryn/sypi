#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { c } from "tar";
import { validatePluginManifestGraph } from "../packages/runtime/src/plugins/manifest.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
let update = false;
let stale = false;
let selected;
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (arg === "--update" && !update && !stale) update = true;
  else if (arg === "--stale" && !stale && !update) stale = true;
  else if (
    arg === "--package" &&
    selected === undefined &&
    /^[a-z0-9-]+$/u.test(args[index + 1] ?? "")
  )
    selected = args[++index];
  else throw new Error("Usage: node scripts/catalog.mjs [--package <id>] [--update | --stale]");
}
const indexPath = join(root, "catalog/packages.json");
const catalog = JSON.parse(readFileSync(indexPath, "utf8"));
// Bundles only name packages that exist here and are official; the runtime enforces the same.
const bundles = JSON.parse(readFileSync(join(root, "catalog/bundles.json"), "utf8")).bundles;
const official = new Set(
  catalog.packages.filter((e) => e.provenance === "official").map((e) => e.id),
);
for (const bundle of bundles)
  for (const id of bundle.plugins)
    if (!official.has(id)) throw new Error(`Bundle ${bundle.id} names an unknown package: ${id}`);
const output = join(root, ".cache/catalog");
mkdirSync(output, { recursive: true });
const entries =
  selected === undefined
    ? catalog.packages
    : catalog.packages.filter((entry) => entry.id === selected);
if (selected !== undefined && entries.length === 0)
  throw new Error(`Unknown catalog package: ${selected}`);
const failed = [];
for (const entry of entries) {
  const artifact = join(output, `sypi-${entry.id}-${entry.version}.tgz`);
  // --stale keeps an archive that already matches its pin, so a warm cache costs one hash each.
  if (stale && existsSync(artifact) && sha256Of(artifact) === entry.artifactSha256) continue;
  try {
    pack(entry, artifact);
  } catch (error) {
    // A build must not stop on one package (one under edit, say); the install refuses it with the reason.
    if (!stale) throw error;
    failed.push(`${entry.id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
if (failed.length > 0)
  console.warn(`Not rebuilt (installs refuse these):\n  ${failed.join("\n  ")}`);
if (update) writeFileSync(indexPath, `${JSON.stringify(catalog, null, 2)}\n`);

function sha256Of(file) {
  return `sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}`;
}

function pack(entry, artifact) {
  const cwd = join(root, "plugins", entry.id);
  const revision = new URL(entry.source).pathname.match(
    /\/commit\/([a-f0-9]{40})\/plugins\/([a-z0-9-]+)$/u,
  );
  if (entry.provenance !== "official" || !revision || revision[2] !== entry.id)
    throw new Error(`Not a pinned in-repository package: ${entry.id}`);
  const manifest = JSON.parse(readFileSync(join(cwd, "sypi-plugin.json"), "utf8"));
  // The installer refuses a manifest the host validator rejects; never list one.
  const graph = validatePluginManifestGraph([manifest], [manifest.identity]);
  if (graph.status !== "disclosed")
    throw new Error(
      `Manifest refused by the host validator: ${entry.id}: ${JSON.stringify(graph)}`,
    );
  const diff = spawnSync("git", ["diff", "--exit-code", revision[1], "--", `plugins/${entry.id}`], {
    cwd: root,
    encoding: "utf8",
  });
  const untracked = spawnSync(
    "git",
    ["ls-files", "--others", "--exclude-standard", "--", `plugins/${entry.id}`],
    { cwd: root, encoding: "utf8" },
  );
  if (diff.status !== 0 || untracked.status !== 0 || untracked.stdout.trim())
    throw new Error(`Package sources differ from catalog commit: ${entry.id}`);
  const digest = `sha256:${createHash("sha256").update(JSON.stringify(manifest)).digest("hex")}`;
  if (
    manifest.identity.id !== entry.id ||
    manifest.identity.origin !== entry.origin ||
    manifest.identity.version !== entry.version ||
    digest !== entry.manifestSha256
  )
    throw new Error(
      `Catalog source pin changed: ${entry.id}; review source/version before regenerating`,
    );
  rmSync(join(cwd, "dist"), { recursive: true, force: true });
  const build = spawnSync("pnpm", ["run", "build"], { cwd, stdio: "inherit" });
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`pnpm run build failed in plugins/${entry.id}`);
  const metadata = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  const files = [
    ...new Set([
      "package.json",
      ...metadata.files.flatMap((file) =>
        statSync(join(cwd, file)).isDirectory()
          ? readdirSync(join(cwd, file), { recursive: true })
              .filter((child) => statSync(join(cwd, file, child)).isFile())
              .map((child) => `${file}/${String(child)}`)
          : [file],
      ),
    ]),
  ].toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  // Stable headers and gzip bytes let users reproduce the exact unsigned artifact pin.
  c(
    {
      cwd,
      file: artifact,
      gzip: true,
      portable: true,
      mtime: new Date(0),
      noDirRecurse: true,
      sync: true,
    },
    files,
  );
  const sha256 = sha256Of(artifact);
  if (!update && entry.artifactSha256 !== sha256)
    throw new Error(
      `Archive differs from catalog pin: ${entry.id}; do not install it as the catalog package`,
    );
  entry.artifactSha256 = sha256;
  console.log(`${entry.id}@${entry.version}: ${sha256}`);
}
