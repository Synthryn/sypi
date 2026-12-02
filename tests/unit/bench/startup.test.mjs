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
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { observeOwnedProcessRSS, observeOwnedStartupRSS } from "../../../bench/process-rss.mjs";

const ROOT = resolvePath(fileURLToPath(new URL("../../../", import.meta.url)));
const CASE = "private startup workload retains all samples and resource limits";
const CATALOG_CASE = "private catalog startup distinguishes empty and 300 recorded sessions";
const RSS_CATALOG_CASE = "private catalog startup records owned runtime RSS";
const OWNED_RSS_CATALOG_CASE = "private catalog startup records owned runtime and client RSS";
const CATALOG_SEED = "catalog-v1";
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
    let catalog;
    const attachedAtNs = process.env["SYPI_CATALOG_READ"] === "true"
      ? process.hrtime.bigint().toString()
      : undefined;
    if (process.env["SYPI_CATALOG_READ"] === "true") {
      if (!peer.pageRecordedSessions) throw new Error("recorded session peer is unavailable");
      const started = process.hrtime.bigint();
      const pages = [];
      let cursor;
      do {
        const page = await peer.pageRecordedSessions(cursor);
        pages.push(page);
        cursor = page.nextCursor;
        if (pages.length > 6)
          throw new Error("recorded session pagination exceeded the workload bound");
      } while (cursor !== null);
      catalog = {
        pages,
        sessions: pages.flatMap(({ sessions }) => sessions),
        durationNs: (process.hrtime.bigint() - started).toString(),
      };
    }
    process.stdout.write(JSON.stringify({
      profileCount: snapshot.profiles.length,
      profileLabel: profile.label,
      profileId: profile.id,
      runtime: snapshot.runtime.projection.runtime,
      providerLabel: snapshot.providerLabel,
      theme: draft.sections.appearance.values.theme,
      maxRSS: process.resourceUsage().maxRSS,
      ...(catalog === undefined ? {} : { catalog }),
      ...(attachedAtNs === undefined ? {} : { attachedAtNs }),
    }) + "\\n");
    if (process.env["SYPI_OWNED_RSS_CHECKPOINT"] === "true") {
      await new Promise((resolve, reject) => {
        let settled = false;
        const done = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          process.stdin.removeListener("data", released);
          process.stdin.removeListener("end", released);
          process.stdin.removeListener("error", done);
          process.stdin.pause();
          if (error) reject(error); else resolve();
        };
        const released = () => done();
        const timer = setTimeout(() => done(new Error("RSS checkpoint release timed out")), 2000);
        process.stdin.once("data", released);
        process.stdin.once("end", released);
        process.stdin.once("error", done);
        process.stdin.resume();
      });
    }
  } finally {
    await connection?.close();
  }
