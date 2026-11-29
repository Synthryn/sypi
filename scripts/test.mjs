#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as nodeModule from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = realpathSync(join(SCRIPT_DIR, ".."));
const VITEST = join(ROOT, "node_modules", "vitest", "vitest.mjs");
const TEST_CONFIG = join(SCRIPT_DIR, "test.config.mjs");
const HELPER = fileURLToPath(import.meta.url);
const MAX_DEADLINE_MS = 120_000;
const DIAGNOSTIC_LIMIT = 16 * 1024;
const MAX_REPORT_BYTES = 4 * 1024 * 1024;
const MAX_INPUT_RECEIPT_BYTES = 4 * 1024 * 1024;
const FINAL_VERIFICATION_RESERVE_MS = 500;

function fail(message) {
  throw new Error(`selected-test: ${message}`);
}

function parseArgs(args) {
  const files = [];
  let caseName;
  let processScope;
  let externalInputsFile;
  let runnerKind = "ordinary";
  let nativeInputsFile;
  let deadlineMs = MAX_DEADLINE_MS;
  for (let i = 0; i < args.length; i++) {
    const option = args[i];
    if (option === "--files") {
      const file = args[++i];
      if (!file || file.startsWith("--")) fail("--files requires a literal test file");
      files.push(file);
    } else if (option === "--case") {
      if (caseName !== undefined) fail("--case may be supplied only once");
      caseName = args[++i];
      if (!caseName?.trim()) fail("--case must be a non-empty full test name");
    } else if (option === "--process-scope") {
      if (processScope !== undefined) fail("--process-scope may be supplied only once");
      processScope = args[++i];
    } else if (option === "--external-inputs") {
      if (externalInputsFile !== undefined) fail("--external-inputs may be supplied only once");
      externalInputsFile = args[++i];
      if (!externalInputsFile || externalInputsFile.startsWith("--"))
        fail("--external-inputs requires a reviewed prepared closure file");
    } else if (option === "--runner") {
      if (runnerKind !== "ordinary") fail("--runner may be supplied only once");
      runnerKind = args[++i];
      if (runnerKind !== "native-tool-vitest") fail("unsupported named runner");
    } else if (option === "--native-tool-inputs") {
      if (nativeInputsFile !== undefined) fail("--native-tool-inputs may be supplied only once");
      nativeInputsFile = args[++i];
      if (!nativeInputsFile || nativeInputsFile.startsWith("--"))
        fail("--native-tool-inputs requires a reviewed prepared closure file");
    } else if (option === "--deadline-ms") {
      const raw = args[++i];
      if (!/^[1-9]\d*$/u.test(raw ?? "")) fail("--deadline-ms must be a positive integer");
      deadlineMs = Number(raw);
      if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1000 || deadlineMs > MAX_DEADLINE_MS) {
        fail(`--deadline-ms must be between 1000 and ${MAX_DEADLINE_MS}`);
      }
    } else {
      fail(`unsupported option ${option}`);
    }
  }
  if (processScope !== "group")
    fail("--process-scope group is required; other process boundaries are unsupported");
  if (files.length === 0) fail("at least one --files selection is required");
  if ((runnerKind === "native-tool-vitest") !== (nativeInputsFile !== undefined))
    fail("named native-tool runner requires its separate frozen native-tool inputs");
  return {
    files,
    caseName,
    deadlineMs,
    processScope,
    externalInputsFile,
    runnerKind,
    nativeInputsFile,
  };
}

function isWithin(root, path) {
  const pathFromRoot = relative(root, path);
  return pathFromRoot === "" || (!pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== "..");
}

function configFor(pathFromRoot) {
  if (pathFromRoot.startsWith("test/")) {
    return { id: "root", root: ROOT, config: join(ROOT, "vitest.config.ts"), runner: VITEST };
  }
  if (
    [
      "packages/protocol/src/",
      "packages/runtime/src/",
      "packages/client/src/",
      "packages/plugin-sdk/src/",
      "tests/consumer/",
      "tests/platform/",
      "tests/integration/",
      "bench/",
      "plugins/memory/test/",
      "plugins/notifications/test/",
      "plugins/goal/test/",
      "plugins/plan/test/",
      "plugins/browser/test/",
      "plugins/search-fetch/test/",
      "plugins/subagents/test/",
      "plugins/code-intelligence/test/",
      "plugins/reducer/test/",
      "plugins/data-explorer/test/",
      "plugins/search-replace/test/",
      "plugins/scratchpad/test/",
      "plugins/local-models/test/",
      "plugins/a11y-audit/test/",
      "plugins/db-migrations/test/",
      "plugins/graphql/test/",
      "plugins/code-metrics/test/",
      "plugins/bundle-size/test/",
      "plugins/log-tail/test/",
      "plugins/port-manager/test/",
      "plugins/env-doctor/test/",
      "plugins/docs-preview/test/",
      "plugins/dep-graph/test/",
      "plugins/benchmarks/test/",
      "plugins/regex-lab/test/",
      "plugins/code-tour/test/",
      "plugins/scheduler/test/",
      "plugins/prose-lint/test/",
      "plugins/mcp-market/test/",
      "plugins/docs-gen/test/",
      "plugins/secrets-scan/test/",
      "plugins/api-mock/test/",
      "plugins/git-graph/test/",
      "plugins/error-tracker/test/",
      "plugins/openapi/test/",
      "plugins/web-preview/test/",
      "plugins/licenses/test/",
      "plugins/env-files/test/",
      "plugins/revert/test/",
      "plugins/profiler/test/",
      "plugins/coverage/test/",
      "plugins/cloud/test/",
      "plugins/terraform/test/",
      "plugins/experiments/test/",
      "plugins/i18n/test/",
      "plugins/logs-search/test/",
      "plugins/screenshot/test/",
      "plugins/dep-updates/test/",
      "plugins/release-notes/test/",
      "plugins/snippets/test/",
      "plugins/research/test/",
      "plugins/todo-scan/test/",
      "plugins/docs-lookup/test/",
      "plugins/linear/test/",
      "plugins/slack/test/",
      "plugins/discord/test/",
      "plugins/notion/test/",
      "plugins/gitlab/test/",
      "plugins/bitbucket/test/",
      "plugins/incidents/test/",
      "plugins/asana/test/",
      "plugins/clickup/test/",
      "plugins/todoist/test/",
      "plugins/airtable/test/",
      "plugins/confluence/test/",
      "plugins/deploy/test/",
      "plugins/jira/test/",
      "plugins/kubernetes/test/",
      "plugins/containers/test/",
      "plugins/output-styles/test/",
      "plugins/cost-guard/test/",
      "plugins/database/test/",
      "plugins/http-client/test/",
      "plugins/file-explorer/test/",
      "plugins/task-runner/test/",
      "plugins/plane/test/",
      "plugins/diagrams/test/",
      "plugins/test-runner/test/",
      "plugins/review/test/",
      "plugins/github/test/",
      "plugins/voice/test/",
      "plugins/notebook/test/",
      "plugins/init/test/",
      "plugins/auto-format/test/",
      "plugins/shell-hooks/test/",
      "plugins/checkpoints/test/",
      "plugins/stream-rules/test/",
      "plugins/debugger/test/",
      "plugins/security-scan/test/",
      "plugins/eval-kernel/test/",
      "plugins/skills-registry/test/",
      "plugins/advisor/test/",
      "plugins/image-gen/test/",
      "plugins/forgejo/test/",
      "plugins/ssh-hosts/test/",
      "plugins/reader-formats/test/",
      "plugins/git/test/",
      "plugins/export/test/",
      "plugins/theme-pack/test/",
      "plugins/status-styles/test/",
    ].some((root) => pathFromRoot.startsWith(root))
  ) {
    return { id: "s00", root: ROOT, config: join(ROOT, "vitest.base.ts"), runner: VITEST };
  }
  fail(`test root is not approved: ${pathFromRoot}`);
}

