import assert from "node:assert";
import { describe, it } from "node:test";
import { Loader, type LoaderScheduler } from "../src/components/loader.ts";
import type { TUI } from "../src/tui.ts";

type Timer = ReturnType<typeof setInterval>;

class FakeScheduler implements LoaderScheduler {
  private readonly callbacks = new Map<Timer, () => void>();

  setInterval(callback: () => void): Timer {
    const timer = {} as Timer;
    this.callbacks.set(timer, callback);
    return timer;
  }

  clearInterval(timer: Timer): void {
    this.callbacks.delete(timer);
  }

  tick(): void {
    for (const callback of this.callbacks.values()) callback();
  }

  get count(): number {
    return this.callbacks.size;
  }
}

function createLoader(
  scheduler: FakeScheduler,
  periodMs: number,
): { loader: Loader; renders: number[] } {
  const renders: number[] = [];
  const tui = { requestRender: () => renders.push(1) } as unknown as TUI;
  return {
    loader: new Loader(
      tui,
      (text) => text,
      (text) => text,
      "working",
      { frames: ["a", "b"] },
      { periodMs, scheduler },
    ),
    renders,
  };
}

void describe("Loader motion", () => {
  void it("applies injected session policy to loaders that retain extension-facing options", () => {
    const scheduler = new FakeScheduler();
    Loader.setDefaultMotion({ periodMs: 0, scheduler });
    try {
      const tui = { requestRender: () => {} } as unknown as TUI;
      const loader = new Loader(
        tui,
        (text) => text,
        (text) => text,
        "working",
        { frames: ["a", "b"] },
      );
      assert.strictEqual(scheduler.count, 0);
      loader.stop();
    } finally {
      Loader.setDefaultMotion(undefined);
    }
  });

  void it("does not schedule a repaint timer under no motion while preserving still content", () => {
    const scheduler = new FakeScheduler();
    const { loader, renders } = createLoader(scheduler, 0);

    assert.strictEqual(scheduler.count, 0);
    assert.deepStrictEqual(loader.render(20), ["", " a working".padEnd(20)]);
    assert.strictEqual(renders.length, 1);
  });

  void it("keeps animated message renderers in their still state under no motion", () => {
    const scheduler = new FakeScheduler();
    const { loader } = createLoader(scheduler, 0);

    loader.setMessageRenderer((message, frame) => `${message}:${frame}`);

    assert.deepStrictEqual(loader.render(20), ["", " a working".padEnd(20)]);
    loader.dispose();
  });

  void it("uses caller cadence and never repaints after stop", () => {
    const scheduler = new FakeScheduler();
    const { loader, renders } = createLoader(scheduler, 320);

    assert.strictEqual(scheduler.count, 1);
    scheduler.tick();
    assert.deepStrictEqual(loader.render(20), ["", " b working".padEnd(20)]);
    const beforeStop = renders.length;
    loader.stop();
    loader.stop();
    scheduler.tick();
    assert.strictEqual(scheduler.count, 0);
    assert.strictEqual(renders.length, beforeStop);
  });

  void it("lets a caller animate the message without changing its layout", () => {
    const scheduler = new FakeScheduler();
    const { loader } = createLoader(scheduler, 320);

    loader.setMessageRenderer((message, frame) => `${message}:${frame}`);
    assert.deepStrictEqual(loader.render(20), ["", " a working:0".padEnd(20)]);
    scheduler.tick();
    assert.deepStrictEqual(loader.render(20), ["", " b working:1".padEnd(20)]);
    loader.dispose();
  });

  void it("keeps message motion alive when the indicator is hidden", () => {
    const scheduler = new FakeScheduler();
    const tui = { requestRender: () => {} } as unknown as TUI;
    const loader = new Loader(
      tui,
      (text) => text,
      (text) => text,
      "working",
      { frames: [] },
      { periodMs: 320, scheduler },
    );

    loader.setMessageRenderer((message, frame) => `${message}:${frame}`);
    assert.strictEqual(scheduler.count, 1);
    scheduler.tick();
    assert.deepStrictEqual(loader.render(20), ["", " working:1".padEnd(20)]);
    loader.dispose();
  });

  void it("releases its repaint timer when the host disposes the component tree", () => {
    const scheduler = new FakeScheduler();
    const { loader } = createLoader(scheduler, 320);

    assert.strictEqual(scheduler.count, 1);
    loader.dispose();
    assert.strictEqual(scheduler.count, 0);
  });
});
