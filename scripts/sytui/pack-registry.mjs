import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";

import { packageEntries } from "./pack-smoke-support.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const REGISTRY_START_TIMEOUT_MS = 5_000;

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function packageManifest(directory) {
  return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
}

function resolveInstalledPackageDirectory(fromDirectory, name) {
  const segments = name.split("/");
  let current = fromDirectory;
  while (true) {
    const directory = join(current, "node_modules", ...segments);
    if (existsSync(join(directory, "package.json"))) return directory;
    const parent = resolve(current, "..");
    if (parent === current) break;
    current = parent;
  }
  throw new Error("missing installed package " + name);
}
export function tarballDigests(tarball) {
  const bytes = readFileSync(tarball);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const sha512Bytes = createHash("sha512").update(bytes).digest();
  return Object.freeze({
    sha256,
    sha1: createHash("sha1").update(bytes).digest("hex"),
    sha512: sha512Bytes.toString("base64"),
    integrity: `sha512-${sha512Bytes.toString("base64")}`,
  });
}

export function assertTarballDigests(name, tarball, expected) {
  const actual = tarballDigests(tarball);
  for (const field of ["sha256", "sha1", "sha512", "integrity"]) {
    if (actual[field] !== expected[field]) {
      throw new Error(`packed ${name} tarball ${field} digest changed`);
    }
  }
  return actual;
}

export function externalPackageDirectories(packageNames, entries = packageEntries()) {
  const directories = new Map();
  const visited = new Set();
  const queue = packageNames.map((name) => ({ name, optional: false, fromDirectory: ROOT }));

  while (queue.length > 0) {
    const item = queue.pop();
    if (item === undefined || visited.has(item.name)) continue;
    const name = item.name;
    visited.add(name);
    const local = entries.get(name);
    let directory;
    try {
      directory = local?.directory ?? resolveInstalledPackageDirectory(item.fromDirectory, name);
    } catch (error) {
      if (item.optional) continue;
      throw error;
    }
    const manifest = local?.manifest ?? packageManifest(directory);
    if (local === undefined) directories.set(name, directory);
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        if (!entries.has(dependency))
          queue.push({
            name: dependency,
            optional: field === "optionalDependencies",
            fromDirectory: directory,
          });
      }
    }
  }
  return directories;
}