function resolveSelection(files) {
  const selected = [];
  const lanes = new Map();
  for (const input of files) {
    const path = resolve(ROOT, input);
    if (!isWithin(ROOT, path)) fail(`path is outside the repository: ${input}`);
    if (!existsSync(path)) {
      if (/[*?{}]/u.test(input)) fail(`glob selectors are not allowed: ${input}`);
      fail(`selected file does not exist: ${input}`);
    }
    if (!statSync(path).isFile()) fail(`directories and non-files are not allowed: ${input}`);
    const realPath = realpathSync(path);
    if (!isWithin(ROOT, realPath)) fail(`selected file resolves outside the repository: ${input}`);
    const pathFromRoot = relative(ROOT, realPath).split(sep).join("/");
    if (!pathFromRoot.endsWith(".test.ts")) {
      fail(`only Vitest .test.ts files are supported: ${pathFromRoot}`);
    }
    if (/(?:^|\/)(?:fixtures?|node_modules|\.worktrees)(?:\/|$)/u.test(pathFromRoot)) {
      fail(`fixtures and dependency/worktree copies are not selectable: ${pathFromRoot}`);
    }
    const lane = configFor(pathFromRoot);
    if (!existsSync(lane.config)) fail(`configured runner is unavailable: ${lane.config}`);
    if (!existsSync(lane.runner)) fail(`pinned Vitest runner is unavailable: ${lane.runner}`);
    if (lanes.size > 0 && !lanes.has(lane.id))
      fail("one invocation cannot mix runner configurations");
    lanes.set(lane.id, lane);
    if (selected.some((entry) => entry.path === realPath))
      fail(`duplicate file selection: ${pathFromRoot}`);
    selected.push({ path: realPath, pathFromRoot, lane });
  }
  return { selected, lane: lanes.values().next().value };
}

function hash(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function fingerprints(selected, lane) {
  const paths = new Set([
    ...selected.map((entry) => entry.path),
    lane.config,
    lane.runner,
    join(dirname(lane.runner), "package.json"),
    HELPER,
    join(ROOT, "package.json"),
    join(ROOT, "pnpm-lock.yaml"),
    join(ROOT, "vitest.base.ts"),
    TEST_CONFIG,
  ]);
  return new Map([...paths].filter(existsSync).map((path) => [path, hash(path)]));
}

function gitOutput(operation, args, deadlineAt, input) {
  const remaining = Math.floor(deadlineAt - performance.now() - FINAL_VERIFICATION_RESERVE_MS);
  if (remaining <= 0) fail(`candidate reconciliation deadline exhausted: ${operation}`);
  const result = spawnSync("git", ["-C", ROOT, ...args], {
    encoding: "utf8",
    input,
    maxBuffer: 4 * 1024 * 1024,
    timeout: remaining,
    env: process.env,
  });
  if (result.error || result.status !== 0) {
    fail(
      `candidate reconciliation unavailable: ${operation} (${result.error?.code ?? `exit ${result.status ?? "unknown"}`})`,
    );
  }
  return result.stdout;
}

function isDependencyPath(path) {
  return isWithin(ROOT, path) && /(?:^|\/)node_modules(?:\/|$)/u.test(relative(ROOT, path));
}

function inputCandidateStates(paths, deadlineAt) {
  const repoPaths = [
    ...new Set(
      paths
        .filter((path) => isWithin(ROOT, path) && !isDependencyPath(path))
        .map((path) => relative(ROOT, path)),
    ),
  ]
    .filter(Boolean)
    .toSorted((left, right) => {
      if (left < right) return -1;
      if (left > right) return 1;
      return 0;
    });
  if (repoPaths.length > 512) fail("candidate input closure exceeded 512 repository files");
  if (repoPaths.length === 0) return new Map();
  const pathspecs = repoPaths.map((path) => `:(literal)${path}`);
  const attributes = gitOutput(
    "attributes",
    ["check-attr", "-z", "--stdin", "filter"],
    deadlineAt,
    `${repoPaths.join("\0")}\0`,
  )
    .split("\0")
    .filter(Boolean);
  for (let i = 2; i < attributes.length; i += 3) {
    if (attributes[i] !== "unspecified" && attributes[i] !== "unset") {
      fail(`input has an unreviewed Git filter: ${attributes[i - 2]}`);
    }
  }
  const tracked = new Set(
    gitOutput("tracked-inputs", ["ls-files", "-z"], deadlineAt).split("\0").filter(Boolean),
  );
  const staged = new Set(
    gitOutput(
      "staged-inputs",
      ["diff", "--cached", "--name-only", "-z", "--", ...pathspecs],
      deadlineAt,
    )
      .split("\0")
      .filter(Boolean),
  );
  const unstaged = new Set(
    gitOutput("worktree-inputs", ["diff", "--name-only", "-z", "--", ...pathspecs], deadlineAt)
      .split("\0")
      .filter(Boolean),
  );
  const states = new Map();
  for (const path of repoPaths) {
    if (!tracked.has(path)) {
      states.set(join(ROOT, path), "untracked");
      continue;
    }
    if (staged.has(path) && unstaged.has(path)) {
      fail(`staged candidate differs from worktree input: ${path}`);
    }
    states.set(
      join(ROOT, path),
      staged.has(path) ? "staged" : unstaged.has(path) ? "worktree" : "head",
    );
  }
  return states;
}

function readPreparedInputs(path, nativeTools = false) {
  if (path === undefined) return [];
  if (!existsSync(path) || !statSync(path).isFile())
    fail("reviewed prepared closure file is unavailable");
  if (statSync(path).size > MAX_INPUT_RECEIPT_BYTES)
    fail(`prepared closure exceeded ${MAX_INPUT_RECEIPT_BYTES} bytes`);
  const inputs = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > 5000)
    fail("prepared closure must contain between 1 and 5000 file identities");
  const seen = new Set();
  return inputs.map((item) => {
    if (
      !item ||
      typeof item.id !== "string" ||
      !isAbsolute(item.id) ||
      typeof item.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(item.sha256)
    ) {
      fail("prepared closure requires absolute file paths and SHA-256 identities");
    }
    if (!existsSync(item.id) || !statSync(item.id).isFile() || realpathSync(item.id) !== item.id)
      fail(`prepared input is unavailable or not canonical: ${item.id}`);
    if (seen.has(item.id)) fail(`prepared input is duplicated: ${item.id}`);
    seen.add(item.id);
    if (nativeTools && !item.id.endsWith(".node"))
      fail(`native-tool closure requires an exact native addon: ${item.id}`);
    if (!nativeTools && item.id.endsWith(".node"))
      fail(`native artifact requires a named direct runner: ${item.id}`);
    if (hash(item.id) !== item.sha256) fail(`prepared input identity differs: ${item.id}`);
    return { id: item.id, sha256: item.sha256, kind: "file", preparedExternal: true };
  });
}

