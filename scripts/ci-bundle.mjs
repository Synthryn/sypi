#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PINS } from "./setup.mjs";

// Keep the transport input bound to the same manifest as the local setup loader.
const MANIFEST_SHA256 = PINS[0].manifestSha256;
const GITHUB_API_ORIGIN = "https://api.github.com";
const GITHUB_ASSET_ORIGIN = "https://release-assets.githubusercontent.com";
const GITHUB_API_VERSION = "2022-11-28";
const MAX_MANIFEST_BYTES = 1_048_576;
const REQUEST_TIMEOUT_MS = 30_000;

function resolveBundleLocation(base, registryOrigin) {
  const url = new URL(base);
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("SDK bundle URL must not contain credentials, query, or fragment");
  }

  if (
    url.protocol === "https:" &&
    url.origin === registryOrigin &&
    /^\/api\/packages\/Synthryn\/generic\/sytui-sdk\/[A-Za-z0-9][A-Za-z0-9_.-]*\/$/u.test(
      url.pathname,
    )
  ) {
    return { provider: "forgejo", url };
  }

  const tag = /^\/repos\/Synthryn\/sytui\/releases\/tags\/([A-Za-z0-9][A-Za-z0-9_.-]*)$/u.exec(
    url.pathname,
  )?.[1];
  if (url.origin === GITHUB_API_ORIGIN && tag) return { provider: "github", url, tag };

  throw new Error(
    "SDK bundle requires a Synthryn/sytui GitHub release URL or a package on the configured registry",
  );
}

function githubHeaders(token, accept = "application/vnd.github+json") {
  return {
    Authorization: "Bearer " + token,
    Accept: accept,
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
  };
}

async function readLimited(response, maximumBytes) {
  if (response.body === null) throw new Error("SDK bundle response has no body");
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maximumBytes) throw new Error("SDK bundle download exceeds pinned size");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks, bytes);
}

async function readSuccessful(response, maximumBytes, provider) {
  if (!response.ok || response.body === null) {
    throw new Error("SDK bundle " + provider + " download failed: " + response.status);
  }
  return readLimited(response, maximumBytes);
}

