import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function selectedSetupFiles(setupFiles, rootReal, files) {
  const sharedHarnessSetup = resolve(
    fileURLToPath(new URL("../test/harness.setup.ts", import.meta.url)),
  );
  const requiresSharedHarnessCleanup = files.some((file) =>
    ["test/harness.test.ts", "test/profile-config-trust.test.ts"].includes(file),
  );
  return setupFiles.filter(
    (setup) => resolve(rootReal, setup) !== sharedHarnessSetup || requiresSharedHarnessCleanup,
  );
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
  const observedInputs = new Map();
  function recordModule(id, source) {
    let identity = id;
    let kind = "virtual";
    let bytes = Buffer.from(source ?? id);
    const candidate = id.split("?", 1)[0];
    if (isAbsolute(candidate) && existsSync(candidate) && statSync(candidate).isFile()) {
      identity = realpathSync(candidate);
      kind = "file";
      bytes = readFileSync(identity);
    } else if (id.startsWith("node:")) {
      kind = "runtime-module";
      bytes = Buffer.from(
        `${id}\n${process.version}\n${process.versions.modules}\n${process.versions.napi}`,
      );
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
        try {
          const resolved = await this.resolve(source, importer, { skipSelf: true });
          if (resolved?.id) recordModule(resolved.id);
        } catch {
          // Failed optional resolutions have no executed module to fingerprint.
        }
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
    root: rootReal,
    cacheDir: resolve(temp, "vite-cache"),
    test: {
      ...test,
      include: includes,
      setupFiles: selectedSetupFiles(test.setupFiles ?? [], rootReal, files),
      fileParallelism: false,
      maxWorkers: 1,
      minWorkers: 1,
      maxConcurrency: 1,
      testTimeout: 5000,
      hookTimeout: 10000,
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

export default await createSelectedConfig();