const threadKey = (event) => `${event.pid}:${event.threadId}`;

function readInputReceipt(path, baseline, deadlineAt, nativeTools = [], retirement) {
  if (!existsSync(path) || statSync(path).size === 0)
    fail("runner produced no import/setup receipt");
  if (statSync(path).size > MAX_INPUT_RECEIPT_BYTES)
    fail(`import/setup receipt exceeded ${MAX_INPUT_RECEIPT_BYTES} bytes`);
  const inputs = new Map();
  const bootstrap = [];
  const startupContexts = [];
  for (const line of readFileSync(path, "utf8").split("\n").filter(Boolean)) {
    const item = JSON.parse(line);
    if (item.kind === "bootstrap-event" && nativeTools.length > 0) {
      bootstrap.push(item);
      continue;
    }
    if (typeof item.id !== "string" || !/^[a-f0-9]{64}$/u.test(item.sha256)) {
      fail("runner produced an invalid import/setup identity");
    }
    if (item.startupWorker !== undefined) startupContexts.push(item);
    const prior = inputs.get(item.id);
    if (prior && prior.sha256 !== item.sha256) fail(`input changed during collection: ${item.id}`);
    if (item.loadedSourceSha256 !== undefined) {
      if (
        !/^[a-f0-9]{64}$/u.test(item.loadedSourceSha256) ||
        !/^[a-f0-9]{64}$/u.test(item.executedSourceSha256)
      )
        fail("runner produced an invalid executed source identity");
      if (prior?.executedSourceSha256 && prior.executedSourceSha256 !== item.executedSourceSha256)
        fail(`conflicting executed startup source across workers: ${item.id}`);
      let expected = item.sha256;
      if (
        item.sourceContract === "node22.23.2-strip" &&
        /\.(?:ts|mts|cts)$/u.test(item.id) &&
        process.version === "v22.23.2" &&
        typeof nodeModule.stripTypeScriptTypes === "function"
      ) {
        expected = createHash("sha256")
          .update(nodeModule.stripTypeScriptTypes(readFileSync(item.id, "utf8"), { mode: "strip" }))
          .digest("hex");
        const typed =
          item.loadedFormat === "module-typescript" || item.loadedFormat === "commonjs-typescript";
        if (
          !(typed && item.loadedSourceSha256 === item.sha256) &&
          !(
            (typed || item.loadedFormat === "module" || item.loadedFormat === "commonjs") &&
            item.loadedSourceSha256 === expected
          )
        )
          fail(`unexplained executed startup source: ${item.id}`);
      } else if (
        item.sourceContract !== "raw" ||
        item.loadedSourceSha256 !== expected ||
        (!["module", "commonjs", "json"].includes(item.loadedFormat) &&
          !(
            item.loadedFormat === "node22.23.2-deferred" &&
            process.version === "v22.23.2" &&
            item.id.endsWith(".js")
          ))
      ) {
        fail(`unexplained executed startup source: ${item.id}`);
      }
      if (item.executedSourceSha256 !== expected)
        fail(`executed startup source is not bound to reviewed input: ${item.id}`);
    }
    inputs.set(item.id, { ...prior, ...item });
  }
  for (const [id, sha256] of baseline) {
    if (!inputs.has(id)) inputs.set(id, { id, sha256, kind: "file" });
  }
  const inputPaths = [...inputs.keys()].filter(isAbsolute);
  const candidateStates = inputCandidateStates(inputPaths, deadlineAt);
  const receipt = [...inputs.values()].map((item) => {
    if (item.kind === "file") {
      if (!existsSync(item.id) || hash(item.id) !== item.sha256) {
        fail(`imported input changed or vanished during execution: ${item.id}`);
      }
      if (item.id.endsWith(".node")) item.nativeArtifact = true;
      if (
        item.nativeArtifact &&
        !nativeTools.some((native) => native.id === item.id && native.sha256 === item.sha256)
      )
        fail(`native artifact requires a named direct runner: ${item.id}`);
      const relativePath = relative(ROOT, item.id);
      if (
        isWithin(ROOT, item.id) &&
        !isDependencyPath(item.id) &&
        !item.preparedExternal &&
        /(?:^|\/)(?:dist|build|out|coverage)(?:\/|$)/u.test(relativePath)
      ) {
        fail(`generated output lacks prepared provenance: ${relativePath}`);
      }
    }
    return {
      ...item,
      candidate:
        candidateStates.get(item.id) ??
        (isDependencyPath(item.id)
          ? "dependency"
          : isWithin(ROOT, item.id)
            ? "generated"
            : "external"),
    };
  });
  if (nativeTools.length > 0) {
    const expected = new Set(["main"]);
    const handshakes = new Map();
    const threadCreated = new Map();
    const threadStarted = new Map();
    const threadExited = new Map();
    function validRuntime(event) {
      if (
        event.node !== process.version ||
        event.modules !== process.versions.modules ||
        event.napi !== process.versions.napi
      )
        fail("native-tool worker runtime identity differs");
    }
    for (const event of bootstrap) {
      if (typeof event.worker !== "string" || !/^(?:main|worker-[1-9]\d*)$/u.test(event.worker))
        fail("invalid native-tool worker identity");
      if (event.event === "created") {
        if (event.worker === "main" || expected.has(event.worker))
          fail("duplicate native-tool worker creation");
        expected.add(event.worker);
      } else if (event.event === "handshake") {
        if (!Number.isSafeInteger(event.pid) || event.pid <= 0 || handshakes.has(event.worker))
          fail("invalid or duplicate native-tool preload handshake");
        if (event.threadId !== 0) fail("invalid native-tool process-main identity");
        validRuntime(event);
        handshakes.set(event.worker, event);
      } else if (["thread-created", "thread-start", "thread-exit"].includes(event.event)) {
        if (
          !Number.isSafeInteger(event.pid) ||
          event.pid <= 0 ||
          !Number.isSafeInteger(event.threadId) ||
          event.threadId <= 0
        )
          fail("invalid native-tool thread identity");
        const records =
          event.event === "thread-created"
            ? threadCreated
            : event.event === "thread-start"
              ? threadStarted
              : threadExited;
        const key = threadKey(event);
        if (records.has(key)) fail("duplicate native-tool thread identity");
        if (event.event === "thread-start") validRuntime(event);
        else if (
          !Number.isSafeInteger(event.parentThreadId) ||
          event.parentThreadId < 0 ||
          event.parentThreadId === event.threadId
        )
          fail("invalid native-tool thread parent identity");
        if (event.event === "thread-exit" && !Number.isInteger(event.code))
          fail("invalid native-tool thread exit");
        records.set(key, event);
      } else if (event.event === "native-loaded") {
        if (!nativeTools.some((native) => native.id === event.id && native.sha256 === event.sha256))
          fail("unexpected native-tool load identity");
      } else {
        fail("unsupported native-tool bootstrap event");
      }
    }
    if (
      expected.size < 2 ||
      expected.size !== handshakes.size ||
      [...expected].some((worker) => !handshakes.has(worker))
    )
      fail("native-tool preload or worker handshake is missing");
    const processPids = new Set([...handshakes.values()].map((event) => event.pid));
    if (
      processPids.size !== handshakes.size ||
      handshakes.get("main").pid !== retirement?.runnerPid
    )
      fail("invalid native-tool process ownership");
    function admittedContext(worker, pid, id) {
      return (
        handshakes.get(worker)?.pid === pid &&
        (id === 0 || threadStarted.get(`${pid}:${id}`)?.worker === worker)
      );
    }
    for (const [key, created] of threadCreated) {
      const started = threadStarted.get(key);
      const exited = threadExited.get(key);
      if (
        !started ||
        started.worker !== created.worker ||
        !admittedContext(created.worker, created.pid, 0)
      )
        fail("native-tool thread early collection is missing or foreign");
      if (
        exited &&
        (exited.worker !== created.worker || exited.parentThreadId !== created.parentThreadId)
      )
        fail("native-tool thread exit ownership differs");
      if (!exited && retirement?.processGroupEmpty !== true)
        fail("native-tool thread retirement is unverified");
      // Start and creation appends race; validate the complete ancestry, not line order.
      const ancestors = new Set([key]);
      let parentId = created.parentThreadId;
      while (parentId !== 0) {
        const parentKey = `${created.pid}:${parentId}`;
        const parent = threadCreated.get(parentKey);
        if (
          !parent ||
          parent.worker !== created.worker ||
          !threadStarted.has(parentKey) ||
          ancestors.has(parentKey)
        )
          fail("native-tool thread parent is unwitnessed or cyclic");
        ancestors.add(parentKey);
        parentId = parent.parentThreadId;
      }
    }
    for (const key of [...threadStarted.keys(), ...threadExited.keys()]) {
      if (!threadCreated.has(key)) fail("unwitnessed native-tool thread identity");
    }
    for (const item of startupContexts) {
      if (!admittedContext(item.startupWorker, item.startupPid, item.startupThreadId))
        fail("unwitnessed native-tool startup context");
    }
    for (const event of bootstrap.filter((item) => item.event === "native-loaded")) {
      if (!admittedContext(event.worker, event.pid, event.threadId))
        fail("unwitnessed native-tool native load context");
    }
    if (
      !bootstrap.some(
        (event) =>
          event.event === "native-loaded" &&
          nativeTools.some((native) => native.id === event.id && native.sha256 === event.sha256),
      )
    )
      fail("named native-tool runner produced no actual native load receipt");
  }
  const digest = createHash("sha256")
    .update(JSON.stringify(nativeTools.length > 0 ? { receipt, bootstrap } : receipt))
    .digest("hex");
  return {
    receipt,
    digest,
    ...(nativeTools.length > 0
      ? {
          bootstrap,
          threadRetirement: bootstrap
            .filter((event) => event.event === "thread-start")
            .map((event) => ({
              worker: event.worker,
              pid: event.pid,
              threadId: event.threadId,
              basis: bootstrap.some(
                (exit) =>
                  exit.event === "thread-exit" &&
                  exit.pid === event.pid &&
                  exit.threadId === event.threadId,
              )
                ? "observed-worker-exit"
                : "containing-process-retired/process-group-empty;detached-escape-not-certified",
            })),
        }
      : {}),
  };
}

