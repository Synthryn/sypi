import { afterEach, describe, expect, it } from "vitest";
import {
  liveWriter,
  PROGRESS_ACTIVE,
  PROGRESS_CLEAR,
  queueThrough,
} from "../../../../../apps/sypi/src/features/terminal-status/osc.ts";

afterEach(() => queueThrough(undefined));

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function rig() {
  const direct: string[] = [];
  const queued: string[] = [];
  return { direct, queued, write: liveWriter((s) => direct.push(s)) };
}

describe("status sequences while the app runs", () => {
  it("go through the app's writer in order, and not past it to the terminal", async () => {
    const { direct, queued, write } = rig();
    queueThrough({
      writeSequence: (s: string) => {
        queued.push(s);
        return Promise.resolve({ written: true });
      },
    });
    write(PROGRESS_ACTIVE);
    write(PROGRESS_CLEAR);
    await settle();
    expect(queued).toEqual([PROGRESS_ACTIVE, PROGRESS_CLEAR]);
    expect(direct).toEqual([]);
  });

  it("go straight to the terminal where the app has no writer, or no app is running", () => {
    const { direct, write } = rig();
    write(PROGRESS_ACTIVE);
    queueThrough({});
    write(PROGRESS_CLEAR);
    expect(direct).toEqual([PROGRESS_ACTIVE, PROGRESS_CLEAR]);
  });

  it("are not lost when the writer cannot queue, nor written twice when the write failed", async () => {
    const { direct, write } = rig();
    queueThrough({
      writeSequence: () => Promise.resolve({ written: false, reason: "unavailable" }),
    });
    write(PROGRESS_ACTIVE);
    queueThrough({ writeSequence: () => Promise.resolve({ written: false, reason: "failed" }) });
    write(PROGRESS_CLEAR);
    queueThrough({ writeSequence: () => Promise.reject(new Error("not started")) });
    write(PROGRESS_CLEAR);
    await settle();
    expect(direct).toEqual([PROGRESS_ACTIVE, PROGRESS_CLEAR]);
  });
});
