import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir, release } from "node:os";
import { createInterface } from "node:readline";
import { isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT = resolvePath(fileURLToPath(new URL("../", import.meta.url)));
const CASE = "private startup workload retains all samples and resource limits";
const LABELS = ["first-process", "repeated-process-2", "repeated-process-3"];
const READY = "SyPi private runtime ready";
const SHUTDOWN = "Waiting for admitted work to settle before shutdown.";

const CLIENT = `
  import { pathToFileURL } from "node:url";
  const root = process.env["SYPI_PACKED_ROOT"];
  const [local, profiles] = await Promise.all([
    import(pathToFileURL(root + "/dist/packages/client/src/local-connection.js").href),
    import(pathToFileURL(root + "/dist/packages/client/src/remote-profile-peer.js").href),
  ]);
  let connection;
  try {
    connection = await local.connectPrivateLocalService({
      socketPath: process.env["SYPI_TEST_SOCKET"],
      credentialPath: process.env["SYPI_TEST_CREDENTIAL"],
    });
    const peer = profiles.createRemoteProfilePeer(connection);
    const snapshot = await peer.openWorkspace();
    const profile = snapshot.profiles.find(({ id }) => id === snapshot.runtime.profile.id);
    if (!profile) throw new Error("the authenticated snapshot omitted its selected profile");
    const draft = await peer.loadDraft(profile.id);
    process.stdout.write(JSON.stringify({
      profileCount: snapshot.profiles.length,
      profileLabel: profile.label,
      runtime: snapshot.runtime.projection.runtime,
      providerLabel: snapshot.providerLabel,
      theme: draft.sections.appearance.values.theme,
      maxRSS: process.resourceUsage().maxRSS,
    }) + "\\n");
  } finally {
    await connection?.close();
  }
`;

const now = () => process.hrtime.bigint();
const duration = (start, end = now()) => (end - start).toString();
const unknown = (reason) => ({ status: "unknown", reason });
const errorText = (error) => (error instanceof Error ? error.message : String(error));

function watch(child) {
  const lines = [];
  const waiters = new Set();
  const reader = createInterface({ input: child.stdout });
  const state = {
    exited: false,
    closed: false,
    error: undefined,
    exit: undefined,
    closeNs: undefined,
  };
  let resolveClose;
  const closePromise = new Promise((resolve) => (resolveClose = resolve));

  reader.on("line", (line) => {
    const event = { line, at: now() };
    lines.push(event);
    for (const waiter of waiters) {
      if (!waiter.matches(line)) continue;
      waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(event);
    }
  });
  child.once("error", (error) => {
    state.error = error;
    for (const waiter of waiters) {
      waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  });
  child.once("exit", (code, signal) => {
    state.exited = true;
    state.exit = { code, signal };
  });
  child.once("close", (code, signal) => {
    state.closed = true;
    state.exit = { code, signal };
    state.closeNs = now();
    reader.close();
    for (const waiter of waiters) {
      waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`process exited before ${waiter.label}`));
    }
    resolveClose(state.exit);
  });

  return {
    state,
    line(matches, label, ms) {
      const found = lines.find((event) => matches(event.line));
      if (found) return Promise.resolve(found);
      if (state.error) return Promise.reject(state.error);
      if (state.closed) return Promise.reject(new Error(`process exited before ${label}`));
      return new Promise((resolve, reject) => {
        const waiter = {
          matches,
          label,
          resolve,
          reject,
          timer: setTimeout(() => {
            waiters.delete(waiter);
            reject(new Error(`timed out waiting for ${label}`));
          }, ms),
        };
        waiters.add(waiter);
      });
    },
    async close(ms) {
      if (state.closed) return state.exit;
      let timer;
      try {
        return await Promise.race([
          closePromise,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("process did not close before deadline")),
              ms,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function groupState(pid) {
  try {
    process.kill(-pid, 0);
    return "present";
  } catch (error) {
    if (error?.code === "ESRCH") return "empty";
    if (error?.code === "EPERM") return "unavailable";
    throw error;
  }
}

async function waitForGroupExit(pid, ms) {
  const deadline = now() + BigInt(ms) * 1_000_000n;
  while (true) {
    const status = groupState(pid);
    if (status !== "present" || now() >= deadline) return { status, at: now() };
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function fail(sample, phase, error) {
  sample.failures.push({ phase, message: errorText(error) });
}

async function closeClient(sample, child, observer) {
  if (!child || !observer) return;
  const pid = child.pid;
  if (pid === undefined) {
    sample.client.exit = observer.state.exit ?? null;
    sample.client.cleanExit = false;
    fail(sample, "client-cleanup", new Error("client process did not receive a process ID"));
    return;
  }
  let forced = false;
  if (!observer.state.exited) {
    try {
      child.kill("SIGTERM");
      await observer.close(1_500);
    } catch {
      if (!observer.state.exited) {
        forced = true;
        try {
          child.kill("SIGKILL");
          await observer.close(1_500);
        } catch (error) {
          fail(sample, "client-cleanup", error);
        }
      }
    }
  } else if (!observer.state.closed) {
    await observer.close(1_000).catch((error) => fail(sample, "client-pipe-close", error));
  }
  sample.client.exit = observer.state.exit ?? null;
  sample.client.closeObserved = observer.state.closed;
  sample.client.cleanExit = observer.state.exit?.code === 0 && observer.state.exit?.signal === null;
  sample.client.forcedTermination = forced;
  if (!sample.client.cleanExit)
    fail(sample, "client-exit", new Error("packaged client did not exit cleanly"));
  if (!observer.state.closed)
    fail(sample, "client-pipe-close", new Error("client process streams remain open"));
  if (forced)
    fail(sample, "client-forced-termination", new Error("forced termination was required"));
}

async function closeRuntime(sample, child, observer) {
  if (!child || !observer) return;
  const pid = child.pid;
  if (pid === undefined) {
    fail(sample, "runtime-cleanup", new Error("runtime process did not receive a process ID"));
    sample.shutdown.processGroup = { status: "unavailable" };
    return;
  }

  let requestedAt;
  let notice = false;
  let forced = false;
  if (!observer.state.exited) {
    requestedAt = now();
    try {
      process.kill(-pid, "SIGTERM");
      sample.shutdown.signalSent = true;
    } catch (error) {
      fail(sample, "runtime-shutdown-signal", error);
    }
    const noticePromise = observer
      .line((line) => line === SHUTDOWN, "graceful shutdown notice", 5_000)
      .then(() => (notice = true))
      .catch((error) => fail(sample, "runtime-shutdown-notice", error));
    try {
      await observer.close(7_000);
    } catch (error) {
      fail(sample, "runtime-graceful-close", error);
      if (!observer.state.exited) {
        forced = true;
        try {
          process.kill(-pid, "SIGKILL");
          await observer.close(1_500);
        } catch (killError) {
          fail(sample, "runtime-forced-close", killError);
        }
      }
    }
    await noticePromise;
  } else if (!observer.state.closed) {
    fail(
      sample,
      "runtime-pipe-close",
      new Error("runtime exited before owned output streams closed"),
    );
    await observer.close(1_000).catch((error) => fail(sample, "runtime-pipe-close", error));
  }

  // The group check is evidence, not an OS sandbox. Never signal its remaining members after the owner exits.
  const group = await waitForGroupExit(pid, 750);
  sample.shutdown = {
    ...sample.shutdown,
    noticeSeen: notice,
    exit: observer.state.exit ?? null,
    cleanExit: observer.state.exit?.code === 0 && observer.state.exit?.signal === null,
    forcedTermination: forced,
    processGroup: { id: pid, status: group.status },
  };
  if (requestedAt !== undefined) {
    if (observer.state.closeNs !== undefined && !forced && notice && group.status === "empty")
      sample.timingsNs.gracefulClose = duration(requestedAt, group.at);
    else sample.timingsNs.gracefulCloseAttempt = duration(requestedAt);
  }
  if (!sample.shutdown.cleanExit)
    fail(sample, "runtime-exit", new Error("runtime did not exit cleanly after SIGTERM"));
  if (!notice)
    fail(sample, "runtime-shutdown", new Error("graceful shutdown notice was not observed"));
  if (group.status !== "empty")
    fail(
      sample,
      "runtime-process-group",
      new Error(`runtime group ${pid} remains ${group.status}`),
    );
  if (forced)
    fail(sample, "runtime-forced-termination", new Error("forced termination was required"));
}

async function runSample(index, label, paths, env) {
  const sample = {
    type: "sample",
    index,
    label,
    outcome: "failure",
    started: true,
    timingsNs: {
      startToReady: null,
      startToReadyAttempt: null,
      readyToAuthenticatedSnapshot: null,
      readyToSnapshotAttempt: null,
      gracefulClose: null,
      gracefulCloseAttempt: null,
    },
    runtime: {
      ready: false,
      maxRSS: unknown("Node ChildProcess has no per-child resourceUsage; no OS sampler is used"),
    },
    client: {
      authenticatedSnapshot: null,
      maxRSS: unknown("packaged client did not report process.resourceUsage().maxRSS"),
    },
    processTreeMaxRSS: unknown(
      "no concurrent process-tree RSS census; separate peaks are not summed",
    ),
    shutdown: {
      signal: "SIGTERM",
      signalSent: false,
      noticeSeen: false,
      exit: null,
      cleanExit: false,
      forcedTermination: false,
      processGroup: null,
    },
    failures: [],
  };
  let runtime;
  let runtimeWatch;
  let client;
  let clientWatch;
  let readyAt;
  let attachStarted;

  try {
    const started = now();
    runtime = spawn(
      process.execPath,
      [paths.runtime, "--state-directory", paths.state, "--workspace", paths.workspace],
      { cwd: paths.workspace, detached: true, env, stdio: ["ignore", "pipe", "ignore"] },
    );
    runtimeWatch = watch(runtime);
    try {
      readyAt = (await runtimeWatch.line((line) => line === READY, "runtime readiness", 12_000)).at;
      sample.timingsNs.startToReady = duration(started, readyAt);
      sample.timingsNs.startToReadyAttempt = sample.timingsNs.startToReady;
      sample.runtime.ready = true;
    } catch (error) {
      sample.timingsNs.startToReadyAttempt = duration(started);
      throw error;
    }

    const [socket, credential] = await Promise.all([
      runtimeWatch.line((line) => line.startsWith("Socket: "), "runtime socket path", 2_000),
      runtimeWatch.line(
        (line) => line.startsWith("User credential: "),
        "runtime credential path",
        2_000,
      ),
    ]);
    const socketPath = socket.line.slice("Socket: ".length);
    const credentialPath = credential.line.slice("User credential: ".length);
    assert.equal(socketPath, join(paths.state, "runtime.sock"));
    assert.equal(credentialPath, join(paths.state, "runtime-user.token"));

    attachStarted = now();
    client = spawn(process.execPath, ["--input-type=module", "-e", CLIENT], {
      cwd: paths.workspace,
      env: {
        ...env,
        SYPI_PACKED_ROOT: paths.package,
        SYPI_TEST_SOCKET: socketPath,
        SYPI_TEST_CREDENTIAL: credentialPath,
      },
      stdio: ["ignore", "pipe", "ignore"],
    });
    clientWatch = watch(client);
    const line = await clientWatch.line(
      (value) => value.startsWith("{"),
      "authenticated snapshot",
      12_000,
    );
    sample.timingsNs.readyToAuthenticatedSnapshot = duration(readyAt, line.at);
    const snapshot = JSON.parse(line.line);
    sample.client.authenticatedSnapshot = {
      profileCount: snapshot.profileCount,
      profileLabel: snapshot.profileLabel,
      runtime: snapshot.runtime,
      providerLabel: snapshot.providerLabel,
      theme: snapshot.theme,
    };
    sample.client.maxRSS =
      Number.isFinite(snapshot.maxRSS) && snapshot.maxRSS >= 0
        ? {
            status: "measured",
            value: snapshot.maxRSS,
            unit: "kilobytes (Node API)",
            source: "process.resourceUsage().maxRSS in the packaged client process",
            semantics:
              "per-process high-water RSS through snapshot and draft read; excludes runtime and descendants; not heap",
          }
        : unknown("packaged client resourceUsage().maxRSS was unavailable or invalid");
    assert.equal(sample.client.maxRSS.status, "measured");
    assert.equal(sample.client.authenticatedSnapshot.profileCount, 1);
    assert.equal(sample.client.authenticatedSnapshot.profileLabel, "Default");
    assert.equal(sample.client.authenticatedSnapshot.runtime, "quiescent");
    assert.equal(
      sample.client.authenticatedSnapshot.providerLabel,
      "No provider binding configured",
    );
    assert.equal(sample.client.authenticatedSnapshot.theme, "light");

    await clientWatch.close(5_000);
    sample.client.exit = clientWatch.state.exit;
    if (sample.client.exit?.code !== 0 || sample.client.exit?.signal !== null)
      throw new Error("packaged client did not exit cleanly after reading the workspace");
  } catch (error) {
    if (readyAt !== undefined && attachStarted !== undefined)
      sample.timingsNs.readyToSnapshotAttempt = duration(readyAt);
    fail(sample, sample.runtime.ready ? "attach" : "startup", error);
  } finally {
    try {
      await closeClient(sample, client, clientWatch);
    } catch (error) {
      fail(sample, "client-cleanup", error);
    }
    try {
      await closeRuntime(sample, runtime, runtimeWatch);
    } catch (error) {
      fail(sample, "runtime-cleanup", error);
    }
  }
  sample.outcome = sample.failures.length === 0 ? "success" : "failure";
  return sample;
}

function outputDirectory(value) {
  assert.ok(
    value && isAbsolute(value),
    "SYPI_BENCH_OUTPUT_DIR must be an absolute external directory",
  );
  const requested = resolvePath(value);
  mkdirSync(requested, { recursive: true, mode: 0o700 });
  const path = realpathSync(requested);
  const fromRoot = relative(ROOT, path);
  assert.ok(
    fromRoot === ".." || fromRoot.startsWith(`..${sep}`),
    "measurement output must be outside the repository",
  );
  return path;
}

test(CASE, async () => {
  assert.equal(process.versions.node.split(".")[0], "22", "workload requires prepared Node 22");
  assert.notEqual(process.platform, "win32", "workload requires POSIX process-group cleanup");
  const archiveInput = process.env["SYPI_PACKED_PACKAGE"];
  const expectedArchiveHash = process.env["SYPI_PACKED_PACKAGE_SHA256"];
  assert.ok(
    archiveInput && isAbsolute(archiveInput),
    "SYPI_PACKED_PACKAGE must name the prepared archive",
  );
  assert.match(
    expectedArchiveHash ?? "",
    /^[a-f0-9]{64}$/u,
    "SYPI_PACKED_PACKAGE_SHA256 must identify the prepared archive",
  );
  const archive = resolvePath(archiveInput);
  const archiveHash = existsSync(archive)
    ? createHash("sha256").update(readFileSync(archive)).digest("hex")
    : null;
  const output = outputDirectory(process.env["SYPI_BENCH_OUTPUT_DIR"]);
  const report = join(output, `private-startup-${process.pid}-${Date.now()}.jsonl`);
  const fd = openSync(report, "wx", 0o600);
  const writeRecord = (value) => writeSync(fd, `${JSON.stringify(value)}\n`);
  writeRecord({
    type: "metadata",
    caseName: CASE,
    workload:
      "packaged runtime startup, authenticated workspace snapshot and draft read, graceful shutdown",
    recordedAt: new Date().toISOString(),
    node: { version: process.version, executable: process.execPath },
    os: { platform: process.platform, release: release(), architecture: process.arch },
    archiveSha256: archiveHash,
    expectedArchiveSha256: expectedArchiveHash,
    sampleCount: 3,
    sampleLabels: LABELS,
    warmups: 0,
    cachePolicy: "no cache flush; first-process is not a cold OS-cache sample",
    clock: { source: "process.hrtime.bigint()", unit: "nanoseconds", monotonic: true },
    resources: {
      clientProcess: {
        source: "process.resourceUsage().maxRSS in each packaged client process",
        unit: "kilobytes (Node API)",
        semantics:
          "per-process high-water resident set through snapshot and draft read; not heap; excludes runtime and descendants",
      },
      runtimeProcess: unknown(
        "Node ChildProcess has no per-child resourceUsage; no OS sampler is used",
      ),
      concurrentProcessTree: unknown(
        "no process-tree RSS census; per-process peaks are not summed",
      ),
      workersAndEscapedDescendants: unknown(
        "owned POSIX process-group emptiness is checked; this is not an OS sandbox or system-wide census",
      ),
    },
    effects:
      "only workspace snapshot and profile draft reads; no provider, catalog, network, or model call is requested",
  });

  let scratch;
  let cleanupIncomplete = false;
  const samples = [];
  try {
    assert.equal(
      archiveHash,
      expectedArchiveHash,
      "prepared archive hash changed or is unavailable",
    );
    scratch = mkdtempSync(join(realpathSync(tmpdir()), "sypi-startup-"));
    const packageRoot = join(scratch, "package");
    const state = join(scratch, "state");
    const workspace = join(scratch, "workspace");
    const home = join(scratch, "home");
    const tmp = join(scratch, "tmp");
    for (const directory of [state, workspace, home, tmp]) mkdirSync(directory, { mode: 0o700 });
    const keepFile = join(workspace, "existing-workspace.txt");
    writeFileSync(keepFile, "existing private workspace\n", { mode: 0o600 });
    execFileSync("tar", ["-xzf", archive, "-C", scratch], { stdio: "ignore", timeout: 10_000 });
    const runtime = join(packageRoot, "dist/packages/runtime/src/main.js");
    const local = join(packageRoot, "dist/packages/client/src/local-connection.js");
    const peer = join(packageRoot, "dist/packages/client/src/remote-profile-peer.js");
    assert.ok(
      existsSync(runtime) && existsSync(local) && existsSync(peer),
      "packaged runtime/client files are missing",
    );
    const env = {
      HOME: home,
      PATH: process.env["PATH"] ?? "/usr/bin:/bin",
      TMPDIR: tmp,
    };
    const paths = { package: packageRoot, runtime, state, workspace };
    for (const [index, label] of LABELS.entries()) {
      const sample = await runSample(index + 1, label, paths, env);
      samples.push(sample);
      writeRecord(sample);
      if (
        (sample.shutdown.processGroup?.status !== undefined &&
          sample.shutdown.processGroup.status !== "empty") ||
        (sample.client.closeObserved !== undefined && !sample.client.closeObserved)
      ) {
        cleanupIncomplete = true;
        for (let remaining = index + 1; remaining < LABELS.length; remaining++) {
          const notRun = {
            type: "sample",
            index: remaining + 1,
            label: LABELS[remaining],
            outcome: "not-run",
            started: false,
            timingsNs: {
              startToReady: null,
              startToReadyAttempt: null,
              readyToAuthenticatedSnapshot: null,
              readyToSnapshotAttempt: null,
              gracefulClose: null,
              gracefulCloseAttempt: null,
            },
            failures: [
              {
                phase: "prior-sample-cleanup",
                message: "not launched because owned cleanup was incomplete",
              },
            ],
          };
          samples.push(notRun);
          writeRecord(notRun);
        }
        break;
      }
    }
    assert.equal(readFileSync(keepFile, "utf8"), "existing private workspace\n");
  } catch (error) {
    writeRecord({ type: "preparation-failure", outcome: "failure", message: errorText(error) });
    throw error;
  } finally {
    let cleanupError;
    try {
      if (scratch && !cleanupIncomplete) rmSync(scratch, { recursive: true, force: true });
    } catch (error) {
      cleanupIncomplete = true;
      cleanupError = errorText(error);
    } finally {
      if (cleanupIncomplete)
        writeRecord({
          type: "cleanup",
          outcome: "incomplete",
          retainedScratch: scratch,
          message: cleanupError,
        });
      closeSync(fd);
    }
  }

  const records = readFileSync(report, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  const metadata = records.find(({ type }) => type === "metadata");
  const measured = records.filter(({ type }) => type === "sample");
  assert.ok(metadata, "measurement metadata is missing");
  assert.equal(cleanupIncomplete, false, `cleanup was incomplete; see ${report}`);
  assert.equal(metadata.type, "metadata");
  assert.equal(metadata.archiveSha256, expectedArchiveHash);
  assert.equal(metadata.sampleCount, 3);
  assert.deepEqual(metadata.sampleLabels, LABELS);
  assert.equal(metadata.resources.clientProcess.unit, "kilobytes (Node API)");
  assert.match(metadata.resources.clientProcess.semantics, /not heap/u);
  assert.equal(metadata.resources.runtimeProcess.status, "unknown");
  assert.ok(metadata.resources.runtimeProcess.reason);
  assert.equal(metadata.resources.concurrentProcessTree.status, "unknown");
  assert.ok(metadata.resources.concurrentProcessTree.reason);
  assert.equal(metadata.clock.monotonic, true);
  assert.equal(metadata.clock.unit, "nanoseconds");
  assert.deepEqual(measured, samples);
  for (const sample of measured) {
    assert.equal(sample.outcome, "success", `sample ${sample.index} failed; see ${report}`);
    assert.equal(sample.runtime.ready, true);
    assert.equal(sample.client.authenticatedSnapshot.profileLabel, "Default");
    assert.equal(sample.client.maxRSS.status, "measured");
    assert.ok(Number.isFinite(sample.client.maxRSS.value));
    assert.match(sample.timingsNs.startToReady, /^\d+$/u);
    assert.match(sample.timingsNs.readyToAuthenticatedSnapshot, /^\d+$/u);
    assert.match(sample.timingsNs.gracefulClose, /^\d+$/u);
    assert.equal(sample.shutdown.noticeSeen, true);
    assert.equal(sample.shutdown.cleanExit, true);
    assert.equal(sample.shutdown.processGroup.status, "empty");
    assert.equal(sample.client.cleanExit, true);
    assert.equal(sample.client.closeObserved, true);
  }
});
