import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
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

// Every host is a session anchor plus the plugin's own process, and CI caps tasks per container:
// the thread count of an idle host is what bounds how many plugins fit.
it.skipIf(process.platform !== "linux")(
  "an idle plugin host keeps its anchor at three threads and its plugin at four",
  async () => {
    await managedFixture(async ({ management, hosting, artifactPath, sha256 }) => {
      hosting.only = new Set(["profile"]); // one host, so the one anchor below is its anchor
      const before = new Set(children(process.pid));
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId);
      const anchors = children(process.pid).filter(
        (pid) => !before.has(pid) && children(pid).length > 0,
      );
      expect(anchors).toHaveLength(1);
      const [anchor] = anchors as [number];
      const plugins = children(anchor);
      expect(plugins).toHaveLength(1);
      const [plugin] = plugins as [number];
      // Approval returns once the host answered its handshake, so both processes are up and idle.
      expect(threads(anchor)).toBeLessThanOrEqual(3);
      expect(threads(plugin)).toBeLessThanOrEqual(4);
    });
  },
  30000,
);
