import { getEventListeners } from "node:events";
import { describe, expect, it } from "vitest";
import { sleep } from "../src/utils/sleep.ts";

describe("sleep", () => {
  it("resolves after the delay when the signal is never aborted", async () => {
    await expect(sleep(1)).resolves.toBeUndefined();
  });

  it("rejects immediately when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(sleep(1_000, controller.signal)).rejects.toThrow("Aborted");
  });

  it("rejects when the signal aborts before the delay elapses", async () => {
    const controller = new AbortController();
    const pending = sleep(10_000, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow("Aborted");
  });

  it("removes its abort listener once it settles, so a reused signal does not accumulate listeners", async () => {
    const controller = new AbortController();
    const before = getEventListeners(controller.signal, "abort").length;

    // A caller that reuses one signal across many short sleeps — a retry
    // loop, for instance — must not leak a listener per call.
    for (let i = 0; i < 20; i++) {
      await sleep(1, controller.signal);
    }

    const after = getEventListeners(controller.signal, "abort").length;
    expect(after).toBe(before);
  });
});
