import { createRequire } from "node:module";
import {
  readFileSync,
  realpathSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  rmSync,
  readdirSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

export const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

export function safePath(root, input) {
  root = realpathSync(root);
  if (typeof input !== "string" || !input || input.includes("\0"))
    throw new Error("invalid changed path");
  const absolute = resolve(root, input);
  const inside = (path) => {
    const rel = relative(root, path);
    return rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
  };
  if (!inside(absolute) || absolute === root) throw new Error(`path outside repository: ${input}`);
  let ancestor = absolute;
  while (!existsSync(ancestor)) {
    try {
      if (lstatSync(ancestor).isSymbolicLink()) throw new Error(`unresolved symlink: ${input}`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    ancestor = dirname(ancestor);
  }
  if (!inside(realpathSync(ancestor))) throw new Error(`symlink escapes repository: ${input}`);
  return relative(root, absolute);
}

export function statusPaths(text) {
  const records = text.split("\0");
  const paths = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    if (record.length < 4 || record[2] !== " ") throw new Error("invalid git status record");
    paths.push(record.slice(3));
    if (/[RC]/u.test(record.slice(0, 2))) {
      const original = records[++i];
      if (!original) throw new Error("missing rename endpoint");
      paths.push(original);
    }
  }
  return paths;
}

export function diffPaths(text) {
  const records = text.split("\0").filter(Boolean);
  const paths = [];
  for (let i = 0; i < records.length; i++) {
    const status = records[i];
    const count = /^[RC]/u.test(status) ? 2 : 1;
    if (!/^[ACDMRTUXB][0-9]*$/u.test(status)) throw new Error("invalid git diff status");
    for (let j = 0; j < count; j++) {
      const path = records[++i];
      if (path === undefined) throw new Error("missing git diff path");
      paths.push(path);
    }
  }
  return paths;
}

// Only conventional documentation paths are non-behavioral; fixtures/assets are never exempt.
export function documentationPath(path) {
  return (
    (/^(?:README|CHANGELOG|CONTRIBUTING|LICENSE|NOTICE)(?:\.(?:md|txt|rst))?$/u.test(path) ||
      /^docs\/.*\.(?:md|txt)$/u.test(path)) &&
    !/(?:^|\/)(?:fixtures?|assets?)(?:\/|$)/u.test(path)
  );
}

// Paths whose effect is not captured by a static importer graph: shared/protocol/security/native/
// packaging/toolchain/dependency/CI/classifier inputs always need the broader qualification.
const WIDENING = [
  [/^\.(?:forgejo|github)\//u, "CI workflow"],
  [/^scripts\//u, "scripts: CI, classifier, test runner, installer or packaging"],
  [
    /(?:^|\/)package(?:-lock)?\.json$|(?:^|\/)(?:\.npmrc|\.nvmrc|\.node-version|\.tool-versions|mise\.toml)$/u,
    "dependency or toolchain manifest",
  ],
  [
    /(?:^|\/)tsconfig[^/]*\.json$|(?:^|\/)vitest[^/]*\.[cm]?[jt]s$|(?:^|\/)\.(?:oxlintrc|oxfmtrc)[^/]*$|(?:^|\/)oxlint[^/]*$|(?:^|\/)oxfmt[^/]*$/u,
    "build, test or lint configuration",
  ],
  [
    /^catalog\/|(?:^|\/)(?:sypi-plugin|plugin-manifest)\.json$|^plugins\//u,
    "plugin catalog or manifest",
  ],
  [/^packages\/(?:protocol|plugin-sdk)\//u, "protocol or SDK contract"],
  [
    /(?:^|\/)(?:permissions?|security|grants?|sandbox|credentials?)(?:[/.-]|$)/u,
    "permission or security surface",
  ],
  [/native|\.(?:rs|node)$|(?:^|\/)(?:Cargo|Dockerfile)/u, "native or packaging input"],
  [
    /^tests\/(?:consumer|fixtures|helpers)\/|^test\/(?:harness|helpers|setup)|^bench\/|(?:^|\/)(?:setup|global-setup|harness)[^/]*\.ts$/u,
    "shared test infrastructure or packaging check",
  ],
];

export function wideningReason(path) {
  return WIDENING.find(([pattern]) => pattern.test(path))?.[1];
}

export async function relatedTests(request) {
  const root = realpathSync(request.root);
  const require = createRequire(resolve(root, "package.json"));
  const vitestNode = require.resolve("vitest/node");
  const { createVitest, parseAst } = await import(pathToFileURL(vitestNode).href);
  // vite is vitest's dependency, not the root's, so a strict install only exposes it from there.
  const Vite = await import(pathToFileURL(createRequire(vitestNode).resolve("vite")).href);
  const selected = new Set();
  const reachable = new Set(
    [...request.changed, ...(request.scanFiles ?? [])].map((file) => safePath(root, file)),
  );
  const problems = [];
  for (const config of request.configs) {
    safePath(root, config);
    const projectRoot = dirname(resolve(root, config));
    const previousCwd = process.cwd();
    process.chdir(projectRoot);
    let ctx;
    try {
      ctx = await createVitest(
        "test",
        {
          root: projectRoot,
          config: resolve(root, config),
          related: request.changed.map((p) => resolve(root, safePath(root, p))),
          configLoader: "native",
          watch: false,
          run: true,
          cache: false,
          maxWorkers: 1,
          fileParallelism: false,
        },
        { cacheDir: request.cacheDir },
      );
      const specs = await ctx.getRelevantTestSpecifications();
      for (const spec of specs) {
        selected.add(safePath(root, spec.moduleId));
        const graph = spec.project.vite.environments.ssr.moduleGraph;
        const queue = [...(graph.getModulesByFile(spec.moduleId) ?? [])];
        const seen = new Set();
        for (let index = 0; index < queue.length; index++) {
          const module = queue[index];
          if (seen.has(module)) continue;
          seen.add(module);
          if (module.file && !module.file.includes("/node_modules/"))
            reachable.add(safePath(root, module.file));
          for (const imported of module.importedModules) queue.push(imported);
          if (seen.size > 5000)
            throw new Error("affected graph exceeds supported bounded selection");
        }
      }
    } finally {
      try {
        if (ctx) await ctx.close();
      } finally {
        process.chdir(previousCwd);
      }
    }
  }
  for (const file of [...reachable].toSorted(compare)) {
    const safe = safePath(root, file);
    if (!/\.(?:ts|tsx|js|mjs|cjs)$/u.test(safe)) {
      problems.push(`unsupported reachable input: ${safe}`);
      continue;
    }
    const transformed = await Vite.transformWithOxc(
      readFileSync(resolve(root, safe), "utf8"),
      safe,
    );
    const ast = parseAst(transformed.code);
    const visit = (node) => {
      if (!node || typeof node !== "object") return;
      const specifier =
        node.type === "ImportDeclaration" ||
        node.type === "ExportNamedDeclaration" ||
        node.type === "ExportAllDeclaration"
          ? node.source?.value
          : node.type === "ImportExpression" && node.source?.type === "Literal"
            ? node.source.value
            : undefined;
      if (
        typeof specifier === "string" &&
        (specifier.startsWith(".") || isAbsolute(specifier) || specifier.startsWith("file:"))
      ) {
        try {
          if (specifier.startsWith("file:")) throw new Error("file URL loading");
          safePath(root, resolve(dirname(resolve(root, safe)), specifier));
        } catch {
          problems.push(`external local import: ${safe}`);
        }
      }
      if (
        node.type === "ImportDeclaration" &&
        [
          "node:fs",
          "node:fs/promises",
          "fs",
          "fs/promises",
          "node:child_process",
          "child_process",
        ].includes(node.source?.value)
      )
        problems.push(`filesystem or subprocess coupling: ${safe}`);
      if (
        node.type === "ImportExpression" &&
        (node.source?.type !== "Literal" || typeof node.source.value !== "string")
      )
        problems.push(`computed import: ${safe}`);
      if (
        node.type === "CallExpression" &&
        node.callee?.type === "Identifier" &&
        ["require", "createRequire"].includes(node.callee.name)
      )
        problems.push(`runtime require: ${safe}`);
      if (node.type === "MemberExpression" && node.object?.type === "MetaProperty")
        problems.push(`import.meta-dependent loading: ${safe}`);
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) for (const child of value) visit(child);
        else if (value && typeof value === "object") visit(value);
      }
    };
    visit(ast);
  }
  return {
    files: [...selected].toSorted(compare),
    reachableFiles: [...reachable].toSorted(compare),
    broaderQualificationRequired: problems.length > 0,
    reasons: [...new Set(problems)].toSorted(compare),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "--select") {
  try {
    const request = JSON.parse(readFileSync(0, "utf8"));
    console.log("AFFECTED_SELECTION=" + JSON.stringify(await relatedTests(request)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}

// Direct-child supervision only: the deadline kills the spawned process, never a process group or a
// remembered PID, and descendant cleanup is NOT claimed. Callers must treat any failure, signal or
// timeout as a failed (not skipped or passing) phase.
export function runBounded(command, args, options = {}) {
  const env = { ...(options.env ?? process.env) };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env,
    input: options.input,
    encoding: "utf8",
    shell: false,
    timeout: options.timeout ?? 120000,
    killSignal: "SIGKILL",
    maxBuffer: 2 * 1024 * 1024,
  });
  if (result.error || result.signal || result.status !== 0) {
    throw new Error(
      `command failed: ${command}; status=${result.status}; signal=${result.signal}; error=${result.error?.message ?? "none"}\n${`${result.stdout ?? ""}${result.stderr ?? ""}`.slice(-8192)}`,
    );
  }
  return result.stdout;
}

// The existing selected-test runner owns its deadline and detached children; never kill its cleanup owner.
export function runSelectedSupervisor(command, args, cwd, timeout) {
  const result = spawnSync(command, args, {
    cwd,
    timeout,
    env: process.env,
    stdio: "inherit",
    shell: false,
  });
  if (result.error || result.signal || result.status !== 0)
    throw new Error(
      `selected supervisor failed: ${result.error?.message ?? result.signal ?? result.status}`,
    );
}

export function selectTests(root, configs, changed, scanFiles) {
  const cacheDir = mkdtempSync(join(tmpdir(), "affected-selection-"));
  try {
    const output = runBounded(process.execPath, [fileURLToPath(import.meta.url), "--select"], {
      cwd: root,
      timeout: 30000,
      input: JSON.stringify({ root, configs, changed, scanFiles, cacheDir }),
    });
    const receipt = output.split("\n").find((entry) => entry.startsWith("AFFECTED_SELECTION="));
    if (!receipt) throw new Error("resolver returned no selection receipt");
    return JSON.parse(receipt.slice("AFFECTED_SELECTION=".length));
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
}

export function sourceFiles(root, directories) {
  const files = [];
  const walk = (directory) => {
    if (!existsSync(resolve(root, directory))) return;
    for (const entry of readdirSync(resolve(root, directory), { withFileTypes: true }).toSorted(
      (a, b) => compare(a.name, b.name),
    )) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink())
        throw new Error(`source symlink requires broader qualification: ${path}`);
      if (
        entry.isDirectory() &&
        !["node_modules", "dist", ".git", ".worktrees", ".cache"].includes(entry.name)
      )
        walk(path);
      else if (entry.isFile() && /\.(?:ts|tsx|js|mjs|cjs)$/u.test(path))
        files.push(safePath(root, path));
    }
  };
  for (const directory of directories) walk(directory);
  return [...new Set(files)].toSorted(compare);
}