const REGISTRY_SERVER_SOURCE = String.raw`import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [configPath, readyPath] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configPath, "utf8"));
const byName = new Map(config.entries.map((entry) => [entry.name, entry]));
const byToken = new Map(config.entries.map((entry) => [entry.token, entry]));
const server = createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
  const packageName = pathname.startsWith("/registry/") ? pathname.slice("/registry/".length) : undefined;
  const tarballToken = pathname.startsWith("/tarballs/") ? pathname.slice("/tarballs/".length).replace(/\.tgz$/u, "") : undefined;
  if (request.method !== "GET") {
    response.writeHead(405).end();
    return;
  }
  if (packageName !== undefined) {
    const entry = byName.get(packageName);
    if (entry === undefined) {
      response.writeHead(404).end();
      return;
    }
    const version = {
      ...entry.manifest,
      dist: {
        tarball: "http://127.0.0.1:" + String(server.address().port) + "/tarballs/" + entry.token + ".tgz",
        shasum: entry.digests.sha1,
        integrity: entry.digests.integrity,
      },
    };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      name: entry.name,
      "dist-tags": { latest: entry.version },
      versions: { [entry.version]: version },
    }));
    return;
  }
  if (tarballToken !== undefined) {
    const entry = byToken.get(tarballToken);
    if (entry === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/octet-stream" }).end(readFileSync(entry.tarball));
    return;
  }
  response.writeHead(404).end();
});
server.listen(0, "127.0.0.1", () => {
  writeFileSync(readyPath, JSON.stringify({ port: server.address().port }));
});
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;

export function startLocalRegistry(directory, tarballs, entries = packageEntries()) {
  const external = externalPackageDirectories([...tarballs.keys(), "@types/react"], entries);
  const allTarballs = new Map(tarballs);
  const allEntries = new Map(entries);
  for (const [name, packageDirectory] of external) {
    allEntries.set(name, {
      directory: packageDirectory,
      manifest: packageManifest(packageDirectory),
    });
  }
  const registryDirectory = mkdtempSync(join(directory, "registry-"));
  const registryTarballs = join(registryDirectory, "tarballs");
  mkdirSync(registryTarballs, { recursive: true });
  const registryEntries = [];
  let index = 0;
  for (const [name, tarball] of allTarballs) {
    const manifest = allEntries.get(name)?.manifest;
    if (manifest === undefined) throw new Error(`missing registry manifest for ${name}`);
    const token = `package-${String(index)}`;
    index += 1;
    const destination = join(registryTarballs, `${token}.tgz`);
    writeFileSync(destination, readFileSync(tarball));
    assertTarballDigests(name, destination, tarballDigests(tarball));
    registryEntries.push({
      name,
      version: manifest.version,
      manifest,
      token,
      tarball: destination,
      digests: tarballDigests(destination),
    });
  }
  const externalPacks = new Map();
  for (const [name, packageDirectory] of external) {
    if (allTarballs.has(name)) continue;
    externalPacks.set(name, packageDirectory);
  }
  return {
    directory: registryDirectory,
    entries: registryEntries,
    externalPacks,
  };
}

export function addPackedExternalPackage(registry, name, tarball, manifest) {
  if (registry.entries.some((entry) => entry.name === name)) return;
  const token = `package-${String(registry.entries.length)}`;
  const destination = join(registry.directory, "tarballs", `${token}.tgz`);
  writeFileSync(destination, readFileSync(tarball));
  assertTarballDigests(name, destination, tarballDigests(tarball));
  registry.entries.push({
    name,
    version: manifest.version,
    manifest,
    token,
    tarball: destination,
    digests: tarballDigests(destination),
  });
}

export function launchLocalRegistry(registry) {
  const configPath = join(registry.directory, "config.json");
  const readyPath = join(registry.directory, "ready.json");
  writeFileSync(configPath, JSON.stringify({ entries: registry.entries }));
  const serverPath = join(registry.directory, "server.mjs");
  writeFileSync(serverPath, REGISTRY_SERVER_SOURCE);
  const child = spawn(process.execPath, [serverPath, configPath, readyPath], {
    cwd: ROOT,
    stdio: "ignore",
    windowsHide: true,
  });
  const started = Date.now();
  while (!existsSync(readyPath)) {
    if (child.exitCode !== null) throw new Error("local SyTUI registry exited before startup");
    if (Date.now() - started > REGISTRY_START_TIMEOUT_MS) {
      child.kill();
      throw new Error("local SyTUI registry did not start");
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  const { port } = JSON.parse(readFileSync(readyPath, "utf8"));
  if (!Number.isInteger(port) || port <= 0) {
    child.kill();
    throw new Error("local SyTUI registry reported an invalid port");
  }
  return Object.freeze({
    url: `http://127.0.0.1:${String(port)}/registry/`,
    stop() {
      child.kill();
    },
  });
}

export function assertInstalledRuntimeGraph(
  consumerDirectory,
  targetName,
  expectedNames,
  packedManifests,
) {
  const consumerModules = resolve(join(consumerDirectory, "node_modules"));
  const expected = new Set(expectedNames);
  const installed = new Map();
  for (const name of expected) {
    const directory = resolveInstalledPackageDirectory(consumerDirectory, name);
    if (!resolve(directory).startsWith(`${consumerModules}${sep}`)) {
      throw new Error(`${targetName} resolved ${name} outside its clean consumer`);
    }
    if (installed.has(name)) throw new Error(`${targetName} installed duplicate ${name}`);
    installed.set(name, directory);
    const packedManifest = packedManifests.get(name);
    if (packedManifest === undefined) throw new Error(`missing packed metadata for ${name}`);
    const installedManifest = packageManifest(directory);
    for (const field of ["name", "version", "dependencies", "peerDependencies"]) {
      if (!sameJson(installedManifest[field], packedManifest[field])) {
        throw new Error(`${targetName} installed ${name} changed its ${field} metadata`);
      }
    }
  }
  if (installed.size !== expected.size) {
    throw new Error(
      `${targetName} installed ${String(installed.size)} of ${String(expected.size)} local packages`,
    );
  }
  if (!installed.has(targetName)) throw new Error(`${targetName} clean consumer omitted its root`);
  for (const [name, directory] of installed) {
    const manifest = packageManifest(directory);
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      if (!expected.has(dependency)) continue;
      const resolved = resolveInstalledPackageDirectory(directory, dependency);
      if (resolve(resolved) !== resolve(installed.get(dependency))) {
        throw new Error(`${name} installed dependency edge does not resolve to ${dependency}`);
      }
    }
  }
  return installed;
}
