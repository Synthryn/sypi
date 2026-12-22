import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startOwnedSession } from "../../../../packages/runtime/src/commands/process-runner.ts";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";

/** Direct children of `pid`, read from /proc (`comm` may hold spaces, so split after its `)`). */
function children(pid: number): number[] {
  return readdirSync("/proc").flatMap((entry) => {
    if (!/^\d+$/u.test(entry)) return [];
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      return ppid === pid ? [Number(entry)] : [];
    } catch {
      return []; // exited between the listing and the read
    }
  });
}

const threads = (pid: number) => readdirSync(`/proc/${pid}/task`).length;

// CI caps tasks per container, so what an idle host costs in threads bounds how many plugins fit.
it.skipIf(process.platform !== "linux")(
  "an idle Node plugin host is one thread of the runtime and starts no process",
  async () => {
    await managedFixture(async ({ management, hosting, artifactPath, sha256 }) => {
      hosting.only = new Set(["profile"]); // one host
      const review = await management.review("user", artifactPath, sha256);
      const before = { threads: threads(process.pid), children: new Set(children(process.pid)) };
      await management.approve("user", review.reviewId);
      // Approval returns once the host answered its handshake, so the plugin is up and idle.
      expect(children(process.pid).filter((pid) => !before.children.has(pid))).toEqual([]);
      expect(threads(process.pid) - before.threads).toBeLessThanOrEqual(1);
    });
  },
  30000,
);

// A host that is not Node runs as its own process behind a session anchor.
it.skipIf(process.platform !== "linux")(
  "a session anchor runs at three threads",
  async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), "anchor-threads-"));
    const before = new Set(children(process.pid));
    const session = startOwnedSession({
      executable: realpathSync("/bin/sleep"),
      argv: ["30"],
      cwd: stateRoot,
      env: {},
      deadlineMs: 30000,
      cleanupBudgetMs: 1000,
      terminationGraceMs: 150,
      maxStdoutBytes: 0,
      maxStderrBytes: 4096,
      maxPendingStdinBytes: 131072,
      registry: join(stateRoot, "registry"),
      onStdout: () => {},
    });
    try {
      let anchors: number[] = [];
      // The test timeout bounds an anchor that never appears.
      while (anchors.length === 0) {
        await new Promise((done) => setTimeout(done, 10));
        anchors = children(process.pid).filter(
          (pid) => !before.has(pid) && children(pid).length > 0,
        );
      }
      expect(anchors).toHaveLength(1);
      expect(threads(anchors[0] as number)).toBeLessThanOrEqual(3);
    } finally {
      await session.stop();
      rmSync(stateRoot, { recursive: true, force: true });
    }
  },
  30000,
);