function compareFingerprints(before) {
  const changed = [];
  for (const [path, digest] of before) {
    if (!existsSync(path) || hash(path) !== digest) changed.push(relative(ROOT, path));
  }
  return changed;
}

function appendTail(current, chunk) {
  const next = Buffer.concat([current, chunk]);
  return next.length > DIAGNOSTIC_LIMIT ? next.subarray(next.length - DIAGNOSTIC_LIMIT) : next;
}

function groupExists(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    if (error?.code === "EPERM") return true;
    throw error;
  }
}

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error?.code !== "ESRCH") return { code: error?.code ?? "UNKNOWN", signal, target: -pid };
  }
}

function listDescendants(rootPid, timeoutMs = 750) {
  const ps = spawnSync(
    process.platform === "darwin" ? "/bin/ps" : "/usr/bin/ps",
    ["-A", "-o", "pid=,ppid=,pgid="],
    { encoding: "utf8", timeout: Math.floor(Math.max(1, timeoutMs)), maxBuffer: 1_000_000 },
  );
  if (ps.error || ps.status !== 0) {
    throw new Error(`process census unavailable: ${ps.error?.message ?? ps.stderr.trim()}`);
  }
  const byParent = new Map();
  for (const line of ps.stdout.split("\n")) {
    const [pid, ppid, pgid] = line.trim().split(/\s+/u).map(Number);
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) || !Number.isSafeInteger(pgid)) {
      continue;
    }
    const siblings = byParent.get(ppid) ?? [];
    siblings.push({ pid, pgid });
    byParent.set(ppid, siblings);
  }
  const descendants = [];
  const visited = new Set([rootPid]);
  const queue = [rootPid];
  while (queue.length > 0) {
    for (const child of byParent.get(queue.shift()) ?? []) {
      if (visited.has(child.pid)) continue;
      visited.add(child.pid);
      descendants.push(child);
      queue.push(child.pid);
    }
  }
  return descendants;
}

