import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { Capped } from "../../../../apps/sypi/src/ui/rounded.tsx";
import { mountKit } from "./testing.tsx";

/** The round ends of a filled cell-route row; a quiet row at rest keeps their cells blank. */
const caps = /[\u2590\u258c\ue0b6\ue0b4]/u;

describe("a pressed row", () => {
  it("takes a fill, round ends included, only while it is held, and still runs its click", async () => {
    let clicks = 0;
    const t = await mountKit(
      <div className="flex flex-col">
        <Capped
          fill=""
          radius="rounded-row"
          pad="px-2"
          capPad="px-1"
          onClick={() => {
            clicks += 1;
          }}
        >
          Themes
        </Capped>
      </div>,
      {},
    );
    try {
      const row = (): string =>
        t.view
          .frame()
          .split("\n")
          .find((line) => line.includes("Themes")) ?? "";
      expect(row()).not.toMatch(caps);
      const target = t.view.getByText("Themes");
      await t.view.user.pointer({ target, action: "down" });
      await delay(30);
      expect(row()).toMatch(caps);
      await t.view.user.pointer({ target, action: "up" });
      await delay(30);
      expect(row()).not.toMatch(caps);
      expect(clicks).toBe(1);
    } finally {
      await t.view.unmount();
    }
  });
});
