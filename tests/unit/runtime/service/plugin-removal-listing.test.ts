import { describe, expect, it } from "vitest";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import type { PluginManagementHost } from "../../../../packages/runtime/src/service/plugin-management.ts";

const noop = (): void => undefined;

/** A promise the test settles by hand. */
function gate(): { readonly wait: Promise<void>; readonly open: () => void } {
  let open = noop;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

const ids = (packages: readonly { binding: { manifest: { identity: { id: string } } } }[]) =>
  packages.map(({ binding }) => binding.manifest.identity.id);

/** The host the fixture's management removes through; its declared runtime type leaves it out. */
function hostOf(runtime: object): PluginManagementHost & {
  remove: NonNullable<PluginManagementHost["remove"]>;
} {
  const { host } = runtime as { host?: PluginManagementHost };
  if (host?.remove === undefined) throw new Error("the fixture host removes nothing");
  return host as PluginManagementHost & { remove: NonNullable<PluginManagementHost["remove"]> };
}

describe("a package being removed", () => {
  it("stays listed as it was until the outcome is known, then shows what remains", async () => {
    await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
      const review = await management.review("user", artifactPath, sha256);
      const installed = await management.approve("user", review.reviewId);
      const before = management.list().packages[0];
      const lease = runtime.dispatcher.generations.acquire(
        installed.generation,
        "queued-work",
        "retained command",
      );
      const host = hostOf(runtime);
      const original = host.remove.bind(host);
      const held = gate();
      let reached = gate();
      host.remove = async (...args) => {
        const result = await original(...args);
        reached.open();
        await held.wait;
        return result;
      };
      try {
        const removal = management.remove("fixture", "managed", "cancel", true);
        await reached.wait;
        // The host has withdrawn it; a refresh now still shows it, not "nothing installed".
        expect(management.list().packages).toEqual([before]);
        held.open();
        const result = await removal;
        expect(result.status).toBe("removal-incomplete");
        const incomplete = management.list().packages;
        expect(incomplete).toEqual([
          expect.objectContaining({ state: "removal-incomplete", remaining: result.remaining }),
        ]);
        // Asked again while still retained: listed once, as the incomplete removal it is.
        reached = gate();
        const again = gate();
        host.remove = async (...args) => {
          const retried = await original(...args);
          reached.open();
          await again.wait;
          return retried;
        };
        const retry = management.remove("fixture", "managed", "cancel", true);
        await reached.wait;
        expect(management.list().packages).toEqual(incomplete);
        again.open();
        expect((await retry).status).toBe("removal-incomplete");
      } finally {
        lease.release();
      }
    });
  });

  it("is listed no longer once the removal went through", async () => {
    await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId);
      const host = hostOf(runtime);
      const original = host.remove.bind(host);
      const first = gate();
      const held = gate();
      const asked = gate();
      const reached = gate();
      host.remove = async (...args) => {
        asked.open();
        await first.wait;
        const result = await original(...args);
        reached.open();
        await held.wait;
        return result;
      };
      const removal = management.remove("fixture", "managed", "drain", true);
      // Before the host withdraws it and after: listed once either way.
      await asked.wait;
      expect(ids(management.list().packages)).toEqual(["managed"]);
      first.open();
      await reached.wait;
      expect(ids(management.list().packages)).toEqual(["managed"]);
      held.open();
      expect(await removal).toEqual({ status: "removed", remaining: [] });
      expect(management.list().packages).toEqual([]);
    });
  });

  it("goes back to what the runtime holds when the host fails", async () => {
    await managedFixture(async ({ management, runtime, artifactPath, sha256 }) => {
      const review = await management.review("user", artifactPath, sha256);
      await management.approve("user", review.reviewId);
      const host = hostOf(runtime);
      const original = host.remove.bind(host);
      host.remove = async (...args) => {
        await original(...args);
        throw new Error("host lost");
      };
      await expect(management.remove("fixture", "managed", "drain", true)).rejects.toThrow(
        "host lost",
      );
      // The host withdrew it before failing, so nothing is listed.
      expect(management.list().packages).toEqual([]);
    });
  });
});
