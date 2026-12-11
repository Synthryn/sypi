import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import * as nodeModule from "node:module";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { types } from "node:util";
import { isMainThread, threadId } from "node:worker_threads";

const REPOSITORY_ROOT = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const { isBuiltin, syncBuiltinESMExports } = nodeModule;
const NATIVE_TOOL_ROUTE = process.env["SYPI_SELECTED_RUNNER_KIND"] === "native-tool-vitest";
const STARTUP_KEY = Symbol.for("sypi.selected.native-tool-startup");

function appendStartup(item) {
  const path = process.env["SYPI_SELECTED_INPUTS"];
  const line = `${JSON.stringify(item)}\n`;
  if (!path || statSync(path).size + Buffer.byteLength(line) > 4 * 1024 * 1024)
    throw new Error("native-tool startup receipt unavailable or oversized");
  appendFileSync(path, line);
}

function startNativeToolCollection() {
  if (typeof nodeModule.registerHooks !== "function")
    throw new Error("synchronous startup interception unavailable");
  const preload = fileURLToPath(import.meta.url);
  if (!process.execArgv.some((arg, i, argv) => arg === "--import" && argv[i + 1] === preload))
    throw new Error("native-tool early preload is missing");
  const worker = process.env["SYPI_SELECTED_BOOTSTRAP_WORKER"] ?? "main";
  const prepared = new Map(
    JSON.parse(readFileSync(process.env["SYPI_SELECTED_EXTERNAL_INPUTS"], "utf8")).map((item) => [
      item.id,
      item.sha256,
    ]),
  );
  const nativeTools = new Map(
    JSON.parse(readFileSync(process.env["SYPI_SELECTED_NATIVE_TOOLS"], "utf8")).map((item) => [
      item.id,
      item.sha256,
    ]),
  );
  process.on("worker", (child) => {
    const childThreadId = child.threadId;
    const identity = {
      worker,
      pid: process.pid,
      parentThreadId: threadId,
      threadId: childThreadId,
    };
    appendStartup({ kind: "bootstrap-event", event: "thread-created", ...identity });
    child.once("exit", (code) => {
      appendStartup({ kind: "bootstrap-event", event: "thread-exit", ...identity, code });
    });
  });
  const observed = new Map();
  const executedSources = new Map();
  function recordFile(path, source, format) {
    const id = realpathSync(path);
    const bytes = readFileSync(id);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const fromRoot = relative(REPOSITORY_ROOT, id);
    if (
      (fromRoot.startsWith(`..${sep}`) ||
        isAbsolute(fromRoot) ||
        fromRoot.split(sep).includes("node_modules")) &&
      prepared.get(id) !== sha256
    )
      throw new Error(`startup input lacks frozen prepared identity: ${id}`);
    if (id.endsWith(".node") && nativeTools.get(id) !== sha256)
      throw new Error(`unexpected native tool input: ${id}`);
    const prior = observed.get(id);
    if (prior && prior !== sha256) throw new Error(`startup input changed: ${id}`);
    let sourceBinding;
    if (source !== undefined) {
      const loadedSourceSha256 = createHash("sha256").update(source).digest("hex");
      let expected = sha256;
      let sourceContract = "raw";
      // Node 22 defers format detection for untyped CommonJS .js loads.
      const deferredFormat =
        format === undefined && process.version === "v22.23.2" && id.endsWith(".js");
      const loadedFormat = deferredFormat ? "node22.23.2-deferred" : format;
      if (/\.(?:ts|mts|cts)$/u.test(id)) {
        if (process.version !== "v22.23.2" || typeof nodeModule.stripTypeScriptTypes !== "function")
          throw new Error(`pinned Node type-strip contract unavailable: ${id}`);
        expected = createHash("sha256")
          .update(nodeModule.stripTypeScriptTypes(bytes.toString("utf8"), { mode: "strip" }))
          .digest("hex");
        const typed = format === "module-typescript" || format === "commonjs-typescript";
        if (
          !(typed && loadedSourceSha256 === sha256) &&
          !(
            (typed || format === "module" || format === "commonjs") &&
            loadedSourceSha256 === expected
          )
        )
          throw new Error(`unexplained startup loader output: ${id}`);
        sourceContract = "node22.23.2-strip";
      } else if (
        loadedSourceSha256 !== sha256 ||
        (!["module", "commonjs", "json"].includes(format) && !deferredFormat)
      ) {
        throw new Error(`unexplained startup loader output: ${id}`);
      }
      const priorExecuted = executedSources.get(id);
      if (priorExecuted && priorExecuted !== expected)
        throw new Error(`conflicting executed startup source: ${id}`);
      executedSources.set(id, expected);
      sourceBinding = {
        loadedSourceSha256,
        executedSourceSha256: expected,
        sourceContract,
        loadedFormat,
      };
    }
    if (!prior || source !== undefined) {
      observed.set(id, sha256);
      if (observed.size > 5000) throw new Error("native-tool startup exceeded 5000 inputs");
      appendStartup({
        id,
        sha256,
        kind: "file",
        startupWorker: worker,
        startupPid: process.pid,
        startupThreadId: threadId,
        ...sourceBinding,
      });
    }
    return { id, sha256 };
  }
  function verifyLoaded(url, loaded) {
    if (!url.startsWith("file:")) {
      if (
        !isBuiltin(url) ||
        loaded.format !== "builtin" ||
        (loaded.source !== null && loaded.source !== undefined)
      )
        throw new Error(`startup loader has no frozen source contract: ${url}`);
      return loaded;
    }
    const identity = recordFile(fileURLToPath(url));
    if (identity.id.endsWith(".node")) {
      if (loaded.format !== "addon" || (loaded.source !== null && loaded.source !== undefined))
        throw new Error(`unexplained native addon loader output: ${identity.id}`);
    } else {
      if (loaded.source === null || loaded.source === undefined)
        throw new Error(`startup loaded source unavailable: ${identity.id}`);
      let source;
      if (typeof loaded.source === "string") source = Buffer.from(loaded.source);
      else if (ArrayBuffer.isView(loaded.source))
        source = Buffer.from(
          new Uint8Array(loaded.source.buffer, loaded.source.byteOffset, loaded.source.byteLength),
        );
      else if (types.isAnyArrayBuffer(loaded.source))
        source = Buffer.from(new Uint8Array(loaded.source));
      else throw new Error(`unsupported startup source representation: ${identity.id}`);
      recordFile(identity.id, source, loaded.format);
      return { ...loaded, source };
    }
    return loaded;
  }
  const registerHooks = nodeModule.registerHooks;
  registerHooks({
    load(url, context, nextLoad) {
      const before = url.startsWith("file:") ? recordFile(fileURLToPath(url)) : undefined;
      const loaded = nextLoad(url, context);
      if (
        before &&
        createHash("sha256").update(readFileSync(before.id)).digest("hex") !== before.sha256
      )
        throw new Error(`startup input changed while loading: ${before.id}`);
      return verifyLoaded(url, loaded);
    },
  });
  // Later hooks run outside earlier hooks; verify their final returned output.
  nodeModule.default.registerHooks = (options) =>
    registerHooks({
      ...options,
      load(url, context, nextLoad) {
        return verifyLoaded(
          url,
          options.load ? options.load(url, context, nextLoad) : nextLoad(url, context),
        );
      },
    });
  nodeModule.default.register = () => {
    throw new Error("asynchronous startup loaders are unsupported by the named native-tool route");
  };
  const originalDlopenDescriptor = Reflect.getOwnPropertyDescriptor(process, "dlopen");
  const originalDlopen = originalDlopenDescriptor?.value;
  if (typeof originalDlopen !== "function") throw new Error("native tool loader unavailable");
  process.dlopen = function (module, filename, flags) {
    const identity = recordFile(filename);
    if (nativeTools.get(identity.id) !== identity.sha256)
      throw new Error(`unexpected native tool input: ${identity.id}`);
    let result;
    try {
      result = Reflect.apply(originalDlopen, this, [module, filename, flags]);
    } catch (error) {
      appendStartup({
        kind: "bootstrap-event",
        event: "native-load-failed",
        worker,
        pid: process.pid,
        threadId,
        ...identity,
      });
      throw error;
    }
    if (createHash("sha256").update(readFileSync(identity.id)).digest("hex") !== identity.sha256)
      throw new Error(`native tool changed during load: ${identity.id}`);
    const shared = process.report.getReport().sharedObjects;
    if (
      !Array.isArray(shared) ||
      shared.some((path) => path.endsWith(".node") && !nativeTools.has(realpathSync(path)))
    )
      throw new Error("native tool load census missing or unexpected");
    appendStartup({
      kind: "bootstrap-event",
      event: "native-loaded",
      worker,
      pid: process.pid,
      threadId,
      ...identity,
    });
    return result;
  };
  syncBuiltinESMExports();
  appendStartup({
    kind: "bootstrap-event",
    event: isMainThread ? "handshake" : "thread-start",
    worker,
    pid: process.pid,
    threadId,
    node: process.version,
    modules: process.versions.modules,
    napi: process.versions.napi,
  });
  globalThis[STARTUP_KEY] = true;
  if (isMainThread && worker !== "main") {
    if (typeof process.send !== "function")
      throw new Error("native-tool worker handshake IPC missing");
    process.send({ sypiNativeToolHandshake: worker, pid: process.pid });
  }
}

