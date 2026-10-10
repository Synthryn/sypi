import { ChildProcess, spawn } from "node:child_process";
import { clearTimeout } from "node:timers";

const now = () => process.hrtime.bigint();

// Benchmark-only observation: a live ChildProcess is required, not a PID authority claim.
export async function observeOwnedProcessRSS(
  child,
  { expectedGroup, deadline, checkpoint, onObserver },
) {
  const started = now();
  const observer = { startedAtNs: started.toString(), endedAtNs: null, cleanupComplete: true };
  const finish = (result) => {
    const ended = now();
    const facts = Object.freeze({ ...observer, endedAtNs: ended.toString() });
    if (result.status === "measured" && ended > BigInt(observer.deadlineAtNs))
      return {
        status: "unknown",
        reason: "RSS observation ended after its deadline",
        checkpoint,
        observer: facts,
      };
    return { ...result, checkpoint, observer: facts };
  };
  const unknown = (reason) => finish({ status: "unknown", reason });
  const live = () =>
    child instanceof ChildProcess &&
    Number.isSafeInteger(child.pid) &&
    child.pid > 0 &&
    child.exitCode === null &&
    child.signalCode === null &&
    !exited;
  let exited = false;
  if (!live() || !Number.isSafeInteger(expectedGroup) || expectedGroup <= 0) {
    return unknown("owned child is retired or identity is unavailable");
  }
  const pid = child.pid;
  const onExit = () => {
    exited = true;
  };
  child.once("exit", onExit);
  try {
    const availableMs = Number((deadline - now()) / 1_000_000n);
    if (availableMs < 300) return unknown("observer deadline capacity is unavailable");
    const observerDeadline =
      deadline < started + 1_500_000_000n ? deadline : started + 1_500_000_000n;
    observer.deadlineAtNs = observerDeadline.toString();
    if (now() >= observerDeadline - 250_000_000n)
      return unknown("observer deadline capacity is unavailable");
    const result = await new Promise((resolve) => {
      let settled = false;
      const settle = (facts) => {
        if (settled) return;
        settled = true;
        resolve(facts);
      };
      const ps = spawn("/bin/ps", ["-p", String(pid), "-o", "pid=,pgid=,rss="], {
        env: { LC_ALL: "C", LANG: "C" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      observer.pid = ps.pid ?? null;
      observer.cleanupComplete = false;
      let output = "";
      let bytes = 0;
      let invalid;
      let closed = false;
      let stopAttempted = false;
      const stop = (reason) => {
        invalid ??= reason;
        // Only the still-owned observer may be stopped; never signal the sampled runtime.
        if (
          !stopAttempted &&
          !closed &&
          ps.pid !== undefined &&
          ps.exitCode === null &&
          ps.signalCode === null
        ) {
          stopAttempted = true;
          try {
            if (!ps.kill("SIGTERM")) invalid = "RSS observer SIGTERM was not delivered";
          } catch {
            invalid = "RSS observer SIGTERM failed; cleanup is unverified";
          }
        }
      };
      const collect = (chunk, stdout) => {
        bytes += chunk.length;
        if (bytes > 1_024) stop("observer output exceeded its bound");
        else if (stdout) output += chunk.toString("utf8");
      };
      ps.stdout.on("data", (chunk) => collect(chunk, true));
      ps.stderr.on("data", (chunk) => collect(chunk, false));
      ps.once("error", () => {
        invalid = "RSS observer is unavailable";
      });
      try {
        onObserver?.({ pid: ps.pid ?? null });
      } catch {
        stop("RSS observer ownership reporting failed");
      }
      const remainingMs = () => Math.max(0, Number((observerDeadline - now()) / 1_000_000n));
      const stopTimer = setTimeout(
        () => stop("RSS observer exceeded its deadline"),
        Math.max(0, remainingMs() - 250),
      );
      const closeTimer = setTimeout(() => {
        clearTimeout(stopTimer);
        stop("RSS observer close was not observed before deadline");
        settle({ cleanupComplete: false, reason: invalid });
      }, remainingMs());
      ps.once("close", (code, signal) => {
        closed = true;
        const closedAt = now();
        clearTimeout(stopTimer);
        clearTimeout(closeTimer);
        const timely = closedAt <= observerDeadline;
        settle({
          output,
          cleanupComplete: timely,
          closedAtNs: closedAt.toString(),
          reason: !timely
            ? "RSS observer close was observed after deadline"
            : (invalid ??
              (code === 0 && signal === null
                ? undefined
                : "RSS observer did not exit successfully")),
        });
      });
    });
    observer.cleanupComplete = result.cleanupComplete;
    observer.closedAtNs = result.closedAtNs ?? null;
    if (!observer.cleanupComplete) return unknown(result.reason);
    if (!live() || child.pid !== pid) return unknown("owned child retired during observation");
    if (result.reason) return unknown(result.reason);
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/u.exec(result.output);
    if (!match) return unknown("RSS observer returned empty or malformed output");
    const [observedPID, group, currentKiB] = match.slice(1).map(Number);
    if (
      ![observedPID, group, currentKiB].every(Number.isSafeInteger) ||
      observedPID !== pid ||
      group !== expectedGroup ||
      currentKiB <= 0
    )
      return unknown("RSS observer identity/group or resident size did not match");
    return finish({
      status: "measured",
      pid,
      group,
      currentKiB,
      unit: "KiB",
      source: "/bin/ps -p <owned PID> -o pid=,pgid=,rss=",
      checkpoint,
      semantics: "current resident set only; not high-water, heap, or process-tree RSS",
    });
  } finally {
    child.removeListener("exit", onExit);
  }
}
