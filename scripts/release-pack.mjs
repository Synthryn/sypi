#!/usr/bin/env node
// Stages what npm publishes (app, plugin SDK, plugin packages) in .cache/release, packs it, then
// installs the app tarball into a throwaway prefix and runs it. It never publishes.
//
//   node scripts/release-pack.mjs                 dry run: the SyTUI version package.json already pins
//   node scripts/release-pack.mjs --release       depend on the published @synthryn/sytui
//   node scripts/release-pack.mjs --pin <version> point package.json at @synthryn/sytui <version>
//   --nightly                                     publish the app and the SDK only
//   --no-build                                    pack the dist/ and archives already built
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { appNotices, checkLicences, NOTICES } from "./notices.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const OUT = join(ROOT, ".cache", "release");
const TARBALLS = join(OUT, "tarballs");
const REPOSITORY = { type: "git", url: "git+https://github.com/Synthryn/sypi.git" };
const SYTUI = "@synthryn/sytui";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

/** The dependency key the code imports SyTUI by, and the spec that means exactly `version` of it. */
export function sytuiDependency(dependencies, version) {
  const key = Object.hasOwn(dependencies, SYTUI) ? SYTUI : "sytui";
  if (!Object.hasOwn(dependencies, key)) throw new Error("package.json does not depend on SyTUI");
  if (!/^\d+\.\d+\.\d+([-+][0-9A-Za-z.+-]+)?$/u.test(version ?? ""))
    throw new Error(`SyTUI needs a version such as 1.2.3, got ${version ?? "none"}`);
  return [key, key === SYTUI ? version : `npm:${SYTUI}@${version}`];
}

/** The manifest npm sees: no private flag, dev dependencies or bundled copies. */
export function publishedManifest(root, sytuiSpec, commit) {
  const [key] = sytuiDependency(root.dependencies, root.version);
  return {
    name: root.name,
    version: root.version,
    license: root.license,
    description: "SyPi: a coding agent for your terminal",
    type: root.type,
    homepage: "https://synthryn.com/sypi/docs/",
    bugs: root.bugs,
    keywords: root.keywords,
    repository: REPOSITORY,
    bin: root.bin,
    exports: root.exports,
    files: [...root.files, NOTICES],
    engines: root.engines,
    dependencies: { ...root.dependencies, [key]: sytuiSpec },
    publishConfig: { access: "public" },
    // The pushed commit the package was built from.
    sypiCommit: commit,
  };
}

/** What gets published: a nightly is the app and the SDK only; the plugins ship inside the app. */
export function publishOrder(app, sdk, plugins, nightly) {
  return [app, ...(sdk ? [sdk] : []), ...(nightly ? [] : plugins)];
}

