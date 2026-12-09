import { describe, expect, it } from "vitest";
import { createResync } from "../../../../apps/sypi/src/runtime/resync.ts";

describe("createResync", () => {
  it("settles a request made during a read only after the read it asked for", async () => {
    const releases: (() => void)[] = [];
    let started = 0;
    const { resync } = createResync(async () => {
      started++;
      await new Promise<void>((release) => releases.push(release));
    });
    void resync();
    const during = resync();
    let settled = false;
    void during.then(() => (settled = true));
    releases.shift()?.();
    await new Promise((next) => setTimeout(next, 0));
    // The first read began before the request, so it cannot hold what the request is waiting to see.
    expect(settled).toBe(false);
    expect(started).toBe(2);
    releases.shift()?.();
    await during;
    expect(settled).toBe(true);
  });

  it("reads once for requests made while one read is waiting to start again", async () => {
    let started = 0;
    const releases: (() => void)[] = [];
    const { resync } = createResync(async () => {
      started++;
      await new Promise<void>((release) => releases.push(release));
    });
    const all = [resync(), resync(), resync(), resync()];
    releases.shift()?.();
    await new Promise((next) => setTimeout(next, 0));
    releases.shift()?.();
    await Promise.all(all);
    expect(started).toBe(2);
  });
});
