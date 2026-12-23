import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPOSITORY_ROOT = realpathSync(fileURLToPath(new URL("..", import.meta.url)));

// Code under test may catch a refusal and carry on, so each one is also recorded for the
// harness, which fails the run on any.
function refuse(reason, identity) {
  const refusals = process.env["SYPI_SELECTED_REFUSALS"];
  if (refusals) appendFileSync(refusals, `${JSON.stringify({ reason, identity })}\n`);
  throw new Error(`${reason}: ${identity}`);
}

async function createSelectedConfig() {
  const configPath = process.env["SYPI_SELECTED_CONFIG"];
  const root = process.env["SYPI_SELECTED_ROOT"];
  const filesValue = process.env["SYPI_SELECTED_FILES"];
  const reportFile = process.env["SYPI_SELECTED_REPORT"];
  const inputReceipt = process.env["SYPI_SELECTED_INPUTS"];
  const temp = process.env["SYPI_SELECTED_TEMP"];
  const processScope = process.env["SYPI_SELECTED_PROCESS_SCOPE"];
  if (!configPath || !root || !filesValue || !reportFile || !inputReceipt || !temp) {
    return undefined;
  }
  if (processScope !== "group")
    throw new Error("selected-test config requires reviewed group scope");

  const configModule = await import(pathToFileURL(realpathSync(configPath)).href);
  const base =
    typeof configModule.default === "function"
      ? await configModule.default({
          command: "serve",
          mode: "test",
          isSsrBuild: false,
          isPreview: false,
        })
      : configModule.default;
  if (!base || typeof base !== "object") throw new Error("selected-test config source is invalid");

  const files = JSON.parse(filesValue);
  if (
    !Array.isArray(files) ||
    files.length === 0 ||
    files.some((file) => typeof file !== "string")
  ) {
    throw new Error("selected-test config received an empty or invalid file set");
  }
  const rootReal = realpathSync(root);
  const includes = files.map((file) => {
    const selected = resolve(rootReal, file);
    const fromRoot = relative(rootReal, selected);
    if (
      fromRoot === "" ||
      fromRoot.startsWith(`..${sep}`) ||
      fromRoot === ".." ||
      isAbsolute(fromRoot)
    ) {
      throw new Error("selected-test config file is outside its runner root");
    }
    return file.replace(/[\\*?[\]{}!]/gu, "\\$&");
  });

  const caseName = process.env["SYPI_SELECTED_CASE"];
  const test = base.test ?? {};
  const runnerDirectory = dirname(realpathSync(process.env["SYPI_SELECTED_RUNNER"]));
  const preparedInputs = new Set(
    JSON.parse(readFileSync(process.env["SYPI_SELECTED_EXTERNAL_INPUTS"], "utf8")).map(
      (item) => item.id,
    ),
  );
  const baseAliases = base.resolve?.alias ?? [];
  const aliases = Array.isArray(baseAliases)
    ? baseAliases
    : Object.entries(baseAliases).map(([find, replacement]) => ({ find, replacement }));
  const observedInputs = new Map();
  function recordModule(id, source, external = false) {
    let identity = id;
    let kind = "virtual";
    let bytes = Buffer.from(source ?? id);
    const candidate = id.startsWith("file:") ? fileURLToPath(id) : id.split("?", 1)[0];
    if (isAbsolute(candidate)) {
      if (!existsSync(candidate) || !statSync(candidate).isFile())
        throw new Error(`selected input is not an available file: ${candidate}`);
      identity = realpathSync(candidate);
      kind = "file";
      bytes = readFileSync(identity);
      const fromRunner = relative(runnerDirectory, identity);
      const runnerInput =
        fromRunner !== ".." && !fromRunner.startsWith(`..${sep}`) && !isAbsolute(fromRunner);
      if (
        (external ||
          identity.endsWith(".cjs") ||
          identity.includes(`${sep}node_modules${sep}`) ||
          relative(REPOSITORY_ROOT, identity).startsWith(`..${sep}`)) &&
        !runnerInput &&
        !preparedInputs.has(identity)
      ) {
        refuse("external input lacks reviewed prepared closure", identity);
      }
    } else if (isBuiltin(id)) {
      identity = id.startsWith("node:") ? id : `node:${id}`;
      kind = "runtime-module";
      bytes = Buffer.from(
        `${identity}\n${process.version}\n${process.versions.modules}\n${process.versions.napi}`,
      );
    } else if (source === undefined) {
      // Virtual source identity is available only at transformation, not resolution.
      return;
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const prior = observedInputs.get(identity);
    if (prior) {
      if (prior.sha256 !== sha256)
        throw new Error(`selected input changed during resolution: ${identity}`);
      return;
    }
    if (observedInputs.size >= 5000)
      throw new Error("selected import closure exceeded 5000 modules");
    const item = { id: identity, sha256, kind };
    observedInputs.set(identity, item);
    appendFileSync(inputReceipt, `${JSON.stringify(item)}\n`);
  }
  const inputPlugin = {
    name: "sypi-selected-input-identity",
    enforce: "pre",
    async resolveId(source, importer) {
      if (importer) {
        const resolved = await this.resolve(source, importer, { skipSelf: true });
        if (
          resolved?.external &&
          !isBuiltin(resolved.id) &&
          !isAbsolute(resolved.id) &&
          !resolved.id.startsWith("file:")
        )
          refuse("external input has no prepared file identity", resolved.id);
        if (resolved?.id) recordModule(resolved.id, undefined, Boolean(resolved.external));
      }
      return null;
    },
    transform(source, id) {
      recordModule(id, source);
      return null;
    },
  };
  if (base.plugins !== undefined && !Array.isArray(base.plugins)) {
    throw new Error("selected-test does not admit function-shaped Vite plugins");
  }
  return {
    ...base,
    plugins: [...(base.plugins ?? []), inputPlugin],
    resolve: {
      ...base.resolve,
      alias: [
        { find: /^vitest$/u, replacement: resolve(runnerDirectory, "dist/index.js") },
        ...aliases,
      ],
    },
    root: rootReal,
    cacheDir: resolve(temp, "vite-cache"),
    test: {
      ...test,
      include: includes,
      fileParallelism: false,
      maxWorkers: 1,
      minWorkers: 1,
      maxConcurrency: 1,
      testTimeout: 60000,
      hookTimeout: 60000,
      teardownTimeout: 10000,
      retry: 0,
      watch: false,
      allowOnly: false,
      passWithNoTests: false,
      cache: false,
      reporters: [["json", { outputFile: reportFile }]],
      silent: "passed-only",
      ...(caseName
        ? {
            testNamePattern: new RegExp(
              `^${caseName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}$`,
              "u",
            ),
          }
        : {}),
      env: { ...test.env, SYPI_OFFLINE: "1", SYPI_CREDENTIAL_STORE: "file" },
    },
  };
}

export default createSelectedConfig;