/** Bare packages the built JavaScript imports, so an undeclared one cannot ship. */
export function importedPackages(source) {
  const names = new Set();
  const specifier =
    /(?:^|[;{}\n])\s*(?:import|export)\s(?:[^;'"()]*?\sfrom\s*)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gu;
  for (const match of source.matchAll(specifier)) {
    const name = match[1] ?? match[2];
    if (name.startsWith(".") || name.startsWith("file:") || isBuiltin(name)) continue;
    names.add(
      name
        .split("/")
        .slice(0, name.startsWith("@") ? 2 : 1)
        .join("/"),
    );
  }
  return names;
}

function run(command, args, options = {}) {
  console.log(`$ ${command} ${args.join(" ")}`);
  return execFileSync(command, args, {
    cwd: ROOT,
    stdio: ["ignore", "inherit", "inherit"],
    ...options,
  });
}

const capture = (command, args, options = {}) =>
  execFileSync(command, args, { cwd: ROOT, encoding: "utf8", ...options });

/** Packs a staged directory; run outside the checkout so npm ignores its pnpm setting. */
function pack(directory) {
  const output = capture("npm", ["pack", directory, "--json", "--pack-destination", TARBALLS], {
    cwd: tmpdir(),
  });
  // npm 10 reports an array, npm 12 an object keyed by package name.
  const [packed] = Object.values(JSON.parse(output));
  return join(TARBALLS, packed.filename);
}

function checkDependencies(dist, manifest) {
  const missing = new Set();
  for (const file of readdirSync(dist, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".js") || file.includes(".cache")) continue;
    for (const name of importedPackages(readFileSync(join(dist, file), "utf8")))
      if (name !== manifest.name && !Object.hasOwn(manifest.dependencies, name)) missing.add(name);
  }
  if (missing.size > 0)
    throw new Error(`dist imports undeclared packages: ${[...missing].join(", ")}`);
}

/** A nightly repins plugin sources to its local version commit, which is never pushed. */
function publishSources(index, commit) {
  const head = capture("git", ["rev-parse", "HEAD"]).trim();
  if (head !== commit) writeFileSync(index, readFileSync(index, "utf8").replaceAll(head, commit));
}

function stageApp(root, sytuiSpec, commit) {
  const directory = join(OUT, "sypi");
  const manifest = publishedManifest(root, sytuiSpec, commit);
  mkdirSync(directory, { recursive: true });
  for (const file of [...root.files, "LICENSE"])
    if (existsSync(join(ROOT, file)))
      cpSync(join(ROOT, file), join(directory, file), { recursive: true });
  rmSync(join(directory, "dist", "tests"), { recursive: true, force: true });
  checkDependencies(join(directory, "dist"), manifest);
  writeFileSync(join(directory, NOTICES), appNotices());
  checkLicences(directory, ["Lucide and Feather icons", "JetBrains Mono"]);
  // The installer reads catalog archives from disk and downloads nothing, so they ship here, in
  // the `.cache/catalog` layout it already looks for beside `dist/catalog/packages.json`.
  const archives = join(directory, "dist", ".cache", "catalog");
  mkdirSync(archives, { recursive: true });
  for (const entry of readJson(join(ROOT, "catalog", "packages.json")).packages) {
    const name = `sypi-${entry.id}-${entry.version}.tgz`;
    const source = join(ROOT, ".cache", "catalog", name);
    if (!existsSync(source))
      throw new Error(`${name}: archive missing from .cache/catalog; run node scripts/catalog.mjs`);
    const digest = `sha256:${createHash("sha256").update(readFileSync(source)).digest("hex")}`;
    if (digest !== entry.artifactSha256)
      throw new Error(`${name}: wrong hash, not its catalog pin; run node scripts/catalog.mjs`);
    cpSync(source, join(archives, name));
  }
  publishSources(join(directory, "dist", "catalog", "packages.json"), commit);
  writeJson(join(directory, "package.json"), manifest);
  return directory;
}

async function stagePlugins(root, release) {
  // Loaded here: --pin runs before anything is installed.
  const { extract } = await import("tar");
  const directories = [];
  for (const entry of readJson(join(ROOT, "catalog", "packages.json")).packages) {
    const directory = join(OUT, "plugins", entry.id);
    mkdirSync(directory, { recursive: true });
    await extract({
      file: join(ROOT, ".cache", "catalog", `sypi-${entry.id}-${entry.version}.tgz`),
      cwd: directory,
    });
    checkLicences(directory);
    const metadata = readJson(join(directory, "package.json"));
    if (release && metadata.version !== root.version)
      throw new Error(`${entry.id} is ${metadata.version}, not lockstep ${root.version}`);
    delete metadata.private;
    delete metadata.scripts;
    delete metadata.devDependencies;
    writeJson(join(directory, "package.json"), {
      ...metadata,
      name: `@synthryn/sypi-${entry.id}`,
      description: entry.description,
      files: [...metadata.files, NOTICES],
      repository: { ...REPOSITORY, directory: `plugins/${entry.id}` },
      publishConfig: { access: "public" },
    });
    directories.push(directory);
  }
  return directories;
}

/**
 * The SDK manifest npm sees. The smoke test installs only the app, so an install script here is
 * refused before anything is packed.
 */
export function sdkManifest(manifest) {
  const hooks = installHooks(manifest);
  if (hooks.length > 0) throw new Error(`the SDK runs package scripts: ${hooks.join(", ")}`);
  return {
    ...manifest,
    private: undefined,
    repository: { ...REPOSITORY, directory: "packages/plugin-sdk" },
    files: ["*.js", "*.d.ts"],
    publishConfig: { access: "public" },
  };
}

/** The SDK package is a manifest in the tree plus one re-export of the app per entry point. */
function stageSdk(root, release) {
  const source = join(ROOT, "packages", "plugin-sdk", "package.json");
  if (!existsSync(source)) {
    if (release) throw new Error(`missing ${source}`);
    console.log("release:pack: no packages/plugin-sdk/package.json yet; SDK not packed");
    return undefined;
  }
  const directory = join(OUT, "sdk");
  mkdirSync(directory, { recursive: true });
  cpSync(join(ROOT, "LICENSE"), join(directory, "LICENSE"));
  checkLicences(directory);
  const manifest = readJson(source);
  if (release && manifest.version !== root.version)
    throw new Error(`the SDK is ${manifest.version}, not lockstep ${root.version}`);
  for (const path of Object.keys(manifest.exports)) {
    const name = path.slice(2);
    const body = `export * from "${root.name}/sdk/${name}";\n`;
    writeFileSync(join(directory, `${name}.js`), body);
    writeFileSync(join(directory, `${name}.d.ts`), body);
  }
  writeJson(join(directory, "package.json"), sdkManifest(manifest));
  return directory;
}

// Runs a command on a pseudo-terminal until it has drawn and been quiet for 3 s, printing its output.
const PTY = `
import fcntl, os, pty, select, signal, struct, sys, termios, time
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 32, 100, 0, 0))
    os.execvp(sys.argv[1], sys.argv[1:])
drawn, end = b"", time.time() + 45
while time.time() < end:
    if select.select([fd], [], [], 3)[0]:
        try: drawn += os.read(fd, 65536)
        except OSError: break
    elif len(drawn) > 2000: break
os.kill(pid, signal.SIGKILL)
sys.stdout.buffer.write(drawn)
`;

/** The scripts of a manifest that npm would run when a user installs the package. */
const installHooks = ({ scripts = {} }) =>
  ["preinstall", "install", "postinstall"].filter((hook) => scripts[hook]);

/** The packages under `modules` that would run a script of their own when a user installs them. */
export function installScripts(modules) {
  const found = [];
  for (const file of readdirSync(modules, { recursive: true, encoding: "utf8" })) {
    const parts = file.split(sep);
    const name = parts.pop();
    // Only a package's own root: a folder directly in a node_modules, or in a scope there.
    const own = parts.slice(parts.lastIndexOf("node_modules") + 1);
    if (own.length !== (own[0]?.startsWith("@") ? 2 : 1)) continue;
    if (name === "binding.gyp") found.push(`${parts.join("/")} (binding.gyp)`);
    if (name !== "package.json") continue;
    for (const hook of installHooks(readJson(join(modules, file))))
      found.push(`${parts.join("/")} (${hook})`);
  }
  return found;
}

/** Installs the tarball as a stranger would and runs it with an empty home. */
function smoke(tarball, root, release) {
  const scratch = mkdtempSync(join(tmpdir(), "sypi-release-smoke-"));
  try {
    const prefix = join(scratch, "prefix");
    const workspace = join(scratch, "workspace");
    mkdirSync(workspace);
    run(
      "npm",
      [
        "install",
        "--global",
        "--prefix",
        prefix,
        "--engine-strict",
        "--no-audit",
        "--no-fund",
        tarball,
      ],
      {
        cwd: scratch,
      },
    );
    const scripted = installScripts(join(prefix, "lib", "node_modules"));
    if (scripted.length > 0)
      throw new Error(`the install runs package scripts: ${scripted.join(", ")}`);
    const env = {
      PATH: `${join(prefix, "bin")}:${process.env.PATH}`,
      HOME: scratch,
      SYPI_HOME: join(scratch, "sypi-home"),
      TMPDIR: process.env.TMPDIR ?? "/tmp",
    };
    const state = ["--state-directory", join(scratch, "state")];
    const options = { cwd: workspace, env, input: "", timeout: 60_000 };
    const sypi = (args) => {
      console.log(`$ sypi ${args.join(" ")}`);
      const output = capture("sypi", args, options);
      console.log(output.length > 1500 ? `${output.slice(0, 1500)}…` : output.trimEnd());
      return output;
    };
    const version = sypi(["--version"]);
    if (release ? version.trim() !== root.version : !version.includes(root.version))
      throw new Error(`--version does not say ${root.version}: ${version}`);
    sypi(["--help"]);
    // The UI on a scripted fixture, with no terminal attached: loads SyTUI's native module.
    console.log("$ sypi --fixture answer   (on a pseudo-terminal)");
    const drawn = stripVTControlCharacters(
      capture("python3", ["-c", PTY, "sypi", "--fixture", "answer"], {
        ...options,
        env: { ...env, TERM: "xterm-256color" },
      }),
    );
    if (!drawn.includes("Explain how the fixture works."))
      throw new Error(`the installed UI drew no conversation: ${drawn.slice(-2000)}`);
    console.log("drew the fixture conversation");
    // The catalog install proves the shipped archives are found and match their pins.
    sypi(["--plugin", "install", "goal", ...state]);
  } finally {
    // Installed plugin packages are read-only.
    execFileSync("chmod", ["-R", "u+w", scratch]);
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function main(args) {
  const root = readJson(join(ROOT, "package.json"));
  if (args[0] === "--pin") {
    const [key, spec] = sytuiDependency(root.dependencies, args[1]);
    writeJson(join(ROOT, "package.json"), {
      ...root,
      dependencies: { ...root.dependencies, [key]: spec },
    });
    run("pnpm", ["install", "--no-frozen-lockfile", "--ignore-scripts"]);
    return;
  }
  const known = ["--release", "--nightly", "--no-build"];
  const unknown = args.filter((arg) => !known.includes(arg));
  if (unknown.length > 0) throw new Error(`unknown argument: ${unknown.join(" ")}`);
  const release = args.includes("--release");
  if (release && root.name !== "@synthryn/sypi")
    throw new Error(`refusing to release as ${root.name}; expected @synthryn/sypi`);
  // A published build says its plain version; any other names its commit.
  if (release) process.env.SYPI_RELEASE = "1";
  if (!args.includes("--no-build")) run("pnpm", ["run", "build"]);

  const [key, published] = sytuiDependency(root.dependencies, root.version);
  // A dry run keeps the dependency the checkout already installs.
  const sytui = release ? published : root.dependencies[key];
  // The nightly builds a local version-bump commit; it names the branch commit it started from.
  const commit = process.env.SYPI_COMMIT || capture("git", ["rev-parse", "HEAD"]).trim();

  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(TARBALLS, { recursive: true });
  const app = pack(stageApp(root, sytui, commit));
  const sdk = stageSdk(root, release);
  const plugins = await stagePlugins(root, release);
  // Publish order: the SDK depends on the app.
  const tarballs = publishOrder(
    app,
    sdk && pack(sdk),
    plugins.map(pack),
    args.includes("--nightly"),
  );
  writeFileSync(join(OUT, "publish-order.txt"), `${tarballs.join("\n")}\n`);
  console.log(`release:pack: ${tarballs.length} tarballs in ${TARBALLS}`);
  smoke(app, root, release);
  console.log(`release:pack: ok, ${app}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`release:pack: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
