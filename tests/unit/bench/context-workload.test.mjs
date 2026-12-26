import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  fixture as shortFixture,
  corpusFixture,
  expectedEvents,
  isRequestContext,
} from "../../../bench/context-sample.mjs";

const CASE = "packed context workflow records real samples without inferred costs";
const sourceRoot = fileURLToPath(new URL("../../../", import.meta.url));
const childSource = fileURLToPath(new URL("../../../bench/context-sample.mjs", import.meta.url));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const unknown = (reason) => ({ status: "unknown", reason });
const within = (root, path) => {
  const name = relative(root, path);
  return name === "" || (!name.startsWith(`..${sep}`) && name !== ".." && !isAbsolute(name));
};

function census(args) {
  try {
    return execFileSync("/bin/ps", [...args, "-o", "pid=,ppid=,pgid=,uid=,lstart="], {
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 524_288,
      env: { LC_ALL: "C" },
    })
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/u.exec(line);
        assert.ok(match, "unparseable process census");
        return {
          pid: Number(match[1]),
          ppid: Number(match[2]),
          pgid: Number(match[3]),
          uid: Number(match[4]),
          start: match[5].trim(),
        };
      });
  } catch (error) {
    if (
      error.status === 1 &&
      String(error.stdout ?? "").trim() === "" &&
      String(error.stderr ?? "").trim() === ""
    )
      return [];
    throw error;
  }
}

function identity(pid) {
  const rows = census(["-p", String(pid)]);
  assert.equal(rows.length, 1, "child identity unavailable");
  const row = rows[0];
  assert.equal(row.pid, pid);
  assert.equal(row.ppid, process.pid);
  assert.equal(row.pgid, pid, "child escaped its admitted process group");
  assert.equal(row.uid, process.getuid());
  return row;
}

function groupMembers(pgid) {
  return census(["-A"]).filter((row) => row.pgid === pgid);
}

function checkOwnedGroup(owner) {
  assert.deepEqual(identity(owner.pid), owner, "child identity changed");
  const members = groupMembers(owner.pgid);
  assert.deepEqual(members, [owner], "unexpected group member; refuse signaling");
}