async function stopProcessTree(child, graceMs) {
  if (!child.pid) return { verified: true, method: "not-started" };
  const cleanupUntil = performance.now() + Math.max(0, graceMs);
  const remaining = () => Math.max(0, cleanupUntil - performance.now());
  const ownerLive = () => child.exitCode === null && child.signalCode === null;
  if (!ownerLive()) {
    return {
      verified: false,
      unsupportedEscape: false,
      method: "process-group identity unavailable after owner exit; no signal sent",
    };
  }
  let lastVerifiedCensus;
  let censusFreshness = "unavailable";
  let censusComplete = true;
  let censusError;
  const escaped = new Set();
  const refusedCleanup = (refusal, ownerLiveAtAttempt) => ({
    verified: false,
    unsupportedEscape: escaped.size > 0,
    method: "process-group signal refused",
    escapedPids: [...escaped],
    signalRefusal: {
      status: "unknown",
      code: refusal.code,
      signal: refusal.signal,
      target: refusal.target,
      launchPid: child.pid,
      ownedPgid: child.pid,
      owner: { pid: child.pid, observedLiveBeforeAttempt: ownerLiveAtAttempt },
      censusFreshness,
      lastVerifiedCensus: lastVerifiedCensus
        ? {
            freshness: censusFreshness,
            processes: lastVerifiedCensus,
          }
        : null,
      censusComplete,
      ...(censusError ? { censusError } : {}),
    },
  });
  let descendants;
  try {
    descendants = listDescendants(child.pid, Math.min(500, remaining()));
    lastVerifiedCensus = descendants;
    censusFreshness = "before-SIGTERM";
  } catch (error) {
    censusComplete = false;
    censusError = error instanceof Error ? error.message : String(error);
    const ownerLiveAtAttempt = ownerLive();
    if (ownerLiveAtAttempt) {
      const refusal = signalGroup(child.pid, "SIGTERM");
      if (refusal) return refusedCleanup(refusal, ownerLiveAtAttempt);
    }
    while (remaining() > 50 && groupExists(child.pid)) await delay(Math.min(25, remaining()));
    const ownerLiveBeforeKill = ownerLive();
    if (ownerLiveBeforeKill && groupExists(child.pid)) {
      const refusal = signalGroup(child.pid, "SIGKILL");
      if (refusal) return refusedCleanup(refusal, ownerLiveBeforeKill);
    }
    return {
      verified: false,
      unsupportedEscape: false,
      method: `process census unavailable: ${censusError}`,
    };
  }

  for (const entry of descendants) {
    if (entry.pgid !== child.pid) escaped.add(entry.pid);
  }
  const ownerLiveBeforeTerm = ownerLive();
  if (ownerLiveBeforeTerm) {
    const refusal = signalGroup(child.pid, "SIGTERM");
    if (refusal) return refusedCleanup(refusal, ownerLiveBeforeTerm);
  }
  const termUntil = Math.min(cleanupUntil, performance.now() + 300);
  while (performance.now() < termUntil) {
    if (!groupExists(child.pid)) break;
    await delay(Math.min(25, Math.max(1, termUntil - performance.now())));
  }

  if (remaining() > 25) {
    try {
      const currentDescendants = listDescendants(child.pid, Math.min(250, remaining() - 25));
      lastVerifiedCensus = currentDescendants;
      censusFreshness = "before-SIGKILL";
      for (const entry of currentDescendants) {
        if (entry.pgid !== child.pid) escaped.add(entry.pid);
      }
    } catch (error) {
      censusComplete = false;
      censusError = error instanceof Error ? error.message : String(error);
    }
  }
  const ownerLiveBeforeKill = ownerLive();
  if (ownerLiveBeforeKill && groupExists(child.pid)) {
    const refusal = signalGroup(child.pid, "SIGKILL");
    if (refusal) return refusedCleanup(refusal, ownerLiveBeforeKill);
  }
  while (remaining() > 0) {
    if (!groupExists(child.pid)) break;
    await delay(Math.min(25, remaining()));
  }
  return {
    // A sampled escaped PID is not a stable identity and must never be signaled.
    verified: censusComplete && !groupExists(child.pid) && escaped.size === 0,
    unsupportedEscape: escaped.size > 0,
    method: escaped.size > 0 ? "process group; escaped identities unverified" : "process group",
    escapedPids: [...escaped],
  };
}

