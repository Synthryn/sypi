import { describe, expect, it } from "vitest";

import { AgentStreamController, type AgentStreamEntry } from "../src/index.ts";

describe("AgentStreamController bounded storage", () => {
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
});
