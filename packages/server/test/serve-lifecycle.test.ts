import { describe, expect, it, vi } from "vitest";
import { createServerLifecycle } from "../src/serve.ts";

interface Recorder {
  exitCodes: number[];
  reported: unknown[];
}

function lifecycleWith(runShutdown: () => Promise<void>) {
  const recorder: Recorder = { exitCodes: [], reported: [] };
  const lifecycle = createServerLifecycle({
    runShutdown,
    exit: (code) => {
      recorder.exitCodes.push(code);
    },
    report: (error) => {
      recorder.reported.push(error);
    },
  });
  return { lifecycle, recorder };
}

describe("createServerLifecycle", () => {
  it("exits with the requested code once the shutdown steps finish", async () => {
    const { lifecycle, recorder } = lifecycleWith(async () => {});

    await lifecycle.shutdown(0);

    expect(recorder.exitCodes).toEqual([0]);
    expect(recorder.reported).toEqual([]);
  });

  // A rejected shutdown used to leave the process pinned alive: the rejection
  // reached the unhandledRejection handler, which awaited that same rejected
  // promise and produced another rejection, so no path ever reached the exit.
  it("still exits when a shutdown step rejects, and reports the failure", async () => {
    const failure = new Error("radius unreachable");
    const { lifecycle, recorder } = lifecycleWith(async () => {
      throw failure;
    });

    await expect(lifecycle.shutdown(0)).resolves.toBeUndefined();

    expect(recorder.exitCodes).toEqual([1]);
    expect(recorder.reported).toEqual([failure]);
  });

  it("keeps an explicit failure code when the shutdown itself also fails", async () => {
    const { lifecycle, recorder } = lifecycleWith(async () => {
      throw new Error("boom");
    });

    await lifecycle.shutdown(1);

    expect(recorder.exitCodes).toEqual([1]);
  });

  it("does not rethrow a shutdown step that throws synchronously", async () => {
    const { lifecycle, recorder } = lifecycleWith(() => {
      throw new Error("synchronous failure");
    });

    await expect(lifecycle.shutdown(0)).resolves.toBeUndefined();

    expect(recorder.exitCodes).toEqual([1]);
  });

  it("runs the shutdown steps once no matter how many signals arrive", async () => {
    const runShutdown = vi.fn<() => Promise<void>>(async () => {});
    const { lifecycle, recorder } = lifecycleWith(runShutdown);

    await Promise.all([lifecycle.shutdown(0), lifecycle.shutdown(0), lifecycle.shutdown(0)]);

    expect(runShutdown).toHaveBeenCalledTimes(1);
    expect(recorder.exitCodes).toEqual([0, 0, 0]);
  });

  it("leaves immediately on a second fatal event instead of waiting on the first shutdown", async () => {
    let releaseShutdown: (() => void) | undefined;
    const runShutdown = vi.fn<() => Promise<void>>(
      () =>
        new Promise<void>((resolve) => {
          releaseShutdown = resolve;
        }),
    );
    const { lifecycle, recorder } = lifecycleWith(runShutdown);

    lifecycle.handleFatal(new Error("first"));
    lifecycle.handleFatal(new Error("second"));

    expect(runShutdown).toHaveBeenCalledTimes(1);
    expect(recorder.exitCodes).toEqual([1]);
    expect(recorder.reported).toHaveLength(2);

    releaseShutdown?.();
  });
});