`;

const now = () => process.hrtime.bigint();
const duration = (start, end = now()) => (end - start).toString();
const unknown = (reason) => ({ status: "unknown", reason });
const errorText = (error) => (error instanceof Error ? error.message : String(error));

async function settleBefore(operation, deadline) {
  const settled = Promise.resolve(operation).then(
    (value) => ({ status: "settled", value }),
    (error) => ({ status: "rejected", error }),
  );
  const remaining = deadline - now();
  if (remaining <= 0n) return { status: "timeout" };
  let timer;
  try {
    return await Promise.race([
      settled,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ status: "timeout" }), Number(remaining / 1_000_000n));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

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

function remainingMs(deadline, maximum) {
  if (deadline === undefined) return maximum;
  return Math.max(0, Math.min(maximum, Number((deadline - now()) / 1_000_000n)));
}

function admitPhase(deadline, minimumMs, label) {
  if (remainingMs(deadline, minimumMs) < minimumMs)
    throw new Error(`${label} not admitted: insufficient case deadline capacity`);
}

async function closeClient(sample, child, observer, allowForcedTermination = true, deadline) {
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
      await observer.close(remainingMs(deadline, 1_500));
    } catch {
      if (!observer.state.exited && allowForcedTermination) {
        forced = true;
        try {
          child.kill("SIGKILL");
          await observer.close(remainingMs(deadline, 1_500));
        } catch (error) {
          fail(sample, "client-cleanup", error);
        }
      } else if (!observer.state.exited) {
        fail(
          sample,
          "client-cleanup",
          new Error("client did not close after SIGTERM; force termination is unavailable"),
        );
      }
    }
  } else if (!observer.state.closed) {
    await observer
      .close(remainingMs(deadline, 1_000))
      .catch((error) => fail(sample, "client-pipe-close", error));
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

async function closeRuntime(sample, child, observer, allowForcedTermination = true, deadline) {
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
      .line((line) => line === SHUTDOWN, "graceful shutdown notice", remainingMs(deadline, 5_000))
      .then(() => (notice = true))
      .catch((error) => fail(sample, "runtime-shutdown-notice", error));
    try {
      await observer.close(remainingMs(deadline, 7_000));
    } catch (error) {
      fail(sample, "runtime-graceful-close", error);
      if (!observer.state.exited && allowForcedTermination) {
        forced = true;
        try {
          process.kill(-pid, "SIGKILL");
          await observer.close(remainingMs(deadline, 1_500));
        } catch (killError) {
          fail(sample, "runtime-forced-close", killError);
        }
      } else if (!observer.state.exited) {
        fail(
          sample,
          "runtime-cleanup",
          new Error("runtime did not close after SIGTERM; force termination is unavailable"),
        );
      }
    }
    await noticePromise;
  } else if (!observer.state.closed) {
    fail(
      sample,
      "runtime-pipe-close",
      new Error("runtime exited before owned output streams closed"),
    );
    await observer
      .close(remainingMs(deadline, 1_000))
      .catch((error) => fail(sample, "runtime-pipe-close", error));
  }

  // The group check is evidence, not an OS sandbox. Never signal its remaining members after the owner exits.
  const group = await waitForGroupExit(pid, remainingMs(deadline, 750));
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

async function runSample(index, label, paths, env, options = {}) {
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
      ...(options.catalogRead ? { catalogRead: null } : {}),
    },
    runtime: {
      ready: false,
      maxRSS: unknown(
        options.runtimeRSS || options.ownedRSS
          ? "runtime high-water RSS is unavailable; current RSS is not a peak"
          : "Node ChildProcess has no per-child resourceUsage; no OS sampler is used",
      ),
      ...(options.runtimeRSS ? { rss: unknown("catalog checkpoint was not reached") } : {}),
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
  const releaseClient = () => {
    if (options.ownedRSS && client?.stdin && !client.stdin.destroyed && !client.stdin.writableEnded)
      client.stdin.end();
  };

  try {
    admitPhase(options.workDeadline, 1, "sample startup");
    const started = now();
    runtime = spawn(
      process.execPath,
      [paths.runtime, "--state-directory", paths.state, "--workspace", paths.workspace],
      { cwd: paths.workspace, detached: true, env, stdio: ["ignore", "pipe", "ignore"] },
    );
    runtimeWatch = watch(runtime);
    try {
      readyAt = (
        await runtimeWatch.line(
          (line) => line === READY,
          "runtime readiness",
          remainingMs(options.workDeadline, 12_000),
        )
      ).at;
      sample.timingsNs.startToReady = duration(started, readyAt);
      sample.timingsNs.startToReadyAttempt = sample.timingsNs.startToReady;
      sample.runtime.ready = true;
    } catch (error) {
      sample.timingsNs.startToReadyAttempt = duration(started);
      throw error;
    }

    const [socket, credential] = await Promise.all([
      runtimeWatch.line(
        (line) => line.startsWith("Socket: "),
        "runtime socket path",
        remainingMs(options.workDeadline, 2_000),
      ),
      runtimeWatch.line(
        (line) => line.startsWith("User credential: "),
        "runtime credential path",
        remainingMs(options.workDeadline, 2_000),
      ),
    ]);
    const socketPath = socket.line.slice("Socket: ".length);
    const credentialPath = credential.line.slice("User credential: ".length);
    assert.equal(socketPath, join(paths.state, "runtime.sock"));
    assert.equal(credentialPath, join(paths.state, "runtime-user.token"));

    admitPhase(options.workDeadline, 1, "sample client attach");
    attachStarted = now();
    client = spawn(process.execPath, ["--input-type=module", "-e", CLIENT], {
      cwd: paths.workspace,
      env: {
        ...env,
        SYPI_PACKED_ROOT: paths.package,
        SYPI_TEST_SOCKET: socketPath,
        SYPI_TEST_CREDENTIAL: credentialPath,
        ...(options.catalogRead ? { SYPI_CATALOG_READ: "true" } : {}),
        ...(options.ownedRSS ? { SYPI_OWNED_RSS_CHECKPOINT: "true" } : {}),
      },
      stdio: [options.ownedRSS ? "pipe" : "ignore", "pipe", "ignore"],
    });
    clientWatch = watch(client);
    const line = await clientWatch.line(
      (value) => value.startsWith("{"),
      "authenticated snapshot",
      remainingMs(options.workDeadline, 12_000),
    );
    const snapshot = JSON.parse(line.line);
    if (options.catalogRead) {
      assert.match(snapshot.attachedAtNs ?? "", /^\d+$/u, "client attach timestamp is missing");
      sample.timingsNs.readyToAuthenticatedSnapshot = duration(
        readyAt,
        BigInt(snapshot.attachedAtNs),
      );
    } else {
      sample.timingsNs.readyToAuthenticatedSnapshot = duration(readyAt, line.at);
    }
    sample.client.authenticatedSnapshot = {
      profileCount: snapshot.profileCount,
      profileLabel: snapshot.profileLabel,
      ...(options.expectedProfiles ? { profileId: snapshot.profileId } : {}),
      runtime: snapshot.runtime,
      providerLabel: snapshot.providerLabel,
      theme: snapshot.theme,
    };
    if (options.catalogRead) {
      sample.client.catalog = snapshot.catalog ?? unknown("catalog response was unavailable");
      sample.timingsNs.catalogRead = snapshot.catalog?.durationNs ?? null;
      sample.externalNetworkEffects = unknown(
        "provider/network instrumentation is unavailable for the measured runtime",
      );
    }
    if (options.ownedRSS) {
      try {
        sample.ownedStartupRSS = await observeOwnedStartupRSS(runtime, client, {
          expectedGroup: runtime.pid,
          deadline: options.workDeadline,
          checkpoint: "after-authenticated-catalog-snapshot",
        });
        if (sample.ownedStartupRSS.status !== "measured")
          fail(sample, "owned-startup-rss", new Error(sample.ownedStartupRSS.reason));
      } finally {
        releaseClient();
      }
    } else if (options.runtimeRSS) {
      sample.runtime.rss = await observeOwnedProcessRSS(runtime, {
        expectedGroup: runtime.pid,
        deadline: options.workDeadline,
        checkpoint: "after-authenticated-catalog-snapshot",
      });
      if (sample.runtime.rss.status !== "measured")
        fail(sample, "runtime-rss", new Error(sample.runtime.rss.reason));
    }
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
    if (options.expectedProfiles) {
      assert.equal(
        sample.client.authenticatedSnapshot.profileCount,
        options.expectedProfiles.length,
      );
      const expectedProfile = options.expectedProfiles.find(
        ({ id }) => id === sample.client.authenticatedSnapshot.profileId,
      );
      assert.ok(expectedProfile, "selected profile was absent from the prepared profile list");
      assert.equal(sample.client.authenticatedSnapshot.profileLabel, expectedProfile.label);
    } else {
      assert.equal(sample.client.authenticatedSnapshot.profileCount, 1);
      assert.equal(sample.client.authenticatedSnapshot.profileLabel, "Default");
    }
    assert.equal(sample.client.authenticatedSnapshot.runtime, "quiescent");
    assert.equal(
      sample.client.authenticatedSnapshot.providerLabel,
      "No provider binding configured",
    );
    assert.equal(sample.client.authenticatedSnapshot.theme, "light");

    await clientWatch.close(remainingMs(options.workDeadline, 5_000));
    sample.client.exit = clientWatch.state.exit;
    if (sample.client.exit?.code !== 0 || sample.client.exit?.signal !== null)
      throw new Error("packaged client did not exit cleanly after reading the workspace");
  } catch (error) {
    if (readyAt !== undefined && attachStarted !== undefined)
      sample.timingsNs.readyToSnapshotAttempt = duration(readyAt);
    fail(sample, sample.runtime.ready ? "attach" : "startup", error);
  } finally {
    releaseClient();
    try {
      await closeClient(
        sample,
        client,
        clientWatch,
        options.allowForcedTermination !== false,
        options.deadline,
      );
    } catch (error) {
      fail(sample, "client-cleanup", error);
    }
    try {
      await closeRuntime(
        sample,
        runtime,
        runtimeWatch,
        options.allowForcedTermination !== false,
        options.deadline,
      );
    } catch (error) {
      fail(sample, "runtime-cleanup", error);
    }
  }
  sample.outcome = sample.failures.length === 0 ? "success" : "failure";
  return sample;
}

async function catalogJournalSnapshot(paths, submissions, deadline, cleanupDeadline, onFailure) {
  const snapshot = {
    type: "journal-snapshot",
    outcome: "failure",
    lastSequence: null,
    submissions: [],
    cleanupComplete: false,
    failures: [],
  };
  let journal;
  let opening;
  let journalClosing;
  let closing = false;
  const operations = new Set();
  const track = (operation) => {
    const tracked = Promise.resolve(operation)
      .then(
        (value) => ({ status: "settled", value }),
        (error) => ({ status: "rejected", error }),
      )
      .finally(() => operations.delete(tracked));
    operations.add(tracked);
    return tracked;
  };
  const readBefore = async (operation) => {
    admitPhase(deadline, 1, "journal read");
    const result = await settleBefore(track(operation()), deadline);
    return result.status === "settled" ? result.value : result;
  };
  const failSnapshot = (error) => {
    snapshot.failures.push(errorText(error));
    onFailure?.(errorText(error));
  };
  try {
    admitPhase(deadline, 1, "journal module loading");
    const loaded = await settleBefore(
      import(
        pathToFileURL(join(paths.package, "dist/packages/runtime/src/storage/journal.js")).href
      ),
      deadline,
    );
    if (loaded.status !== "settled") throw new Error(`journal module loading ${loaded.status}`);
    const runtime = loaded.value;
    admitPhase(deadline, 1, "journal open");
    opening = track(
      runtime.openJournal(join(paths.state, "journal.sqlite")).then(async (openedJournal) => {
        journal = openedJournal;
        if (closing) {
          journalClosing ??= journal.close();
          await journalClosing;
        }
        return openedJournal;
      }),
    );
    const completed = await settleBefore(opening, deadline);
    const opened = completed.status === "settled" ? completed.value : completed;
    if (opened.status !== "settled")
      throw new Error(`journal open ${opened.status}; worker ownership is unverified`);
    journal = opened.value;
    const sequence = await readBefore(() => journal.lastSequence());
    if (sequence.status !== "settled") throw new Error(`journal sequence read ${sequence.status}`);
    snapshot.lastSequence = sequence.value;
    for (const submission of submissions) {
      admitPhase(deadline, 1, "journal discovery");
      const discovery = await readBefore(() =>
        journal.discoverSubmissions(submission.identity, "private-user"),
      );
      if (discovery.status !== "settled") throw new Error(`journal discovery ${discovery.status}`);
      const entries = discovery.value.submissions.filter(
        ({ scope }) => scope.submissionId === submission.submissionId,
      );
      if (discovery.value.truncated || entries.length !== 1)
        throw new Error(
          `journal did not discover exactly one admission for ${submission.submissionId}`,
        );
      const entry = entries[0];
      const receipt = await readBefore(() => journal.readSubmission(entry.scope));
      if (receipt.status !== "settled" || !receipt.value)
        throw new Error(
          `canonical journal receipt ${receipt.status} for ${submission.submissionId}`,
        );
      if (receipt.value.admissionSequence !== entry.admissionSequence)
        throw new Error(`journal admission sequence changed for ${submission.submissionId}`);
      snapshot.submissions.push({
        identity: submission.identity,
        submissionId: submission.submissionId,
        admissionSequence: entry.admissionSequence,
        receipt: receipt.value,
      });
    }
    snapshot.outcome = "success";
  } catch (error) {
    failSnapshot(error);
  } finally {
    closing = true;
    if (journal) {
      journalClosing ??= journal.close();
      const closed = await settleBefore(journalClosing, cleanupDeadline);
      snapshot.cleanupComplete = closed.status === "settled";
      if (!snapshot.cleanupComplete)
        failSnapshot(new Error(`journal close ${closed.status}; worker ownership is unverified`));
      else if (closed.value instanceof Error) failSnapshot(closed.value);
    }
    const settled = await settleBefore(Promise.all(operations), cleanupDeadline);
    if (settled.status !== "settled") {
      snapshot.cleanupComplete = false;
      failSnapshot(new Error("journal operations remain unsettled after close"));
    } else if (!journal) snapshot.cleanupComplete = opening === undefined;
    else if (opening && journalClosing && !snapshot.cleanupComplete) {
      const closed = await settleBefore(journalClosing, cleanupDeadline);
      snapshot.cleanupComplete = closed.status === "settled";
    }
  }
  if (snapshot.failures.length) snapshot.outcome = "failure";
  return snapshot;
}

async function stopOwnedSeedSession(controlPeer, target, deadline, observe) {
  admitPhase(deadline, 1, "owned seed stop snapshot");
  const opened = await settleBefore(observe(controlPeer.openWorkspace()), deadline);
  if (opened.status !== "settled") throw new Error(`control snapshot ${opened.status}`);
  const active = opened.value.activeStop;
  if (!active) return false;
  assert.equal(active.identity.sessionId, target.profileId);
  assert.deepEqual(active.identity, target.identity);
  assert.equal(active.submissionId, target.submissionId);
  assert.deepEqual(active.execution, target.execution);
  if (active.status === "active") {
    admitPhase(deadline, 1, "owned seed stop");
    const stopped = await settleBefore(
      observe(controlPeer.stopSession(active.identity, active.submissionId, active.execution)),
      deadline,
    );
    if (stopped.status !== "settled") throw new Error(`matching seed stop ${stopped.status}`);
  }
  return true;
}

async function seedRecordedCatalog(paths, count, onFailure, deadline, workDeadline) {
  const result = {
    type: "preparation",
    seed: CATALOG_SEED,
    requestedSessions: count,
    outcome: "failure",
    sessions: [],
    pages: [],
    submissions: [],
    profiles: [],
    defaultProfile: null,
    selectedProfile: null,
    providerCalls: 0,
    durationsNs: { runtimeStartup: null, sessionAdmission: null, catalogRead: null },
    cleanup: {
      clientClosed: false,
      controlClientClosed: false,
      applicationClosed: false,
      sessionSettled: true,
      operationsSettled: true,
      complete: false,
    },
    failures: [],
  };
  let application;
  let applicationOpening;
  let applicationStartFinished = false;
  let client;
  let controlClient;
  let controlPeer;
  let providerCalls = 0;
  let pendingTarget;
  let pendingSettlement;
  let pendingUnsubscribe;
  let failureReported = false;
  const identities = [];
  const preparationStarted = now();
  const preparationDeadline =
    preparationStarted + 75_000_000_000n < workDeadline
      ? preparationStarted + 75_000_000_000n
      : workDeadline;
  const cleanupDeadline =
    preparationStarted + 90_000_000_000n < deadline
      ? preparationStarted + 90_000_000_000n
      : deadline;
  let closing = false;
  const inFlight = new Set();
  const describe = (error) => result.failures.push(errorText(error));
  const recordFailure = (error) => {
    describe(error);
    if (!failureReported) {
      failureReported = true;
      onFailure?.(errorText(error), result);
    }
  };
  const track = (operation) => {
    let tracked;
    tracked = Promise.resolve(operation)
      .then(
        (value) => ({ status: "settled", value }),
        (error) => ({ status: "rejected", error }),
      )
      .finally(() => inFlight.delete(tracked));
    inFlight.add(tracked);
    return tracked;
  };
  const callBefore = async (operation, label) => {
    admitPhase(preparationDeadline, 1, label);
    const completion = await settleBefore(track(operation()), preparationDeadline);
    if (completion.status !== "settled")
      throw new Error(`${label} ${completion.status} before the preparation deadline`);
    if (completion.value.status === "rejected") throw completion.value.error;
    return completion.value.value;
  };
  try {
    const [runtime, local, profiles, rpc, session] = await callBefore(
      () =>
        Promise.all([
          import(
            pathToFileURL(join(paths.package, "dist/packages/runtime/src/service/application.js"))
              .href
          ),
          import(
            pathToFileURL(join(paths.package, "dist/packages/client/src/local-connection.js")).href
          ),
          import(
            pathToFileURL(join(paths.package, "dist/packages/client/src/remote-profile-peer.js"))
              .href
          ),
          import(
            pathToFileURL(join(paths.package, "dist/packages/protocol/src/rpc-envelope.js")).href
          ),
          import(
            pathToFileURL(join(paths.package, "dist/packages/protocol/src/session-contract.js"))
              .href
          ),
        ]),
      "seed module loading",
    );
    const runtimeStarted = now();
    admitPhase(preparationDeadline, 1, "seed runtime startup");
    applicationOpening = runtime
      .startPrivateRuntimeApplication({
        stateDirectory: paths.state,
        workspaceDirectory: paths.workspace,
        provider: {
          kind: "generate-content",
          label: "Offline catalog seed provider",
          credentialReference: "catalog-seed-account",
          modelReference: "catalog-seed-model",
          selection: {
            accountId: "catalog-seed-account",
            apiKey: "offline-only",
            model: "catalog-seed-v1",
          },
          maxOutputTokens: 32,
          fetcher: async () => {
            providerCalls++;
            return new Response(
              `data: ${JSON.stringify({ candidates: [{ index: 0, content: { role: "model", parts: [{ text: "Recorded seed v1." }] }, finishReason: "STOP" }] })}\n\n`,
              { headers: { "content-type": "text/event-stream" } },
            );
          },
        },
      })
      .then(
        async (opened) => {
          application = opened;
          applicationStartFinished = true;
          if (closing) await opened.close();
          return opened;
        },
        (error) => {
          applicationStartFinished = true;
          throw error;
        },
      );
    application = await callBefore(() => applicationOpening, "seed runtime startup");
    result.durationsNs.runtimeStartup = duration(runtimeStarted);
    const connect = (assign, clientInstanceId) =>
      local
        .connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
          ...(clientInstanceId === undefined ? {} : { clientInstanceId }),
        })
        .then(async (opened) => {
          assign(opened);
          if (closing) await opened.close();
          return opened;
        });
    client = await callBefore(
      () =>
        connect((opened) => {
          client = opened;
        }, "private-user"),
      "seed client authentication",
    );
    controlClient = await callBefore(
      () =>
        connect((opened) => {
          controlClient = opened;
        }),
      "control client authentication",
    );
    const peer = profiles.createRemoteProfilePeer(client);
    controlPeer = profiles.createRemoteProfilePeer(controlClient);
    if (!peer.pageRecordedSessions) throw new Error("recorded session peer is unavailable");
    const initial = await callBefore(() => peer.openWorkspace(), "initial workspace read");
    const defaultProfile = initial.profiles.find(({ label }) => label === "Default");
    if (!defaultProfile) throw new Error("prepared state omitted its default profile");
    result.defaultProfile = { id: defaultProfile.id, label: defaultProfile.label };
    result.profiles.push(result.defaultProfile);
    let requestNumber = 0;
    const rpcCall = (method, params) =>
      client
        .sendFrame(rpc.encodeRpcRequest(method, `catalog-seed-${++requestNumber}`, params))
        .then(rpc.parseRpcEnvelope);
    const admissionStarted = now();
    for (let index = 0; index < count; index++) {
      const created = await callBefore(
        () => peer.createProfile(`Catalog ${CATALOG_SEED} ${index}`),
        "profile creation",
      );
      if (created.status !== "created") throw new Error(`session profile ${index} was not created`);
      const preparedProfile = { id: created.profile.id, label: created.profile.displayName };
      result.profiles.push(preparedProfile);
      await callBefore(
        () => controlPeer.selectProfile(created.profile.id),
        "control profile selection",
      );
      const selected = await callBefore(
        () => peer.selectProfile(created.profile.id),
        "profile selection",
      );
      const projection = session.parseControlFrame(selected.snapshotFrame).value;
      const recent = projection.recent;
      if (!Array.isArray(recent)) throw new Error("selected profile omitted its ready execution");
      const entry = recent.at(-1);
      const rawExecution = entry?.event?.execution;
      if (!rawExecution || typeof rawExecution !== "object")
        throw new Error("selected profile omitted its execution identity");
      const rawIdentity = projection.identity;
      if (
        !rawIdentity ||
        typeof rawIdentity !== "object" ||
        rawIdentity.sessionId !== created.profile.id
      )
        throw new Error("selected profile omitted its matching journal identity");
      const execution = { ...rawExecution };
      const identity = { ...rawIdentity };
      const submissionId = `catalog-seed-${index}`;
      const target = { profileId: created.profile.id, identity, submissionId, execution };
      pendingTarget = target;
      result.cleanup.sessionSettled = false;
      let resolveTerminal;
      const terminal = new Promise((resolve) => {
        resolveTerminal = resolve;
      });
      pendingUnsubscribe = client.onFrame((frame) => {
        try {
          const envelope = rpc.parseRpcEnvelope(frame);
          if (envelope.kind === "notification" && envelope.method === "runtime.session.terminal")
            resolveTerminal({ status: "terminal", params: envelope.params });
        } catch (error) {
          recordFailure(new Error(`seed notification could not be observed: ${errorText(error)}`));
        }
      });
      admitPhase(preparationDeadline, 1, "seed submission");
      const submitted = track(
        rpcCall("client.session.submit", {
          sequenceId: submissionId,
          payload: { text: `Recorded catalog seed v1 message ${index}.` },
          selectionRevision: selected.runtime.selectionRevision,
        }),
      );
      pendingSettlement = Promise.all([submitted, terminal]);
      const completion = await settleBefore(pendingSettlement, preparationDeadline);
      if (completion.status !== "settled")
        throw new Error(`session ${index} submission/terminal observation ${completion.status}`);
      const [submitResult, terminalResult] = completion.value;
      if (terminalResult.status !== "terminal")
        throw new Error(`session ${index} terminal notification was unavailable`);
      result.cleanup.sessionSettled = true;
      pendingTarget = undefined;
      pendingSettlement = undefined;
      pendingUnsubscribe?.();
      pendingUnsubscribe = undefined;
      if (
        submitResult.status !== "settled" ||
        submitResult.value.kind !== "response" ||
        !("result" in submitResult.value)
      )
        throw new Error(`session ${index} admission response was unavailable`);
      const params = terminalResult.params;
      if (!params || params.status !== "completed")
        throw new Error(`session ${index} did not complete`);
      if (
        params.submissionId !== submissionId ||
        !params.identity ||
        typeof params.identity !== "object"
      )
        throw new Error(`session ${index} terminal identity was invalid`);
      const terminalIdentity = { ...params.identity };
      assert.deepEqual(terminalIdentity, identity);
      identities.push(terminalIdentity);
      result.submissions.push({ identity, submissionId: params.submissionId, execution });
    }
    result.durationsNs.sessionAdmission = duration(admissionStarted);
    result.providerCalls = providerCalls;
    if (providerCalls !== count)
      throw new Error(`expected ${count} offline provider calls, observed ${providerCalls}`);
    const finalSnapshot = await callBefore(() => peer.openWorkspace(), "final workspace read");
    const selectedProfile = finalSnapshot.profiles.find(
      ({ id }) => id === finalSnapshot.runtime.profile.id,
    );
    if (!selectedProfile)
      throw new Error("final selected profile was absent from the prepared profile list");
    const finalProfiles = finalSnapshot.profiles.map(({ id, label }) => ({ id, label }));
    assert.deepEqual(
      finalProfiles.toSorted((a, b) => a.id.localeCompare(b.id)),
      result.profiles.toSorted((a, b) => a.id.localeCompare(b.id)),
      "prepared profiles changed during seeding",
    );
    result.profiles = finalProfiles;
    result.selectedProfile = { id: selectedProfile.id, label: selectedProfile.label };
    let cursor;
    const catalogStarted = now();
    do {
      const page = await callBefore(
        () => peer.pageRecordedSessions(cursor),
        "seed catalog page read",
      );
      result.pages.push(page);
      cursor = page.nextCursor;
      if (result.pages.length > 6)
        throw new Error("seed catalog pagination exceeded the workload bound");
    } while (cursor !== null);
    result.durationsNs.catalogRead = duration(catalogStarted);
    result.sessions = result.pages.flatMap(({ sessions }) => sessions);
    const expected = identities.toSorted((a, b) => a.sessionId.localeCompare(b.sessionId));
    const actual = result.sessions.toSorted((a, b) => a.sessionId.localeCompare(b.sessionId));
    assert.deepEqual(
      actual,
      expected,
      "seed catalog did not contain exactly the admitted session identities",
    );
    assert.equal(new Set(actual.map(({ sessionId }) => sessionId)).size, count);
    if (actual.length) {
      assert.ok(
        actual.every(
          ({ runtimeId, historyId }) =>
            runtimeId === actual[0].runtimeId && historyId === actual[0].historyId,
        ),
      );
    }
  } catch (error) {
    recordFailure(error);
  } finally {
    closing = true;
    const stopDeadline = cleanupDeadline - 8_000_000_000n;
    if (pendingTarget && pendingSettlement && !result.cleanup.sessionSettled) {
      let stopTargetFound = false;
      try {
        stopTargetFound = await stopOwnedSeedSession(
          controlPeer,
          pendingTarget,
          stopDeadline,
          (operation) =>
            track(operation).then((completion) => {
              if (completion.status === "rejected") throw completion.error;
              return completion.value;
            }),
        );
      } catch (error) {
        recordFailure(error);
      }
      const settled = await settleBefore(pendingSettlement, stopDeadline);
      result.cleanup.sessionSettled =
        settled.status === "settled" && settled.value[1]?.status === "terminal";
      if (!result.cleanup.sessionSettled) {
        recordFailure(
          new Error(
            stopTargetFound
              ? "targeted seed session did not settle before cleanup deadline"
              : "seed session was not settled or visible as an owned active stop target",
          ),
        );
      } else {
        pendingTarget = undefined;
        pendingSettlement = undefined;
      }
    }
    try {
      if (!application) {
        result.cleanup.applicationClosed = !applicationOpening || applicationStartFinished;
        if (!result.cleanup.applicationClosed)
          recordFailure(
            new Error("seed runtime startup is still unresolved; ownership is incomplete"),
          );
      } else {
        const closed = await settleBefore(application.close(), cleanupDeadline);
        result.cleanup.applicationClosed = closed.status === "settled";
        if (!result.cleanup.applicationClosed)
          recordFailure(new Error(`seed application close ${closed.status}`));
      }
    } catch (error) {
      recordFailure(error);
    }
    try {
      if (!client) result.cleanup.clientClosed = true;
      else {
        const closed = await settleBefore(client.close(), cleanupDeadline);
        result.cleanup.clientClosed = closed.status === "settled";
        if (!result.cleanup.clientClosed)
          recordFailure(new Error(`seed client close ${closed.status}`));
      }
    } catch (error) {
      recordFailure(error);
    }
    try {
      if (!controlClient) result.cleanup.controlClientClosed = true;
      else {
        const closed = await settleBefore(controlClient.close(), cleanupDeadline);
        result.cleanup.controlClientClosed = closed.status === "settled";
        if (!result.cleanup.controlClientClosed)
          recordFailure(new Error(`control client close ${closed.status}`));
      }
    } catch (error) {
      recordFailure(error);
    }
    if (pendingSettlement) {
      const settled = await settleBefore(pendingSettlement, cleanupDeadline);
      result.cleanup.sessionSettled =
        settled.status === "settled" && settled.value[1]?.status === "terminal";
    }
    pendingUnsubscribe?.();
    const outstanding = await settleBefore(Promise.all(inFlight), cleanupDeadline);
    result.cleanup.operationsSettled = outstanding.status === "settled";
    if (!result.cleanup.operationsSettled)
      recordFailure(
        new Error("seed operations remain unsettled after owned application/client close"),
      );
    result.cleanup.complete =
      result.cleanup.clientClosed &&
      result.cleanup.controlClientClosed &&
      result.cleanup.applicationClosed &&
      result.cleanup.sessionSettled &&
      result.cleanup.operationsSettled;
  }
  result.providerCalls = providerCalls;
  result.outcome = result.failures.length === 0 && result.cleanup.complete ? "success" : "failure";
  result.preparationDurationNs = duration(preparationStarted);
  return result;
}

async function runCatalogWorkload(caseName, runtimeRSS = false, ownedRSS = false) {
  const deadline = now() + 150_000_000_000n;
  const workDeadline = deadline - 20_000_000_000n;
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
  const report = join(output, `private-catalog-startup-${process.pid}-${Date.now()}.jsonl`);
  const fd = openSync(report, "wx", 0o600);
  const writeRecord = (value) => writeSync(fd, `${JSON.stringify(value)}\n`);
  writeRecord({
    type: "metadata",
    caseName,
    workload:
      "packed private runtime startup, authenticated snapshot, and bounded recorded-session pages",
    recordedAt: new Date().toISOString(),
    node: { version: process.version, executable: process.execPath },
    os: { platform: process.platform, release: release(), architecture: process.arch },
    archiveSha256: archiveHash,
    expectedArchiveSha256: expectedArchiveHash,
    fixture: {
      seed: CATALOG_SEED,
      syntheticSessions: 300,
      syntheticMessage: "Recorded catalog seed v1 message <index>.",
      sessionPreparationExcludedFromStartup: true,
    },
    sampleCount: 2,
    sampleLabels: ["empty-catalog", "300-recorded-sessions"],
    warmups: 0,
    cachePolicy: "no cache flush; neither sample is claimed cold",
    clock: { source: "process.hrtime.bigint()", unit: "nanoseconds", monotonic: true },
    resources: {
      clientProcess: {
        source: "process.resourceUsage().maxRSS in each packaged client process",
        unit: "kilobytes (Node API)",
        semantics:
          "per-process high-water RSS through all catalog pages; not heap; excludes runtime and descendants",
      },
      runtimeProcess: runtimeRSS
        ? {
            source: "/bin/ps -p <owned PID> -o pid=,pgid=,rss=",
            unit: "KiB",
            checkpoint: "after-authenticated-catalog-snapshot",
            semantics: "current owned runtime RSS only; not high-water, heap, or tree RSS",
          }
        : unknown(
            ownedRSS
              ? "runtime current RSS is reported in ownedStartupProcesses; runtime peak is unavailable"
              : "Node ChildProcess has no per-child resourceUsage; no OS sampler is used",
          ),
      ...(ownedRSS
        ? {
            ownedStartupProcesses: {
              source:
                "/bin/ps -p <owned runtime PID>,<owned client PID>,<controller PID> -o pid=,ppid=,pgid=,rss=",
              unit: "KiB",
              checkpoint: "after-authenticated-catalog-snapshot",
              window:
                "observer.startedAtNs through observer.endedAtNs, process.hrtime.bigint nanoseconds",
              semantics:
                "same-query current RSS of named runtime and authenticated catalog client only; controller excluded; shared pages double-counted; non-atomic window; not peak, arbitrary tree, unique physical memory, whole interactive TUI, or a performance win",
            },
          }
        : {}),
      concurrentProcessTree: unknown(
        "no process-tree RSS census; per-process peaks are not summed",
      ),
      workersAndEscapedDescendants: unknown(
        "runtime process-group emptiness is checked; client descendants are not censused; this is not an OS sandbox",
      ),
    },
    effects:
      "catalog preparation uses an injected offline provider; measured samples submit no producer; journal evidence checks admissions/effects after runtime close; external network/provider counters are unknown",
  });

  let scratch;
  let cleanupIncomplete = false;
  const samples = [];
  const recordNotRun = (index, label, phase, message) => {
    if (samples.some((sample) => sample.index === index)) return;
    const sample = {
      type: "sample",
      index,
      label,
      outcome: "not-run",
      started: false,
      catalogExpectedCount: index === 1 ? 0 : 300,
      failures: [{ phase, message }],
    };
    samples.push(sample);
    writeRecord(sample);
  };
  const recordPreparationFailure = (message) => {
    writeRecord({ type: "preparation-failure", outcome: "failure", message });
    recordNotRun(1, "empty-catalog", "preparation", message);
    recordNotRun(2, "300-recorded-sessions", "preparation", message);
  };
  try {
    assert.equal(
      archiveHash,
      expectedArchiveHash,
      "prepared archive hash changed or is unavailable",
    );
    scratch = mkdtempSync(join(realpathSync(tmpdir()), "sypi-catalog-startup-"));
    const packageRoot = join(scratch, "package");
    const home = join(scratch, "home");
    const tmp = join(scratch, "tmp");
    const empty = {
      package: packageRoot,
      runtime: join(packageRoot, "dist/packages/runtime/src/main.js"),
      state: join(scratch, "state-empty"),
      workspace: join(scratch, "workspace-empty"),
    };
    const populated = {
      package: packageRoot,
      runtime: join(packageRoot, "dist/packages/runtime/src/main.js"),
      state: join(scratch, "state-300"),
      workspace: join(scratch, "workspace-300"),
    };
    for (const directory of [
      home,
      tmp,
      empty.state,
      empty.workspace,
      populated.state,
      populated.workspace,
    ])
      mkdirSync(directory, { mode: 0o700 });
    const markers = [empty.workspace, populated.workspace].map((workspace) =>
      join(workspace, "existing-workspace.txt"),
    );
    for (const marker of markers)
      writeFileSync(marker, "existing private workspace\n", { mode: 0o600 });
    admitPhase(workDeadline, 10_000, "archive extraction");
    execFileSync("tar", ["-xzf", archive, "-C", scratch], {
      stdio: "ignore",
      timeout: remainingMs(workDeadline, 10_000),
    });
    assert.ok(
      existsSync(empty.runtime) &&
        existsSync(join(packageRoot, "dist/packages/runtime/src/service/application.js")) &&
        existsSync(join(packageRoot, "dist/packages/client/src/local-connection.js")) &&
        existsSync(join(packageRoot, "dist/packages/client/src/remote-profile-peer.js")),
      "packed runtime or authenticated client entry points are missing",
    );
    const env = { HOME: home, PATH: process.env["PATH"] ?? "/usr/bin:/bin", TMPDIR: tmp };
    const preparation = await seedRecordedCatalog(
      populated,
      300,
      (message, partial) => {
        recordPreparationFailure(message);
        writeRecord({ ...partial, type: "preparation-failure-detail" });
      },
      deadline,
      workDeadline,
    );
    preparation.archiveSha256 = archiveHash;
    writeRecord(preparation);
    if (!preparation.cleanup.complete) cleanupIncomplete = true;
    let journalBefore;
    if (preparation.outcome === "success" && !cleanupIncomplete) {
      journalBefore = await catalogJournalSnapshot(
        populated,
        preparation.submissions,
        workDeadline,
        deadline,
        recordPreparationFailure,
      );
      journalBefore.label = "after-seed-closed";
      writeRecord(journalBefore);
      if (journalBefore.outcome !== "success") {
        preparation.outcome = "failure";
        preparation.failures.push("post-seed journal evidence was unavailable");
        recordPreparationFailure("post-seed journal evidence was unavailable");
        if (!journalBefore.cleanupComplete) cleanupIncomplete = true;
      }
    }

    if (preparation.outcome === "success" && !cleanupIncomplete) {
      admitPhase(workDeadline, 25_000, "empty sample");
      const emptySample = await runSample(1, "empty-catalog", empty, env, {
        catalogRead: true,
        runtimeRSS,
        ownedRSS,
        deadline,
        workDeadline,
        allowForcedTermination: false,
      });
      emptySample.catalogExpectedCount = 0;
      samples.push(emptySample);
      writeRecord(emptySample);
      if (
        emptySample.shutdown.processGroup?.status !== "empty" ||
        !emptySample.client.closeObserved ||
        emptySample.runtime.rss?.observer?.cleanupComplete === false ||
        emptySample.ownedStartupRSS?.observer?.cleanupComplete === false
      )
        cleanupIncomplete = true;
    }
    if (!cleanupIncomplete && preparation.outcome === "success" && journalBefore) {
      admitPhase(workDeadline, 25_000, "populated sample");
      const populatedSample = await runSample(2, "300-recorded-sessions", populated, env, {
        catalogRead: true,
        runtimeRSS,
        ownedRSS,
        deadline,
        workDeadline,
        allowForcedTermination: false,
        expectedProfiles: preparation.profiles,
      });
      populatedSample.catalogExpectedCount = 300;
      samples.push(populatedSample);
      writeRecord(populatedSample);
      const runtimeClosed =
        populatedSample.shutdown.processGroup?.status === "empty" &&
        populatedSample.client.closeObserved &&
        populatedSample.runtime.rss?.observer?.cleanupComplete !== false &&
        populatedSample.ownedStartupRSS?.observer?.cleanupComplete !== false;
      if (runtimeClosed) {
        const journalAfter = await catalogJournalSnapshot(
          populated,
          preparation.submissions,
          workDeadline,
          deadline,
          (message) =>
            writeRecord({ type: "verification-failure", index: 2, outcome: "failure", message }),
        );
        journalAfter.label = "after-measured-runtime-closed";
        populatedSample.journalAfter = journalAfter;
        if (journalAfter.outcome !== "success") {
          populatedSample.failures.push("post-runtime journal evidence was unavailable");
          if (!journalAfter.cleanupComplete) cleanupIncomplete = true;
        } else {
          if (journalAfter.lastSequence !== journalBefore.lastSequence) {
            populatedSample.failures.push("runtime startup changed the journal sequence");
          } else {
            try {
              assert.deepEqual(journalAfter.submissions, journalBefore.submissions);
            } catch {
              populatedSample.failures.push(
                "runtime startup changed canonical admission/effect journal evidence",
              );
            }
          }
        }
      } else {
        populatedSample.journalAfter = unknown(
          "runtime/client cleanup was incomplete; journal evidence was not opened",
        );
        cleanupIncomplete = true;
      }
      populatedSample.outcome = populatedSample.failures.length === 0 ? "success" : "failure";
      writeRecord({
        type: "sample-verification",
        index: 2,
        outcome: populatedSample.outcome,
        journalAfter: populatedSample.journalAfter,
        failures: populatedSample.failures,
      });
      if (!runtimeClosed) cleanupIncomplete = true;
    } else {
      recordNotRun(
        1,
        "empty-catalog",
        "preparation",
        "not launched because required seed/journal evidence or cleanup was incomplete",
      );
      recordNotRun(
        2,
        "300-recorded-sessions",
        "preparation",
        "not launched because required seed/journal evidence or cleanup was incomplete",
      );
    }
    for (const marker of markers)
      assert.equal(readFileSync(marker, "utf8"), "existing private workspace\n");
  } catch (error) {
    recordPreparationFailure(errorText(error));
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
  const preparation = records.find(({ type }) => type === "preparation");
  const measured = records.filter(({ type }) => type === "sample");
  for (const verification of records.filter(({ type }) => type === "sample-verification")) {
    const sample = measured.find(({ index }) => index === verification.index);
    if (sample)
      Object.assign(sample, {
        outcome: verification.outcome,
        journalAfter: verification.journalAfter,
        failures: verification.failures,
      });
  }
  assert.ok(
    metadata && preparation,
    "measurement metadata or fixture preparation record is missing",
  );
  assert.equal(cleanupIncomplete, false, `cleanup was incomplete; see ${report}`);
  assert.equal(metadata.archiveSha256, expectedArchiveHash);
  assert.equal(
    existsSync(archive) ? createHash("sha256").update(readFileSync(archive)).digest("hex") : null,
    expectedArchiveHash,
    "prepared archive changed or disappeared during measurement",
  );
  if (ownedRSS) {
    for (const sample of measured) {
      const rss = sample.ownedStartupRSS;
      assert.equal(rss.status, "measured");
      assert.notEqual(rss.runtime.pid, rss.client.pid);
      assert.equal(rss.runtime.parentPID, process.pid);
      assert.equal(rss.client.parentPID, process.pid);
      assert.ok(rss.runtime.currentKiB > 0 && rss.client.currentKiB > 0);
      assert.equal(rss.currentKiB, rss.runtime.currentKiB + rss.client.currentKiB);
      assert.equal(rss.observer.cleanupComplete, true);
      assert.ok(BigInt(rss.observer.endedAtNs) <= BigInt(rss.observer.deadlineAtNs));
      assert.equal(sample.runtime.maxRSS.status, "unknown");
      assert.equal(sample.processTreeMaxRSS.status, "unknown");
    }
  }
  if (runtimeRSS) {
    for (const sample of measured) {
      assert.equal(sample.runtime.rss.status, "measured");
      assert.ok(sample.runtime.rss.currentKiB > 0);
      assert.equal(sample.runtime.rss.pid, sample.runtime.rss.group);
      assert.equal(sample.runtime.rss.observer.cleanupComplete, true);
      assert.ok(
        BigInt(sample.runtime.rss.observer.endedAtNs) >=
          BigInt(sample.runtime.rss.observer.startedAtNs),
      );
      assert.equal(sample.runtime.maxRSS.status, "unknown");
      assert.equal(sample.processTreeMaxRSS.status, "unknown");
    }
  }
  assert.equal(metadata.sampleCount, 2);
  assert.deepEqual(metadata.sampleLabels, ["empty-catalog", "300-recorded-sessions"]);
  assert.equal(metadata.fixture.seed, CATALOG_SEED);
  assert.equal(metadata.fixture.syntheticSessions, 300);
  assert.equal(preparation.outcome, "success", `fixture preparation failed; see ${report}`);
  assert.equal(preparation.archiveSha256, expectedArchiveHash);
  assert.equal(preparation.cleanup.complete, true);
  assert.equal(preparation.providerCalls, 300);
  assert.equal(preparation.submissions.length, 300);
  assert.equal(preparation.defaultProfile.label, "Default");
  assert.ok(
    preparation.profiles.some(
      ({ id, label }) =>
        id === preparation.defaultProfile.id && label === preparation.defaultProfile.label,
    ),
  );
  assert.ok(
    preparation.selectedProfile &&
      preparation.profiles.some(
        ({ id, label }) =>
          id === preparation.selectedProfile.id && label === preparation.selectedProfile.label,
      ),
  );
  assert.equal(preparation.sessions.length, 300);
  assert.equal(new Set(preparation.sessions.map(({ sessionId }) => sessionId)).size, 300);
  assert.deepEqual(
    preparation.pages.map(({ sessions, nextCursor, truncated }) => ({
      count: sessions.length,
      hasNext: nextCursor !== null,
      truncated,
    })),
    [
      { count: 64, hasNext: true, truncated: true },
      { count: 64, hasNext: true, truncated: true },
      { count: 64, hasNext: true, truncated: true },
      { count: 64, hasNext: true, truncated: true },
      { count: 44, hasNext: false, truncated: false },
    ],
  );
  assert.deepEqual(measured, samples);
  assert.equal(measured.length, 2);
  assert.deepEqual(
    measured.map(({ label }) => label),
    ["empty-catalog", "300-recorded-sessions"],
  );
  for (const [index, sample] of measured.entries()) {
    assert.equal(sample.outcome, "success", `sample ${sample.index} failed; see ${report}`);
    assert.equal(sample.runtime.ready, true);
    assert.equal(sample.client.authenticatedSnapshot.runtime, "quiescent");
    if (index === 1) {
      const selectedProfile = preparation.profiles.find(
        ({ id }) => id === sample.client.authenticatedSnapshot.profileId,
      );
      assert.ok(
        selectedProfile,
        "measured selected profile was absent from the prepared profile list",
      );
      assert.equal(sample.client.authenticatedSnapshot.profileLabel, selectedProfile.label);
    } else {
      assert.equal(sample.client.authenticatedSnapshot.profileCount, 1);
      assert.equal(sample.client.authenticatedSnapshot.profileLabel, "Default");
    }
    assert.equal(sample.externalNetworkEffects.status, "unknown");
    assert.equal(sample.client.catalog.pages.length, index === 0 ? 1 : 5);
    assert.equal(sample.client.catalog.sessions.length, index === 0 ? 0 : 300);
    assert.match(sample.timingsNs.startToReady, /^\d+$/u);
    assert.match(sample.timingsNs.readyToAuthenticatedSnapshot, /^\d+$/u);
    assert.match(sample.timingsNs.catalogRead, /^\d+$/u);
    assert.equal(sample.shutdown.noticeSeen, true);
    assert.equal(sample.shutdown.cleanExit, true);
    assert.equal(sample.shutdown.processGroup.status, "empty");
    assert.equal(sample.client.cleanExit, true);
    assert.equal(sample.client.closeObserved, true);
    assert.equal(
      new Set(sample.client.catalog.sessions.map(({ sessionId }) => sessionId)).size,
      index === 0 ? 0 : 300,
    );
    if (index === 1) {
      assert.equal(sample.journalAfter.outcome, "success");
      const actual = sample.client.catalog.sessions.toSorted((a, b) =>
        a.sessionId.localeCompare(b.sessionId),
      );
      const expected = preparation.sessions.toSorted((a, b) =>
        a.sessionId.localeCompare(b.sessionId),
      );
      assert.deepEqual(
        actual,
        expected,
        "measured pages changed the prepared session identities or scope",
      );
      assert.deepEqual(
        sample.client.catalog.pages.map(({ sessions, nextCursor, truncated }) => ({
          count: sessions.length,
          hasNext: nextCursor !== null,
          truncated,
        })),
        [
          { count: 64, hasNext: true, truncated: true },
          { count: 64, hasNext: true, truncated: true },
          { count: 64, hasNext: true, truncated: true },
          { count: 64, hasNext: true, truncated: true },
          { count: 44, hasNext: false, truncated: false },
        ],
      );
    } else {
      assert.deepEqual(sample.client.catalog.pages[0], {
        sessions: [],
        nextCursor: null,
        truncated: false,
      });
    }
  }
}

await test(CATALOG_CASE, { timeout: 160_000 }, () => runCatalogWorkload(CATALOG_CASE));
await test(OWNED_RSS_CATALOG_CASE, { timeout: 160_000 }, () =>
  runCatalogWorkload(OWNED_RSS_CATALOG_CASE, false, true),
);
await test(RSS_CATALOG_CASE, { timeout: 160_000 }, () =>
  runCatalogWorkload(RSS_CATALOG_CASE, true),
);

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

await test(CASE, async () => {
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
  for (const verification of records.filter(({ type }) => type === "sample-verification")) {
    const sample = measured.find(({ index }) => index === verification.index);
    if (sample)
      Object.assign(sample, {
        outcome: verification.outcome,
        journalAfter: verification.journalAfter,
        failures: verification.failures,
      });
  }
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
  assert.equal(measured.length, 3);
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
