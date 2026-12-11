import { describe, expect, it } from "vitest";
import { Rounded } from "../../../../apps/sypi/src/ui/rounded.tsx";
import { mountKit } from "./testing.tsx";

const card = (label: string) => (
  <Rounded fill="bg-secondary" radius="rounded-card" pad="px-2" cellPad="px-1">
    <span>{label}</span>
  </Rounded>
);

describe("text beside a rounded surface's cell edge", () => {
  it("is found by its whole label through the edge", async () => {
    const { view } = await mountKit(card("Package notes"));
    expect(view.frame()).toMatch(/▐\s?Package notes/u);
    expect(view.getByText("Package notes").text).toBe("Package notes");
  });

  it("is not found by a part of its label", async () => {
    const { view } = await mountKit(card("Package notes extra"));
    expect(view.queryByText("Package notes")).toBeNull();
    expect(view.queryByText("notes extra")).toBeNull();
    expect(view.getByText("Package notes extra").text).toBe("Package notes extra");
  });
});