async function runChild(command, args, { cwd, env, deadlineAt }) {
  const child = spawn(command, args, {
    cwd,
    env,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stdout = Buffer.alloc(0);
  let stderr = Buffer.alloc(0);
  let directExit;
  let spawnError;
  child.stdout?.on("data", (chunk) => {
    stdout = appendTail(stdout, chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr = appendTail(stderr, chunk);
  });
  child.once("error", (error) => {
    spawnError = error;
  });
  child.once("exit", (code, signal) => {
    directExit = { code, signal };
  });
  const closed = new Promise((resolveClose) => {
    child.once("close", (code, signal) => resolveClose({ code, signal }));
  });

  const reserve = Math.min(5000, Math.max(500, Math.floor((deadlineAt - performance.now()) / 3)));
  const runUntil = deadlineAt - reserve;
  const timeoutController = new AbortController();
  let resolveSignal;
  const signalReceived = new Promise((resolveSignalReceived) => {
    resolveSignal = resolveSignalReceived;
  });
  const onSignal = (signal) => resolveSignal(signal);
  const onSigint = () => onSignal("SIGINT");
  const onSigterm = () => onSignal("SIGTERM");
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
  let completed;
  try {
    completed = await Promise.race([
      closed.then((result) => ({ kind: "closed", result })),
      signalReceived.then((signal) => ({ kind: "signal", signal })),
      delay(Math.max(1, runUntil - performance.now()), undefined, {
        signal: timeoutController.signal,
      })
        .then(() => ({ kind: "timeout" }))
        .catch(() => ({ kind: "cancelled" })),
    ]);
  } finally {
    timeoutController.abort();
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
  }
  let timedOut = completed.kind === "timeout";
  const interrupted = completed.kind === "signal";
  let closeResult = completed.kind === "closed" ? completed.result : undefined;
  let cleanup;
  let unexpectedDescendants = false;
  let forcedPipeClose = false;
  if (timedOut || interrupted) {
    const remaining = deadlineAt - performance.now() - 250;
    cleanup = await stopProcessTree(
      child,
      interrupted ? Math.max(0, Math.min(2000, remaining)) : Math.max(0, remaining),
    );
    const closeController = new AbortController();
    closeResult = await Promise.race([
      closed,
      delay(Math.max(0, deadlineAt - performance.now() - 100), undefined, {
        signal: closeController.signal,
      })
        .then(() => undefined)
        .catch(() => undefined),
    ]);
    closeController.abort();
    if (!closeResult) {
      forcedPipeClose = true;
      child.stdout?.destroy();
      child.stderr?.destroy();
    }
  } else if (child.pid && process.platform !== "win32" && groupExists(child.pid)) {
    unexpectedDescendants = true;
    cleanup = await stopProcessTree(child, Math.max(0, deadlineAt - performance.now() - 250));
  } else {
    cleanup = {
      verified: process.platform !== "win32",
      unsupportedEscape: false,
      method:
        process.platform === "win32"
          ? "process tree unverified on Windows"
          : "process group empty; detached ancestry not certified",
    };
  }
  return {
    pid: child.pid,
    code: closeResult?.code ?? (timedOut ? null : 1),
    signal: closeResult?.signal ?? directExit?.signal,
    directExit,
    stdioClosed: closeResult !== undefined && !forcedPipeClose,
    pipeHandlesClosed: forcedPipeClose || (child.stdout?.destroyed && child.stderr?.destroyed),
    spawnError,
    timedOut,
    interrupted,
    interruptSignal: completed.kind === "signal" ? completed.signal : undefined,
    unexpectedDescendants,
    unsupportedEscape: cleanup.unsupportedEscape === true,
    cleanup,
    stdout: stdout.toString("utf8"),
    stderr: stderr.toString("utf8"),
  };
}

function normalizeReportPath(path, root) {
  const resolved = isAbsolute(path) ? resolve(path) : resolve(root, path);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function cleanupSummary(cleanup, forceIncomplete = false) {
  if (cleanup.signalRefusal) return `${cleanup.method}/unknown/incomplete`;
  const result =
    forceIncomplete || !cleanup.verified ? "incomplete" : "group-and-observed-descendants-stopped";
  return `${cleanup.method}/${result}`;
}

function summarizeReport(report, selected, caseName, lane) {
  if (!report || !Array.isArray(report.testResults))
    fail("runner did not produce a complete JSON report");
  const expected = selected.map((entry) => entry.path).toSorted();
  const actual = report.testResults
    .map((result) => normalizeReportPath(result.name, lane.root))
    .toSorted();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(
      `executed files differ from selection (expected ${expected.join(", ")}; got ${actual.join(", ") || "none"})`,
    );
  }
  const cases = report.testResults.flatMap((result) => result.assertionResults ?? []);
  if (cases.length === 0) fail("selected file executed zero cases");
  if (caseName !== undefined) {
    const matches = cases.filter((testCase) => testCase.fullName === caseName);
    if (matches.length === 0) fail(`case did not match exactly: ${caseName}`);
    if (matches.length !== 1) fail(`case name is ambiguous: ${caseName}`);
    if (matches[0].status !== "passed")
      fail(`required case did not pass: ${caseName} (${matches[0].status})`);
    const unexpectedlyRun = cases.filter(
      (testCase) =>
        testCase.fullName !== caseName && ["passed", "failed"].includes(testCase.status),
    );
    if (unexpectedlyRun.length > 0)
      fail("case filter executed tests outside the literal selection");
  } else {
    const incomplete = cases.filter((testCase) => testCase.status !== "passed");
    if (incomplete.length > 0) {
      fail(
        `selected file contains failed, skipped, or todo cases: ${incomplete.map((item) => `${item.fullName} (${item.status})`).join(", ")}`,
      );
    }
  }
  if (
    report.success !== true ||
    report.numFailedTests > 0 ||
    (caseName === undefined && (report.numPendingTests > 0 || report.numTodoTests > 0))
  ) {
    fail("runner report contains failures, pending tests, or todos");
  }
  return cases;
}

async function main() {
  const started = performance.now();
  const {
    files,
    caseName,
    deadlineMs,
    processScope,
    externalInputsFile,
    runnerKind,
    nativeInputsFile,
  } = parseArgs(process.argv.slice(2));
  const deadlineAt = performance.now() + deadlineMs;
  if (process.platform === "win32")
    fail("reviewed process-group scope is unavailable on Windows; use a named direct runner");
  const { selected, lane } = resolveSelection(files);
  const before = fingerprints(selected, lane);
  const preparedInputs = readPreparedInputs(externalInputsFile);
  const nativeTools = nativeInputsFile ? readPreparedInputs(nativeInputsFile, true) : [];
  if (runnerKind === "native-tool-vitest") {
    if (!externalInputsFile || process.version !== "v22.23.2")
      fail("named native-tool runner requires prepared Node22.23.2 and complete tool JS inputs");
    if (
      process.execArgv.length > 0 ||
      (process.env["NODE_OPTIONS"] && process.env["NODE_OPTIONS"] !== "--max-old-space-size=512")
    )
      fail("named native-tool runner requires the frozen caller without unreviewed Node preloads");
    before.set(realpathSync(nativeInputsFile), hash(nativeInputsFile));
    before.set(realpathSync(process.execPath), hash(process.execPath));
  }
  if (externalInputsFile) {
    const closurePath = realpathSync(externalInputsFile);
    before.set(closurePath, hash(closurePath));
  }
  inputCandidateStates(
    [
      ...selected.map((entry) => entry.path),
      ...preparedInputs.map((item) => item.id),
      ...nativeTools.map((item) => item.id),
    ],
    deadlineAt,
  );
  const nodeVersion = process.version;
  const vitestPackage = JSON.parse(
    readFileSync(join(dirname(lane.runner), "package.json"), "utf8"),
  );
  const pinnedVitestVersion = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))
    .devDependencies?.vitest;
  if (!pinnedVitestVersion || vitestPackage.version !== pinnedVitestVersion)
    fail("canonical root Vitest does not match the package.json pin");
  // Leave room for fixture subdirectories and Darwin's 104-byte socket paths.
  const systemTemp = realpathSync(tmpdir());
  let tempBase = systemTemp;
  let tempDir;
  try {
    if (Buffer.byteLength(join(systemTemp, "sypi-t-XXXXXX", "tmp")) > 40) {
      tempBase = "/tmp";
      tempBase = realpathSync(tempBase);
    }
    tempDir = mkdtempSync(join(tempBase, "sypi-t-"));
  } catch (error) {
    throw new Error(
      `selected-test: cannot create private temporary storage at ${tempBase}; child temp paths must fit the 40-byte socket constraint; provide a writable canonical short TMPDIR or writable /tmp: ${error.message}`,
      { cause: error },
    );
  }
  let primaryError;
  try {
    const childTemp = join(tempDir, "tmp");
    mkdirSync(childTemp, { mode: 0o700 });
    const reportFile = join(tempDir, "vitest.json");
    const inputReceiptFile = join(tempDir, "inputs.jsonl");
    const preparedInputsFile = join(tempDir, "external-inputs.json");
    const nativeToolsFile = join(tempDir, "native-tools.json");
    writeFileSync(nativeToolsFile, JSON.stringify(nativeTools));
    writeFileSync(preparedInputsFile, JSON.stringify([...preparedInputs, ...nativeTools]));
    writeFileSync(
      inputReceiptFile,
      [...preparedInputs, ...nativeTools].map((item) => JSON.stringify(item)).join("\n") + "\n",
    );
    const selectedFiles = selected.map((entry) =>
      relative(lane.root, entry.path).split(sep).join("/"),
    );
    const sourceDigest = createHash("sha256")
      .update(
        [...before]
          .map(([path, digest]) => `${relative(ROOT, path)}:${digest}`)
          .toSorted()
          .join("\n"),
      )
      .digest("hex");

    console.log(
      `selected-test: repo=${ROOT} config=${relative(ROOT, lane.config)} runner=Vitest@${vitestPackage.version} node=${nodeVersion} native=${process.platform}/${process.arch};modules=${process.versions.modules};napi=${process.versions.napi};v8=${process.versions.v8}`,
    );
    console.log(
      `selected-test: files=${selected.map((entry) => entry.pathFromRoot).join(", ")} case=${caseName ?? "all required cases"} workers=1 process-scope=${processScope} deadline=${deadlineMs}ms input=${sourceDigest}`,
    );

    if (performance.now() >= deadlineAt) fail("deadline elapsed before runner setup completed");
    const child = await runChild(
      process.execPath,
      [
        ...(runnerKind === "native-tool-vitest" ? ["--import", TEST_CONFIG] : []),
        lane.runner,
        "run",
        ...(runnerKind === "native-tool-vitest" ? ["--configLoader", "native"] : []),
        "--config",
        TEST_CONFIG,
        "--root",
        lane.root,
        "--no-file-parallelism",
        "--maxWorkers=1",
        ...selectedFiles,
      ],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          TMPDIR: childTemp,
          TMP: childTemp,
          TEMP: childTemp,
          SYPI_SELECTED_CONFIG: lane.config,
          SYPI_SELECTED_RUNNER_KIND: runnerKind,
          SYPI_SELECTED_NATIVE_TOOLS: nativeToolsFile,
          SYPI_SELECTED_RUNNER: lane.runner,
          SYPI_SELECTED_ROOT: lane.root,
          SYPI_SELECTED_FILES: JSON.stringify(selectedFiles),
          SYPI_SELECTED_CASE: caseName ?? "",
          SYPI_SELECTED_PROCESS_SCOPE: processScope,
          SYPI_SELECTED_REPORT: reportFile,
          SYPI_SELECTED_INPUTS: inputReceiptFile,
          SYPI_SELECTED_EXTERNAL_INPUTS: preparedInputsFile,
          SYPI_SELECTED_TEMP: tempDir,
          SYPI_TEST_STATE_DIR: join(tempDir, "state"),
          SYPI_OFFLINE: "1",
          SYPI_CREDENTIAL_STORE: "file",
        },
        deadlineAt,
      },
    );
    if (child.cleanup.signalRefusal)
      console.error(
        `selected-test: cleanup-refusal ${JSON.stringify(child.cleanup.signalRefusal)}`,
      );
    if (child.unsupportedEscape)
      fail(
        `unsupported process escape observed; timeout=${child.timedOut ? "yes" : "no"}; stdio=${child.stdioClosed ? "naturally-closed" : child.pipeHandlesClosed ? "forced-closed" : "open"}; cleanup=${cleanupSummary(child.cleanup)}; pids=${child.cleanup.escapedPids?.join(",") ?? "unknown"}`,
      );
    if (child.timedOut)
      fail(
        `timed out after ${deadlineMs}ms; direct-exit=${child.directExit ? "yes" : "no"}; stdio=${child.stdioClosed ? "naturally-closed" : child.pipeHandlesClosed ? "forced-closed" : "open"}; report=${existsSync(reportFile) ? "present" : "missing"}; cleanup=${cleanupSummary(child.cleanup)}`,
      );
    if (child.interrupted)
      fail(`interrupted by ${child.interruptSignal}; cleanup=${cleanupSummary(child.cleanup)}`);
    if (child.unexpectedDescendants)
      fail(
        `process group remains after runner exit; ownership unverified; cleanup=${cleanupSummary(child.cleanup, true)}`,
      );
    if (child.spawnError) fail(`runner spawn failed: ${child.spawnError.message}`);
    if (!child.stdioClosed) fail("runner stdout/stderr did not close before the deadline");
    if (!child.pipeHandlesClosed) fail("runner pipe handles were not closed");
    if (!child.cleanup.verified)
      fail(`owned process cleanup is unverified: ${cleanupSummary(child.cleanup)}`);
    if (!existsSync(reportFile)) {
      if (child.stderr) process.stderr.write(child.stderr);
      fail("runner exited without its required report");
    }
    if (statSync(reportFile).size > MAX_REPORT_BYTES)
      fail(`runner report exceeded ${MAX_REPORT_BYTES} bytes`);
    const report = JSON.parse(readFileSync(reportFile, "utf8"));
    const cases = report.testResults?.flatMap((result) => result.assertionResults ?? []) ?? [];
    const actualFiles = report.testResults?.map((result) => result.name) ?? [];
    const reportedCases = cases.map((item) => ({
      name: item.fullName,
      status: item.status,
      ...(item.status === "failed" && item.failureMessages?.length > 0
        ? { failure: item.failureMessages.join("\n").slice(0, 4096) }
        : {}),
    }));
    console.log(
      `selected-test: report files=${JSON.stringify(actualFiles)} cases=${JSON.stringify(reportedCases)} success=${report.success === true}`,
    );
    for (const suite of report.testResults ?? []) {
      if (suite.message)
        console.error(`selected-test: collection failure: ${String(suite.message).slice(0, 4096)}`);
    }
    let validationError;
    try {
      summarizeReport(report, selected, caseName, lane);
    } catch (error) {
      validationError = error;
    }
    const inputReceipt = readInputReceipt(inputReceiptFile, before, deadlineAt, nativeTools, {
      runnerPid: child.pid,
      processGroupEmpty: Boolean(
        child.directExit &&
        child.cleanup.verified &&
        !child.unsupportedEscape &&
        !child.unexpectedDescendants &&
        child.stdioClosed,
      ),
    });
    const changed = compareFingerprints(before);
    if (changed.length > 0)
      fail(`validated inputs changed during execution: ${changed.join(", ")}`);
    if (validationError) throw validationError;
    if (child.code !== 0) {
      const diagnostic = child.stderr || child.stdout;
      if (diagnostic) process.stderr.write(diagnostic);
      fail(`runner exited ${child.code ?? child.signal ?? "without a status"}`);
    }
    console.log(
      `selected-test: passed files=${selected.map((entry) => entry.pathFromRoot).join(", ")} cases=${cases.filter((item) => caseName === undefined || item.fullName === caseName).length} cleanup=${child.cleanup.method}/process-group-only detached-escape=not-certified elapsed=${Math.round(performance.now() - started)}ms input=${sourceDigest}`,
    );
    console.log(
      `selected-test: input-closure scope=${processScope} external=reviewed-prepared/${preparedInputs.length} count=${inputReceipt.receipt.length} sha256=${inputReceipt.digest} inputs=${JSON.stringify(inputReceipt.receipt)}`,
    );
    if (inputReceipt.bootstrap)
      console.log(
        `selected-test: native-tool-startup scope=observed-node-loads-forks-and-threads;not-os-sandbox sha256=${inputReceipt.digest} events=${JSON.stringify(inputReceipt.bootstrap)} threadRetirement=${JSON.stringify(inputReceipt.threadRetirement)}`,
      );
  } catch (error) {
    primaryError = error;
  }
  const cleanupErrors = [];
  try {
    rmSync(tempDir, { recursive: true, force: true });
    console.log(`selected-test: temp-root ${JSON.stringify({ path: tempDir, removed: true })}`);
  } catch (error) {
    cleanupErrors.push(
      new Error(`cannot remove temp root ${tempDir}: ${error.message}`, { cause: error }),
    );
  }
  if (performance.now() > deadlineAt)
    cleanupErrors.push(new Error(`report or teardown exceeded ${deadlineMs}ms deadline`));
  if (cleanupErrors.length > 0) {
    const message = `selected-test: teardown failed: ${cleanupErrors.map((error) => error.message).join("; ")}`;
    if (primaryError) console.error(message);
    else throw new AggregateError(cleanupErrors, message);
  }
  if (primaryError) throw primaryError;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
