#!/usr/bin/env node
import { spawn } from "node:child_process";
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
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSync, listSync } from "tar";
import { validatePluginManifestGraph } from "../packages/runtime/src/plugins/manifest.ts";
import {
  archiveDrift,
  inlinedDrift,
  packEach,
  PinRefusal,
  pinRefusal,
  report,
  unsendableStrings,
} from "./catalog-drift.mjs";
import { writePluginNotices } from "./notices.mjs";
import { needsShell, pluginInstall } from "./plugin-deps.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_BASE = "https://github.com/Synthryn/sypi/tree";
const args = process.argv.slice(2);
let update = false;
let stale = false;
let repin = false;
let selected;
let pins = false;
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (arg === "--update" && !update && !stale) update = true;
  else if (arg === "--repin" && !update && !stale) update = repin = true;
  else if (arg === "--stale" && !stale && !update) stale = true;
  else if (arg === "--pins" && !pins && !stale && !update) pins = true;
  else if (
    arg === "--package" &&
    selected === undefined &&
    /^[a-z0-9-]+$/u.test(args[index + 1] ?? "")
  )
    selected = args[++index];
  else
    throw new Error(
      "Usage: node scripts/catalog.mjs [--package <id>] [--update | --repin | --stale | --pins]",
    );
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
// --pins only compares each plugin tree with its pinned commit: no install, no build.
if (pins) {
  const refused = await packEach(entries, (entry) => {
    const refusal = pinRefusal(root, entry.id, pinnedRevision(entry));
    if (refusal) throw refusal;
  });
  if (refused.length > 0) console.error(report(refused));
  process.exit(refused.length > 0 ? 1 : 0);
}
// Plugins bundle SDK code from their installed copy of this package, so every archive must be
// built against the archive `node scripts/build.mjs` packed from these sources.
const { name, version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const hostArchive = join(
  root,
  ".cache/package",
  `${name.replace("@", "").replace("/", "-")}-${version}.tgz`,
);
const hostSha256 = existsSync(hostArchive) ? sha256Of(hostArchive) : undefined;
class BuildFailure extends PinRefusal {
  constructor(message) {
    super("build", message, message);
  }
}

const failed = [];
// Packages build independently; six at a time fills the CI runner without oversubscribing it.
const concurrency = Math.min(6, availableParallelism());
const refusals = await packEach(
  entries,
  async (entry) => {
    const artifact = join(output, `sypi-${entry.id}-${entry.version}.tgz`);
    // --stale keeps an archive that matches its pin while the repository files it inlines are
    // unchanged; a changed shared file would make a fresh pack differ, as verification reports.
    if (
      stale &&
      existsSync(artifact) &&
      sha256Of(artifact) === entry.artifactSha256 &&
      inlinedDrift(root, join(root, "plugins", entry.id), scripts(artifact), entry.artifactSha256)
        .changed?.length === 0
    )
      return;
    const log = [];
    try {
      await pack(entry, artifact, log);
    } catch (error) {
      // A build must not stop on one package under edit; the install refuses it with the reason.
      // A package that no longer builds is broken for everyone, so it still fails the build.
      if (!stale || error instanceof BuildFailure) throw error;
      failed.push(
        `${entry.id}: ${error instanceof PinRefusal ? `${error.message}; ${error.fix}` : error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      if (log.length > 0) process.stdout.write(log.join(""));
    }
  },
  concurrency,
);
failed.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
if (failed.length > 0)
  console.warn(`Not rebuilt (installs refuse these):\n  ${failed.join("\n  ")}`);
if (refusals.length > 0) {
  console.error(report(refusals));
  process.exit(1);
}
if (update) writeFileSync(indexPath, `${JSON.stringify(catalog, null, 2)}\n`);

function scripts(archive) {
  const texts = [];
  listSync({
    file: archive,
    onEntry(entry) {
      if (entry.path.endsWith(".js")) texts.push(Buffer.from(entry.bytes()).toString("utf8"));
    },
  });
  return texts;
}

function sha256Of(file) {
  return `sha256:${createHash("sha256").update(readFileSync(file)).digest("hex")}`;
}

async function pack(entry, artifact, log) {
  const cwd = join(root, "plugins", entry.id);
  // Before the pin checks: a package under edit is refused below, but its tests still need this
  // host and a fresh build.
  await install(cwd, entry.id, log);
  rmSync(join(cwd, "dist"), { recursive: true, force: true });
  const build = await run("pnpm", ["run", "build"], cwd);
  log.push(build.stdout, build.stderr);
  if (build.status !== 0) throw new BuildFailure(`pnpm run build failed in plugins/${entry.id}`);
  const revision = pinnedRevision(entry);
  const manifest = JSON.parse(readFileSync(join(cwd, "sypi-plugin.json"), "utf8"));
  // The installer refuses a manifest the host validator rejects; never list one.
  const graph = validatePluginManifestGraph([manifest], [manifest.identity]);
  if (graph.status !== "disclosed")
    throw new PinRefusal(
      "manifest",
      "refused by the host validator",
      `fix the manifest the host validator refuses: ${JSON.stringify(graph)}`,
    );
  const unsendable = unsendableStrings(manifest);
  if (unsendable.length > 0)
    throw new PinRefusal(
      "manifest",
      "declares strings longer than a host frame carries",
      `lower them: ${unsendable.join("; ")}`,
    );
  let refusal = pinRefusal(root, entry.id, revision);
  // --repin moves the source pin of a changed package to HEAD, which must hold its sources.
  if (repin && refusal) {
    const head = (await run("git", ["rev-parse", "HEAD"], root)).stdout.trim();
    entry.source = `${SOURCE_BASE}/${head}/plugins/${entry.id}`;
    refusal = pinRefusal(root, entry.id, head);
  }
  if (refusal) throw refusal;
  const digest = `sha256:${createHash("sha256").update(JSON.stringify(manifest)).digest("hex")}`;
  if (
    manifest.identity.id !== entry.id ||
    manifest.identity.origin !== entry.origin ||
    manifest.identity.version !== entry.version ||
    digest !== entry.manifestSha256
  )
    throw new PinRefusal(
      "manifest",
      "manifest differs from the entry",
      "review identity, version and manifestSha256 against sypi-plugin.json before regenerating",
    );
  const metadata = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  const files = [
    ...new Set([
      "package.json",
      ...writePluginNotices(cwd),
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
  createSync(
    {
      cwd,
      file: artifact,
      gzip: true,
      portable: true,
      mtime: new Date(0),
      noDirRecurse: true,
    },
    files,
  );
  const sha256 = sha256Of(artifact);
  if (!update && entry.artifactSha256 !== sha256)
    throw new PinRefusal(
      "archive",
      "archive differs from the catalog pin",
      archiveDrift(
        root,
        cwd,
        files.filter((file) => file.endsWith(".js")).map((file) => join(cwd, file)),
        entry.artifactSha256,
      ),
    );
  entry.artifactSha256 = sha256;
  log.push(`${entry.id}@${entry.version}: ${sha256}\n`);
}

function pinnedRevision(entry) {
  // The GitHub form, or a /commit/ URL not yet moved to it.
  const revision = entry.source.startsWith(`${SOURCE_BASE}/`)
    ? entry.source.slice(SOURCE_BASE.length).match(/^\/([a-f0-9]{40})\/plugins\/([a-z0-9-]+)$/u)
    : new URL(entry.source).pathname.match(/\/commit\/([a-f0-9]{40})\/plugins\/([a-z0-9-]+)$/u);
  if (entry.provenance !== "official" || !revision || revision[2] !== entry.id)
    throw new PinRefusal(
      "entry",
      "not a pinned in-repository package",
      "pin source to a commit of plugins/<id>",
    );
  return revision[1];
}

// Installs a package's dependencies unless they were installed against the current host archive.
async function install(cwd, id, log) {
  const metadata = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  const usesHost = metadata.devDependencies?.[name] !== undefined;
  if (usesHost && hostSha256 === undefined)
    throw new BuildFailure(`${hostArchive} is missing; run node scripts/build.mjs first`);
  const stamp = join(cwd, "node_modules", ".sypi-host-sha256");
  const want = usesHost ? hostSha256 : "none";
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === want) return;
  rmSync(join(cwd, "node_modules"), { recursive: true, force: true });
  const result = await run("pnpm", pluginInstall(cwd), cwd);
  log.push(result.stdout, result.stderr);
  if (result.status !== 0) throw new BuildFailure(`pnpm install failed in plugins/${id}`);
  writeFileSync(stamp, want);
}

// Captures a command's output so packages built side by side print whole, one after another.
function run(command, commandArgs, cwd) {
  return new Promise((resolveRun, reject) => {
    // Side-by-side git reads must not race for the index lock an opportunistic refresh takes.
    const child = spawn(command, commandArgs, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      shell: needsShell(command),
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (status) =>
      resolveRun({
        status,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      }),
    );
  });
}