if (NATIVE_TOOL_ROUTE && !globalThis[STARTUP_KEY]) startNativeToolCollection();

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

  let nativePool;
  if (NATIVE_TOOL_ROUTE) {
    if (!globalThis[STARTUP_KEY]) throw new Error("native-tool preload handshake is missing");
    const { ForksPoolWorker } = await import("vitest/node");
    if (typeof ForksPoolWorker !== "function")
      throw new Error("public default fork worker unavailable");
    class NativeToolForksPoolWorker extends ForksPoolWorker {
      name = "sypi-native-tool-forks";
    }
    let workerCount = 0;
    nativePool = {
      name: "sypi-native-tool-forks",
      createPoolWorker(options) {
        const workerId = `worker-${++workerCount}`;
        const worker = new NativeToolForksPoolWorker({
          ...options,
          execArgv: ["--import", fileURLToPath(import.meta.url)],
          env: {
            ...options.env,
            SYPI_SELECTED_RUNNER_KIND: "native-tool-vitest",
            SYPI_SELECTED_INPUTS: inputReceipt,
            SYPI_SELECTED_EXTERNAL_INPUTS: process.env["SYPI_SELECTED_EXTERNAL_INPUTS"],
            SYPI_SELECTED_NATIVE_TOOLS: process.env["SYPI_SELECTED_NATIVE_TOOLS"],
            SYPI_SELECTED_BOOTSTRAP_WORKER: workerId,
          },
        });
        const start = worker.start.bind(worker);
        worker.start = async () => {
          appendStartup({ kind: "bootstrap-event", event: "created", worker: workerId });
          await start();
          // The public default start only spawns; IPC proves preload completion.
          await new Promise((resolveHandshake, rejectHandshake) => {
            let settled = false;
            const timer = setTimeout(
              () => finish(new Error("native-tool worker preload handshake is missing")),
              5000,
            );
            function finish(error) {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              worker.off("message", observe);
              worker.off("error", failed);
              if (error) rejectHandshake(error);
              else resolveHandshake();
            }
            function failed(error) {
              finish(error);
            }
            function observe(message) {
              if (message?.sypiNativeToolHandshake !== workerId) return;
              try {
                if (statSync(inputReceipt).size > 4 * 1024 * 1024)
                  throw new Error("native-tool startup receipt oversized");
                const events = readFileSync(inputReceipt, "utf8")
                  .split("\n")
                  .filter(Boolean)
                  .map((line) => JSON.parse(line));
                if (
                  events.filter(
                    (event) =>
                      event.kind === "bootstrap-event" &&
                      event.event === "handshake" &&
                      event.worker === workerId &&
                      event.pid === message.pid,
                  ).length !== 1
                )
                  throw new Error("native-tool worker preload handshake is missing");
                finish();
              } catch (error) {
                finish(error);
              }
            }
            worker.on("message", observe);
            worker.on("error", failed);
          });
        };
        return worker;
      },
    };
  }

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
      testTimeout: 5000,
      hookTimeout: 10000,
      teardownTimeout: 10000,
      retry: 0,
      watch: false,
      allowOnly: false,
      passWithNoTests: false,
      cache: false,
      ...(nativePool
        ? { pool: nativePool, execArgv: ["--import", fileURLToPath(import.meta.url)] }
        : {}),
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
