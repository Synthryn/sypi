import { describe, expect, it } from "vitest";
import { tipSide } from "../../../../apps/sypi/src/ui/bounds.ts";

const sheet = { left: 40, right: 100 };

describe("the side a tooltip grows to", () => {
  it("grows from the button's start edge while it stays inside the sheet", () => {
    expect(tipSide({ column: 60, width: 5 }, 20, sheet)).toBe("top start");
  });

  it("grows back from the end edge when it would pass the sheet's right edge", () => {
    expect(tipSide({ column: 92, width: 6 }, 20, sheet)).toBe("top end");
  });

  it("keeps the start edge when neither side fits, rather than pass the left edge", () => {
    expect(tipSide({ column: 95, width: 4 }, 70, sheet)).toBe("top start");
  });
});
