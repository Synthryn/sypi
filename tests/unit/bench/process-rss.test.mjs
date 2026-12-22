import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { observeOwnedProcessRSS, observeOwnedStartupRSS } from "../../../bench/process-rss.mjs";

// The observer's 1.5 s budget is held still: how long `ps` takes here is the machine's business.
function holdObserverClock(t) {
  const held = process.hrtime.bigint();
  t.mock.method(process.hrtime, "bigint", () => held);
  t.mock.timers.enable({ apis: ["setTimeout"] });
}

const spawnChild = (detached) =>
  spawn(process.execPath, ["-e", 'process.send("ready"); setInterval(() => {}, 1000)'], {
    detached,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });

const ownership = (role, identity) =>
  process.stdout.write(
    `${JSON.stringify({
      type: "owned-rss-process",
      role,
      parentPID: process.pid,
      ...identity,
    })}\n`,
  );

await test(
  "owned startup process census measures both live participants and refuses incomplete identities",
  { timeout: 20_000 },
  async (t) => {
    holdObserverClock(t);
    const runtime = spawnChild(true);
    const client = spawnChild(false);
    ownership("fixture", { pid: runtime.pid, group: runtime.pid });
    ownership("fixture", { pid: client.pid, group: null });
    const closed = [runtime, client].map((child) => once(child, "close"));
    const options = () => ({
      expectedGroup: runtime.pid,
      deadline: process.hrtime.bigint() + 2_000_000_000n,
      checkpoint: "unit-owned-startup",
      onObserver: (identity) => ownership("observer", identity),
    });
    try {
      await Promise.all([runtime, client].map((child) => once(child, "message")));
      const measured = await observeOwnedStartupRSS(runtime, client, options());
      ownership("observer-result", measured.observer);
      assert.equal(measured.status, "measured");
      assert.equal(measured.runtime.pid, runtime.pid);
      assert.equal(measured.client.pid, client.pid);
      assert.ok(measured.runtime.currentKiB > 0 && measured.client.currentKiB > 0);
      assert.equal(measured.currentKiB, measured.runtime.currentKiB + measured.client.currentKiB);
      assert.equal(measured.observer.cleanupComplete, true);
      const mismatch = await observeOwnedStartupRSS(runtime, client, {
        ...options(),
        expectedGroup: runtime.pid + 1,
      });
      ownership("observer-result", mismatch.observer);
      assert.equal(mismatch.status, "unknown");
      assert.equal((await observeOwnedStartupRSS(runtime, undefined, options())).status, "unknown");
      assert.equal((await observeOwnedStartupRSS(runtime, runtime, options())).status, "unknown");
    } finally {
      for (const child of [runtime, client])
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await Promise.all(closed);
    }
    const retired = await observeOwnedStartupRSS(runtime, client, options());
    assert.equal(retired.status, "unknown");
    assert.equal(retired.observer.pid, undefined);
  },
);

await test(
  "owned process RSS preserves identity and refuses stale observations",
  { timeout: 20_000 },
  async (t) => {
    holdObserverClock(t);
    assert.notEqual(process.platform, "win32", "requires POSIX process groups");
    const child = spawnChild(true);
    ownership("fixture", { pid: child.pid ?? null, group: child.pid ?? null });
    const closed = once(child, "close");
    const options = () => ({
      expectedGroup: child.pid,
      deadline: process.hrtime.bigint() + 2_000_000_000n,
      checkpoint: "unit-live-child",
      onObserver: (identity) => ownership("observer", identity),
    });
    try {
      await once(child, "message");
      const admitted = options();
      const measured = await observeOwnedProcessRSS(child, admitted);
      ownership("observer-result", measured.observer);
      assert.equal(measured.status, "measured");
      assert.equal(measured.pid, child.pid);
      assert.equal(measured.group, child.pid);
      assert.ok(measured.currentKiB > 0);
      assert.equal(measured.observer.cleanupComplete, true);
      assert.ok(BigInt(measured.observer.endedAtNs) <= admitted.deadline);
      assert.ok(BigInt(measured.observer.endedAtNs) <= BigInt(measured.observer.deadlineAtNs));
      assert.ok(BigInt(measured.observer.closedAtNs) <= BigInt(measured.observer.deadlineAtNs));
      const expired = await observeOwnedProcessRSS(child, {
        ...options(),
        deadline: process.hrtime.bigint() - 1n,
      });
      assert.equal(expired.status, "unknown");
      assert.equal(expired.observer.pid, undefined);
      const mismatch = await observeOwnedProcessRSS(child, {
        ...options(),
        expectedGroup: child.pid + 1,
      });
      ownership("observer-result", mismatch.observer);
      assert.equal(mismatch.status, "unknown");
      assert.equal(mismatch.observer.cleanupComplete, true);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await closed;
      const childPID = child.pid;
      if (childPID !== undefined) {
        assert.throws(() => process.kill(-childPID, 0), { code: "ESRCH" });
      }
    }
    const retired = await observeOwnedProcessRSS(child, options());
    assert.equal(retired.status, "unknown");
    assert.equal(retired.observer.pid, undefined, "retired children must not launch an observer");
  },
);
