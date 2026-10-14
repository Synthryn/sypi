#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Keep the transport input bound to the same manifest as the local setup loader.
const MANIFEST_SHA256 = "9584588cb74164aa0c1ad7d7254a01f621ba30aa982c422212652095d1450dfb";

export async function downloadBundle(
  directory,
  base,
  token,
  request = fetch,
  expectedManifestSha256 = MANIFEST_SHA256,
) {
  const url = new URL(base);
  if (
    url.origin !== "https://git.jarodschupp.com" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith("/")
  )
    throw new Error(
      "SDK bundle requires a Forgejo HTTPS directory URL without credentials or query",
    );
  if (!token) throw new Error("SDK bundle requires a read-only token");
  const download = async (name) => {
    const response = await request(new URL(name, url), {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error(`SDK bundle download failed: ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const manifest = await download("manifest.json");
  if (createHash("sha256").update(manifest).digest("hex") !== expectedManifestSha256) {
    throw new Error("SDK bundle manifest does not match setup pin");
  }
  const entries = JSON.parse(manifest.toString("utf8")).packages;
  if (
    !Array.isArray(entries) ||
    entries.length !== 11 ||
    entries.some((entry) => !/^packages\/sytui(?:-[a-z-]+)?-0\.0\.0\.tgz$/.test(entry.archive))
  )
    throw new Error("SDK bundle archive paths do not match setup contract");
  await mkdir(join(directory, "packages"), { recursive: true });
  await writeFile(join(directory, "manifest.json"), manifest, { flag: "wx" });
  await writeFile(
    join(directory, "manifest.json.sha256"),
    `${expectedManifestSha256}  manifest.json\n`,
    {
      flag: "wx",
    },
  );
  for (const entry of entries) {
    await writeFile(join(directory, entry.archive), await download(entry.archive), { flag: "wx" });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3)
      throw new Error("usage: node scripts/ci-bundle.mjs <new-bundle-directory>");
    await downloadBundle(
      process.argv[2],
      process.env.SYTUI_BUNDLE_URL,
      process.env.SYTUI_BUNDLE_TOKEN,
    );
  } catch {
    // Network errors can contain request details; never log authentication input.
    console.error(
      "SDK bundle preparation failed; check the pinned input and read-only Forgejo configuration",
    );
    process.exitCode = 1;
  }
}
