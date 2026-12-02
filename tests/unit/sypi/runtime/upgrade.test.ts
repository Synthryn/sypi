import { describe, expect, it } from "vitest";
import type { ControlResult } from "../../../../apps/sypi/src/runtime/control.ts";
import { openCurrent } from "../../../../apps/sypi/src/runtime/upgrade.ts";

/** A runtime session that records what happened to it; `refuse` is what the runtime answers to a request to leave. */
function harness(options: { readonly build: string; readonly refuse?: string }) {
  const events: string[] = [];
  let runtimeBuild = options.build;
  let opened = 0;
  const open = () => {
    const generation = ++opened;
    events.push(`open ${generation} (${runtimeBuild})`);
    return Promise.resolve({
      generation,
      detach: (): Promise<ControlResult> => {
        events.push(`detach ${generation}`);
        if (options.refuse !== undefined)
          return Promise.resolve({ ok: false, reason: options.refuse });
        return Promise.resolve({ ok: true });
      },
    });
  };
  return {
    events,
    open,
    current: () => runtimeBuild === "new",
    released: () => {
      events.push("exited");
      runtimeBuild = "new";
      return Promise.resolve();
    },
  };
}

describe("a runtime that outlived an upgrade", () => {
  it("is used as it is when its build is the client's", async () => {
    const h = harness({ build: "new" });
    const { session, stale } = await openCurrent(h);
    expect(session.generation).toBe(1);
    expect(stale).toBeUndefined();
    expect(h.events).toEqual(["open 1 (new)"]);
  });

  it("is asked to leave when idle, and a runtime of the current build is attached in its place", async () => {
    const h = harness({ build: "old" });
    const { session, stale } = await openCurrent(h);
    expect(session.generation).toBe(2);
    expect(stale).toBeUndefined();
    expect(h.events).toEqual(["open 1 (old)", "detach 1", "exited", "open 2 (new)"]);
  });

  it("keeps serving the old build, with the reason, while the runtime has admitted work", async () => {
    const h = harness({ build: "old", refuse: "a run is active or queued" });
    const { session, stale } = await openCurrent(h);
    expect(session.generation).toBe(1);
    expect(stale).toBe("a run is active or queued");
    expect(h.events).toEqual(["open 1 (old)", "detach 1"]);
  });
});
