import { describe, expect, it } from "vitest";

import { AgentStreamController, type AgentStreamEntry } from "../src/index.ts";

describe("AgentStreamController bounded storage", () => {
  it("rejects an oversized batch before reading entry values", () => {
    const controller = new AgentStreamController({ maxEntries: 2 });
    let valueReads = 0;
    const entries = new Proxy<AgentStreamEntry[]>([], {
      get(): unknown {
        valueReads += 1;
        return 3;
      },
    });

    expect(controller.appendMany(entries)).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(valueReads).toBe(1);
    expect(controller.snapshot.revision).toBe(0n);
    expect(controller.snapshot.entries).toEqual([]);
  });

  it("bounds batch work to the admitted array length", () => {
    const controller = new AgentStreamController({ maxEntries: 2 });
    const entries: AgentStreamEntry[] = [
      { id: "one", kind: "assistant", status: "completed", content: "one" },
      { id: "two", kind: "assistant", status: "completed", content: "two" },
    ];
    Object.defineProperty(entries, Symbol.iterator, {
      value: (): never => {
        throw new Error("appendMany must not trust a custom iterator");
      },
    });

    expect(controller.appendMany(entries)).toMatchObject({ ok: true });
    expect(controller.snapshot.entries.map((entry) => entry.id)).toEqual(["one", "two"]);
  });

  it("coalesces batch appends and materializes only the hot tail", () => {
    const controller = new AgentStreamController();
    let notifications = 0;
    controller.subscribe(() => {
      notifications += 1;
    });
    const entries: AgentStreamEntry[] = Array.from({ length: 65_536 }, (_, index) => ({
      id: `entry-${String(index)}`,
      kind: "assistant",
      status: "completed",
      content: "x",
    }));

    expect(controller.appendMany(entries)).toMatchObject({
      ok: true,
      value: { revision: 1n, entries: { length: 65_536 } },
    });
    expect(notifications).toBe(1);
    const window = controller.materialize(8);
    expect(window).toMatchObject({ start: 65_528, end: 65_536, total: 65_536 });
    expect(window.entries[0]?.id).toBe("entry-65528");
    expect(window.entries.at(-1)?.id).toBe("entry-65535");
  });

  it("coalesces indexed updates without rebuilding the 65k-entry stream", () => {
    const controller = new AgentStreamController();
    const entries: AgentStreamEntry[] = Array.from({ length: 65_536 }, (_, index) => ({
      id: `entry-${String(index)}`,
      kind: "assistant",
      status: "completed",
      content: "x",
    }));
    expect(controller.appendMany(entries)).toMatchObject({ ok: true });

    let notifications = 0;
    controller.subscribe(() => {
      notifications += 1;
    });
    const updates = Array.from({ length: 512 }, (_, index) => ({
      id: `entry-${String(index * 97)}`,
      patch: { title: "indexed" },
    }));
    const checkpoint = controller.snapshot.entries;
    const started = performance.now();
    expect(controller.updateMany(updates)).toMatchObject({ ok: true });

    expect(performance.now() - started).toBeLessThan(2_000);
    expect(notifications).toBe(1);
    expect(controller.snapshot.revision).toBe(2n);
    expect(controller.snapshot.entries).toHaveLength(65_536);
    expect(controller.snapshot.entries[0]).toMatchObject({ id: "entry-0", title: "indexed" });
    expect(checkpoint[0]?.title).toBeUndefined();
  });

  it("rejects duplicate or stale updates atomically", () => {
    const controller = new AgentStreamController();
    expect(
      controller.append({ id: "live", kind: "assistant", status: "running", content: "x" }),
    ).toMatchObject({ ok: true });
    let notifications = 0;
    controller.subscribe(() => {
      notifications += 1;
    });
    const before = controller.snapshot;

    expect(
      controller.updateMany([
        { id: "live", patch: { content: "first" } },
        { id: "live", patch: { status: "completed" } },
      ]),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });
    expect(controller.snapshot).toBe(before);
    expect(notifications).toBe(0);
  });
});
