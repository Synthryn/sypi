import { ChildProcess, spawn } from "node:child_process";
import { clearTimeout } from "node:timers";

const now = () => process.hrtime.bigint();
const liveHandle = (handle) =>
  handle instanceof ChildProcess &&
  Number.isSafeInteger(handle.pid) &&
  handle.pid > 0 &&
  handle.exitCode === null &&
  handle.signalCode === null;

export function observeOwnedStartupRSS(runtime, client, options) {
  return observeOwnedProcessRSS(runtime, { ...options, startupClient: client ?? null });
}

// Benchmark-only observation: a live ChildProcess is required, not a PID authority claim.
export async function observeOwnedProcessRSS(
  child,
  { expectedGroup, deadline, checkpoint, onObserver, startupClient },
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
  const pair = startupClient !== undefined;
  const clientPID = startupClient?.pid;
  const live = () =>
    liveHandle(child) &&
    !exited &&
    (!pair ||
      (liveHandle(startupClient) &&
        !clientExited &&
        startupClient.pid === clientPID &&
        clientPID !== child.pid &&
        clientPID !== process.pid &&
        child.pid !== process.pid));
  let exited = false;
  let clientExited = false;
  if (!live() || !Number.isSafeInteger(expectedGroup) || expectedGroup <= 0) {
    return unknown("owned child is retired or identity is unavailable");
  }
  const pid = child.pid;
  const onExit = () => {
    exited = true;
  };
  child.once("exit", onExit);
  const onClientExit = () => {
    clientExited = true;
  };
  if (pair) startupClient.once("exit", onClientExit);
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
      const ps = spawn(
        "/bin/ps",
        [
          "-p",
          pair ? `${pid},${clientPID},${process.pid}` : String(pid),
          "-o",
          pair ? "pid=,ppid=,pgid=,rss=" : "pid=,pgid=,rss=",
        ],
        {
          env: { LC_ALL: "C", LANG: "C" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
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
    if (pair) {
      const lines = result.output.trim().split("\n");
      const rows = lines.map((line) =>
        /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$/u.exec(line)?.slice(1).map(Number),
      );
      if (rows.length !== 3 || rows.some((row) => !row || !row.every(Number.isSafeInteger)))
        return unknown("RSS census returned incomplete or malformed identities");
      const identities = new Map(rows.map((row) => [row[0], row]));
      const runtime = identities.get(pid);
      const client = identities.get(clientPID);
      const controller = identities.get(process.pid);
      if (
        identities.size !== 3 ||
        !runtime ||
        !client ||
        !controller ||
        runtime[1] !== process.pid ||
        client[1] !== process.pid ||
        runtime[2] !== expectedGroup ||
        expectedGroup !== pid ||
        client[2] !== controller[2] ||
        controller[2] <= 0 ||
        runtime[3] <= 0 ||
        client[3] <= 0 ||
        !Number.isSafeInteger(runtime[3] + client[3])
      )
        return unknown("RSS census parent/group or resident size did not match");
      return finish({
        status: "measured",
        runtime: { pid, parentPID: runtime[1], group: runtime[2], currentKiB: runtime[3] },
        client: { pid: clientPID, parentPID: client[1], group: client[2], currentKiB: client[3] },
        currentKiB: runtime[3] + client[3],
        unit: "KiB",
        source:
          "/bin/ps -p <owned runtime PID>,<owned client PID>,<controller PID> -o pid=,ppid=,pgid=,rss=",
        semantics:
          "same-query current RSS of two named startup actors; shared pages double-counted; non-atomic observation window; not tree, peak, unique physical memory, whole interactive TUI, or a performance win",
      });
    }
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
    if (pair) startupClient.removeListener("exit", onClientExit);
  }
}
