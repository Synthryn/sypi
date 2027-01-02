import { describe, expect, it } from "vitest";
import { ListRow } from "../../../../apps/sypi/src/ui/list.tsx";
import { mountKit } from "./testing.tsx";

describe.each(["cells", "kitty"] as const)(
  "a list row with room for a finger, drawn in %s",
  (on) => {
    it.each([
      ["one line", undefined, 3],
      ["two lines", "second line", 4],
    ])("keeps a row free above and below %s", async (_, subtitle, height) => {
      const { view } = await mountKit(
        <ListRow
          title="Title"
          {...(subtitle === undefined ? {} : { subtitle })}
          testId="row"
          onPress={() => {}}
        />,
        { ui: { buttonSize: "regular" } },
        { columns: 60, rows: 14, ...(on === "kitty" ? { renderer: on } : {}) },
      );
      try {
        const box = view.getByTestId("row").rect;
        expect(box?.height).toBe(height);
        const title = view
          .frame()
          .split("\n")
          .findIndex((line) => line.includes("Title"));
        expect(title).toBe((box?.row ?? 0) + 1);
      } finally {
        await view.unmount();
      }
    });
  },
);