async function sample(index, root, temporary, fixture) {
  const directory = join(temporary, `sample-${index}`);
  mkdirSync(directory, { mode: 0o700 });
  const home = join(directory, "home");
  mkdirSync(home, { mode: 0o700 });
  const result = {
    index,
    argv: [process.execPath, childSource],
    environment: {
      HOME: home,
      TMPDIR: directory,
      LC_ALL: "C",
      TZ: "UTC",
      SYPI_PACKED_ROOT: root,
      SYPI_CONTEXT_DIRECTORY: directory,
      SYPI_CONTEXT_CORPUS: fixture.version,
    },
    failures: [],
    pid: null,
    identity: null,
    report: null,
    exit: null,
    groupRetired: false,
    stderr: "",
  };
  const child = spawn(process.execPath, [childSource], {
    cwd: directory,
    detached: true,
    env: result.environment,
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  result.pid = child.pid ?? null;
  const timers = [];
  let closed = false;
  let owner;
  const fail = (error) =>
    result.failures.push(error instanceof Error ? error.message : String(error));
  const terminate = (signal) => {
    if (closed) return;
    try {
      assert.ok(owner, "no verified owner; refuse signaling");
      checkOwnedGroup(owner);
      process.kill(-owner.pgid, signal);
    } catch (error) {
      fail(error);
    }
  };
  child.stderr.on("data", (bytes) => {
    result.stderr = (result.stderr + bytes.toString()).slice(0, 4096);
  });
  child.on("error", fail);
  child.on("message", (message) => {
    try {
      if (message?.kind === "ready") {
        assert.equal(message.pid, child.pid);
        assert.equal(owner, undefined, "duplicate readiness");
        owner = identity(child.pid);
        checkOwnedGroup(owner);
        result.identity = owner;
        child.send({ kind: "run" }, (error) => {
          if (error) fail(error);
        });
      } else if (message?.kind === "result") {
        assert.equal(result.report, null, "duplicate result");
        assert.ok(
          Buffer.byteLength(JSON.stringify(message.report)) <= 1_048_576,
          "sample report exceeds bound",
        );
        assert.equal(message.report.pid, child.pid);
        result.report = message.report;
      } else throw new Error("unknown child message");
    } catch (error) {
      fail(error);
    }
  });
  const close = new Promise((resolveClose) =>
    child.once("close", (code, signal) => {
      closed = true;
      result.exit = { code, signal };
      resolveClose(true);
    }),
  );
  timers.push(
    setTimeout(() => {
      if (closed) return;
      fail(new Error("sample exceeded 50-second workflow deadline"));
      try {
        assert.ok(owner, "no verified owner for cancellation");
        checkOwnedGroup(owner);
        if (child.connected)
          child.send({ kind: "cancel" }, (error) => {
            if (error) fail(error);
          });
      } catch (error) {
        fail(error);
      }
    }, 50_000),
  );
  timers.push(setTimeout(() => terminate("SIGTERM"), 51_000));
  timers.push(setTimeout(() => terminate("SIGKILL"), 52_000));
  let timeout;
  const reaped = await Promise.race([
    close,
    // test-lint-allow no-real-sleep: a hung benchmark child gives no event, so only a deadline ends the sample
    new Promise((resolveDeadline) => {
      timeout = setTimeout(() => resolveDeadline(false), 53_000);
    }),
  ]);
  clearTimeout(timeout);
  for (const timer of timers) clearTimeout(timer);
  if (!reaped) {
    fail(new Error("child close/reap unavailable within deadline; ownership retained"));
    child.unref();
    child.channel?.unref();
    child.stderr.unref();
  }
  try {
    assert.ok(owner, "no verified process-group owner");
    const members = groupMembers(owner.pgid);
    result.retirementCensus = members;
    assert.equal(members.length, 0, "owned group remains after child close");
    try {
      process.kill(-owner.pgid, 0);
      throw new Error("positive group still exists after empty census");
    } catch (error) {
      assert.equal(error.code, "ESRCH", "group retirement unavailable");
    }
    assert.equal(reaped, true, "child was not reaped");
    result.groupRetired = true;
  } catch (error) {
    fail(error);
  }
  if (!result.report) fail(new Error("child returned no measured sample"));
  if (result.exit?.code !== 0 || result.exit?.signal !== null)
    fail(new Error("child did not exit successfully"));
  return result;
}

function verifyInputs(manifest, root) {
  const entries = Object.entries(manifest);
  assert.ok(entries.length > 0, "empty compiled input manifest");
  for (const [path, digest] of entries) {
    assert.ok(isAbsolute(path) && within(root, path), "input outside compiled root");
    assert.match(digest, /^[a-f0-9]{64}$/u);
    assert.equal(hash(readFileSync(path)), digest, `compiled input changed: ${path}`);
  }
  return entries.length;
}

for (const [name, fixture] of [
  [CASE, shortFixture],
  ["packed multi-turn corpus preserves actual history and tool results", corpusFixture],
])
  await test(name, async () => {
    const report = {
      version: "packed-context-baseline-v1",
      fixture,
      corpusBytes: Object.fromEntries(
        Object.entries(fixture)
          .filter(([, value]) => typeof value === "string" || Array.isArray(value))
          .map(([key, value]) => [
            key,
            Array.isArray(value)
              ? value.map((text) => Buffer.byteLength(text))
              : Buffer.byteLength(value),
          ]),
      ),
      samples: [],
      failures: [],
      boundary:
        "monotonic submit-start to first injected fetch entry; includes local IPC, admission, journal, context and request encoding; excludes provider network and inference",
      processBoundary:
        "two serial fresh POSIX child groups; no warmups; child process RSS only, not subtree; group census is not an OS sandbox or proof against detached descendants",
      unknown: {
        eventLoop: unknown("no adequate event-loop sampling for this short workflow"),
        providerNetwork: unknown("injected offline transport"),
        modelInference: unknown("fixed synthetic responses, not real model success"),
        tokens: unknown("fixture emits no provider usage"),
        cache: unknown("no observed provider cache"),
        prices: unknown("no billing or price observation"),
      },
    };
    let temporary, root, manifest, output, manifestPath;
    try {
      assert.equal(process.versions.node, "22.23.2");
      assert.ok(["darwin", "linux"].includes(process.platform), "POSIX census required");
      assert.equal(
        process.execArgv.some((arg) => /--(?:import|require|loader)/u.test(arg)),
        false,
      );
      assert.equal(process.env["NODE_OPTIONS"] ?? "", "", "unreviewed Node options");
      root = realpathSync(process.env["SYPI_PACKED_ROOT"] ?? "");
      manifestPath = process.env["SYPI_CONTEXT_INPUTS"];
      const outputPath = process.env["SYPI_CONTEXT_REPORT"];
      assert.ok(manifestPath && isAbsolute(manifestPath), "explicit input manifest required");
      assert.ok(outputPath && isAbsolute(outputPath), "explicit external report required");
      // One report per corpus: both tests write with `wx`, so a shared path fails the second.
      output = join(
        realpathSync(dirname(outputPath)),
        basename(outputPath).replace(/(\.json)?$/u, `-${fixture.version}.json`),
      );
      const checkout = sourceRoot.includes(`${sep}.worktrees${sep}`)
        ? sourceRoot.split(`${sep}.worktrees${sep}`)[0]
        : sourceRoot;
      assert.equal(within(checkout, output), false, "raw report must be outside checkout");
      assert.equal(within(root, output), false, "raw report must be outside immutable asset");
      const bytes = readFileSync(manifestPath);
      const expected = process.env["SYPI_CONTEXT_INPUTS_SHA256"];
      assert.match(expected ?? "", /^[a-f0-9]{64}$/u);
      assert.equal(hash(bytes), expected, "input manifest changed");
      manifest = JSON.parse(bytes);
      report.inputs = {
        root,
        manifestPath,
        manifestSha256: expected,
        physicalFiles: verifyInputs(manifest, root),
        node: process.versions.node,
        executable: process.execPath,
        execArgv: process.execArgv,
        argv: process.argv,
        sourceSha256: {
          parent: hash(readFileSync(fileURLToPath(import.meta.url))),
          child: hash(readFileSync(childSource)),
        },
      };
      temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-context-"));
      const socketLimit = process.platform === "darwin" ? 103 : 107;
      for (const index of [1, 2])
        assert.ok(
          Buffer.byteLength(join(temporary, `sample-${index}`, "state/runtime.sock"), "utf8") <=
            socketLimit,
          "context socket path too long; supply an owned short TMPDIR before running",
        );
      for (const index of [1, 2]) {
        if (report.samples.some((entry) => !entry.groupRetired)) {
          report.samples.push({
            index,
            failures: ["not started: previous ownership unreconciled"],
            groupRetired: false,
          });
          continue;
        }
        report.samples.push(await sample(index, root, temporary, fixture));
      }
      assert.ok(report.samples.length > 0, "samples were collected");
      for (const entry of report.samples) {
        assert.deepEqual(entry.failures, [], `sample ${entry.index} parent failures`);
        const measured = entry.report;
        assert.deepEqual(measured.failures, [], `sample ${entry.index} workflow failures`);
        assert.deepEqual(measured.fixture, fixture);
        assert.deepEqual(measured.cleanup, { connectionClosed: true, applicationClosed: true });
        assert.equal(measured.noteAfter, fixture.note);
        assert.equal(measured.terminal.status, "completed");
        assert.equal(measured.terminal.text, fixture.answer);
        assert.equal(measured.readResult.text, fixture.note);
        assert.deepEqual(measured.events, expectedEvents(fixture));
        assert.equal(measured.priorTurns.length, fixture.prior ? 3 : 0);
        assert.equal(measured.requests.length, fixture.prior ? 5 : 2);
        assert.ok(measured.requests.length > 0, "requests were captured");
        // test-lint-allow vacuous-universal: requests.length is asserted to be positive above.
        for (const [requestIndex, request] of measured.requests.entries()) {
          assert.equal(request.utf8Bytes, Buffer.byteLength(request.raw, "utf8"));
          assert.equal(request.sha256, hash(request.raw));
          assert.match(request.submitToEntryNs, /^\d+$/u);
          const body = JSON.parse(request.raw);
          const priorCount = fixture.prior ? Math.min(requestIndex, 3) : 0;
          const expectedMessages = [];
          for (let index = 0; index < priorCount; index++) {
            expectedMessages.push({ role: "user", content: fixture.prior[index] });
            expectedMessages.push({ role: "assistant", content: fixture.priorAnswers[index] });
          }
          expectedMessages.push({
            role: "user",
            content: fixture.prior && requestIndex < 3 ? fixture.prior[requestIndex] : fixture.user,
          });
          const actualMessages = body.input
            .filter((item) => "role" in item && !isRequestContext(item))
            .map((item) => ({
              role: item.role,
              content:
                typeof item.content === "string"
                  ? item.content
                  : item.content.map((part) => part.text).join(""),
            }));
          assert.deepEqual(actualMessages, expectedMessages, `request ${requestIndex + 1} history`);
          const continuation = requestIndex === (fixture.prior ? 4 : 1);
          const calls = body.input.filter((item) => item.type === "function_call");
          const outputs = body.input.filter((item) => item.type === "function_call_output");
          assert.equal(calls.length, continuation ? 1 : 0);
          assert.equal(outputs.length, continuation ? 1 : 0);
          if (continuation) {
            assert.equal(calls[0].call_id, fixture.callId);
            assert.equal(calls[0].name, "read");
            assert.deepEqual(JSON.parse(calls[0].arguments), { path: fixture.path });
            assert.equal(outputs[0].call_id, calls[0].call_id);
            const result = JSON.parse(outputs[0].output);
            assert.equal(result.status, "completed");
            assert.equal(result.operation, "read");
            assert.equal(result.text, fixture.note);
          }
        }
        assert.ok(measured.resources.rssBytes > 0);
        assert.ok(measured.resources.peakRssKiB > 0);
      }
      report.semanticComparison =
        "both samples independently matched declared fixture, request/read/terminal order and unchanged note; dynamic execution identities and raw bytes retained, no normalization";
      report.rawRequestHashesEqual = report.samples[0].report.requests.map(
        (request, index) => request.sha256 === report.samples[1].report.requests[index].sha256,
      );
    } catch (error) {
      report.failures.push(error instanceof Error ? error.message : String(error));
    } finally {
      if (manifest && root) {
        try {
          verifyInputs(manifest, root);
          assert.equal(
            hash(readFileSync(manifestPath)),
            report.inputs.manifestSha256,
            "input manifest changed during workload",
          );
          assert.equal(
            hash(readFileSync(fileURLToPath(import.meta.url))),
            report.inputs.sourceSha256.parent,
            "parent source changed during workload",
          );
          assert.equal(
            hash(readFileSync(childSource)),
            report.inputs.sourceSha256.child,
            "child source changed during workload",
          );
        } catch (error) {
          report.failures.push(error.message);
        }
      }
      if (temporary && report.samples.every((entry) => entry.groupRetired))
        rmSync(temporary, { recursive: true });
      else if (temporary) report.retainedDirectory = temporary;
      if (output)
        writeFileSync(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    }
    assert.deepEqual(report.failures, [], "workload failed; inspect external report");
    assert.equal(report.samples.length, 2);
  });