async function resolveGithubAssets(location, token, request) {
  const response = await request(location.url, {
    headers: githubHeaders(token),
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const bytes = await readSuccessful(response, MAX_MANIFEST_BYTES, "GitHub release metadata");
  const release = JSON.parse(bytes.toString("utf8"));
  if (
    release?.tag_name !== location.tag ||
    release.draft !== false ||
    !Array.isArray(release.assets) ||
    release.assets.length !== 2
  ) {
    throw new Error("GitHub SDK release metadata does not match the pinned bundle");
  }

  const assets = new Map();
  for (const asset of release.assets) {
    if (
      !Number.isSafeInteger(asset?.id) ||
      asset.id < 1 ||
      typeof asset.name !== "string" ||
      !/^(?:manifest\.json|sytui-0\.0\.0\.tgz)$/u.test(asset.name) ||
      !Number.isSafeInteger(asset.size) ||
      asset.size < 1 ||
      asset.state !== "uploaded" ||
      assets.has(asset.name)
    ) {
      throw new Error("GitHub SDK release assets do not match the bundle contract");
    }
    assets.set(asset.name, asset);
  }
  return assets;
}

async function downloadGithubAsset(asset, token, request, maximumBytes) {
  if (asset.size > maximumBytes) {
    throw new Error("SDK bundle download exceeds pinned size");
  }
  const apiUrl = new URL("/repos/Synthryn/sytui/releases/assets/" + asset.id, GITHUB_API_ORIGIN);
  const response = await request(apiUrl, {
    headers: githubHeaders(token, "application/octet-stream"),
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  let bytes;
  if (response.status === 200) {
    bytes = await readLimited(response, maximumBytes);
  } else if (response.status === 302) {
    if (response.body !== null) await response.body.cancel();
    const redirect = response.headers.get("location");
    const destination = redirect ? new URL(redirect, apiUrl) : null;
    if (
      !destination ||
      destination.origin !== GITHUB_ASSET_ORIGIN ||
      destination.username ||
      destination.password ||
      destination.hash ||
      !destination.pathname.startsWith("/github-production-release-asset/")
    ) {
      throw new Error("GitHub SDK asset redirect is outside the approved release CDN path");
    }

    // GitHub's asset endpoint may return a signed CDN URL; never forward the API token.
    const assetResponse = await request(destination, {
      headers: { Accept: "application/octet-stream" },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    bytes = await readSuccessful(assetResponse, maximumBytes, "GitHub asset");
  } else {
    throw new Error("SDK bundle GitHub asset download failed: " + response.status);
  }

  if (bytes.byteLength !== asset.size) {
    throw new Error("GitHub SDK asset size does not match release metadata");
  }
  return bytes;
}

export async function downloadBundle(
  directory,
  base,
  token,
  request = fetch,
  expectedManifestSha256 = MANIFEST_SHA256,
  registryOrigin,
) {
  const location = resolveBundleLocation(base, registryOrigin);
  if (typeof token !== "string" || token.trim().length === 0) {
    throw new Error("SDK bundle requires a read-only token");
  }
  const githubAssets =
    location.provider === "github"
      ? await resolveGithubAssets(location, token, request)
      : undefined;

  const download = async (name, maximumBytes) => {
    if (location.provider === "github") {
      const asset = githubAssets.get(name);
      if (!asset) throw new Error("GitHub SDK release is missing a pinned bundle asset");
      return downloadGithubAsset(asset, token, request, maximumBytes);
    }
    const response = await request(new URL(name, location.url), {
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return readSuccessful(response, maximumBytes, "Forgejo");
  };

  const manifest = await download("manifest.json", MAX_MANIFEST_BYTES);
  if (createHash("sha256").update(manifest).digest("hex") !== expectedManifestSha256) {
    throw new Error("SDK bundle manifest does not match setup pin");
  }
  const entries = JSON.parse(manifest.toString("utf8")).packages;
  if (
    !Array.isArray(entries) ||
    entries.length !== 1 ||
    entries.some(
      (entry) =>
        typeof entry?.archive !== "string" ||
        !/^packages\/sytui-0\.0\.0\.tgz$/u.test(entry.archive) ||
        !Number.isSafeInteger(entry.bytes) ||
        entry.bytes < 1,
    )
  ) {
    throw new Error("SDK bundle archive paths do not match setup contract");
  }

  if (location.provider === "github") {
    const expectedNames = new Set([
      "manifest.json",
      ...entries.map((entry) => entry.archive.slice("packages/".length)),
    ]);
    if (
      githubAssets.size !== expectedNames.size ||
      [...githubAssets.keys()].some((name) => !expectedNames.has(name))
    ) {
      throw new Error("GitHub SDK release asset names do not match the pinned manifest");
    }
  }

  await mkdir(join(directory, "packages"), { recursive: true });
  await writeFile(join(directory, "manifest.json"), manifest, { flag: "wx" });
  await writeFile(
    join(directory, "manifest.json.sha256"),
    expectedManifestSha256 + "  manifest.json\n",
    { flag: "wx" },
  );
  for (const entry of entries) {
    await writeFile(
      join(directory, entry.archive),
      await download(entry.archive.slice("packages/".length), entry.bytes),
      { flag: "wx" },
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) {
      throw new Error("usage: node scripts/ci-bundle.mjs <new-bundle-directory>");
    }
    await downloadBundle(
      process.argv[2],
      process.env.SYTUI_BUNDLE_URL,
      process.env.SYTUI_BUNDLE_TOKEN,
      fetch,
      MANIFEST_SHA256,
      // The only self-hosted Forgejo registry the token may be sent to; unset means GitHub only.
      process.env.SYPI_SDK_REGISTRY_ORIGIN,
    );
  } catch {
    // Network errors can contain request details; never log authentication input.
    console.error(
      "SDK bundle preparation failed; check the pinned input and read-only repository configuration",
    );
    process.exitCode = 1;
  }
}
