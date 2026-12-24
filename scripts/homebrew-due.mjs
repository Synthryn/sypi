#!/usr/bin/env node
// Decides whether the Homebrew tap can move to a release. When it can, it writes `version` and the
// app tarball's `sha256` to $GITHUB_OUTPUT; otherwise it prints why not.
//
//   node scripts/homebrew-due.mjs <release version> <the tap's Formula/sypi.rb>
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const APP = "@synthryn/sypi";
// Homebrew installs with npm --min-release-age=1.
const COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * Why the tap stays at `tapVersion`, or undefined when `version` and every @synthryn package it
 * pins, directly or not, have been on npm for a day. `packument(name)` is the registry document.
 */
export async function holdReason(version, tapVersion, packument, now) {
  if (version === tapVersion) return `the tap is already at ${version}`;
  const { time } = await packument(APP);
  if (Date.parse(time[version]) <= Date.parse(time[tapVersion]))
    return `the tap's ${tapVersion} is newer than ${version}`;
  const pinned = new Map([[`${APP}@${version}`, [APP, version]]]);
  // A Map visits the entries added while it is being walked.
  for (const [spec, [name, wanted]] of pinned) {
    const document = await packument(name);
    const published = Date.parse(document.time[wanted]);
    if (Number.isNaN(published)) throw new Error(`${spec} is not on npm`);
    if (now - published < COOLDOWN_MS) return `${spec} was published less than 24 h ago`;
    const manifest = document.versions[wanted];
    for (const [key, range] of Object.entries({
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
    })) {
      const alias = /^npm:(.+)@([^@]+)$/u.exec(range);
      const [dependency, exact] = alias ? alias.slice(1) : [key, range];
      if (dependency.startsWith("@synthryn/"))
        pinned.set(`${dependency}@${exact}`, [dependency, exact]);
    }
  }
  return undefined;
}

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

async function main([version, formula]) {
  const tapVersion = /\/sypi-([^/"]+)\.tgz"/u.exec(readFileSync(formula, "utf8"))?.[1];
  if (!version || !tapVersion) throw new Error("need a release version and the tap's formula");
  const documents = new Map();
  const packument = async (name) => {
    if (!documents.has(name))
      documents.set(name, await (await download(`https://registry.npmjs.org/${name}`)).json());
    return documents.get(name);
  };
  const reason = await holdReason(version, tapVersion, packument, Date.now());
  if (reason) return console.log(`homebrew-due: ${reason}`);
  const { dist } = (await packument(APP)).versions[version];
  const tarball = Buffer.from(await (await download(dist.tarball)).arrayBuffer());
  if (`sha512-${createHash("sha512").update(tarball).digest("base64")}` !== dist.integrity)
    throw new Error(`${dist.tarball} does not match its registry integrity`);
  const sha256 = createHash("sha256").update(tarball).digest("hex");
  appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\nsha256=${sha256}\n`);
  console.log(`homebrew-due: ${tapVersion} -> ${version}, sha256 ${sha256}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`homebrew-due: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
