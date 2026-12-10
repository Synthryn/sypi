import { describe, expect, it } from "vitest";
import { Rounded } from "../../../../apps/sypi/src/ui/rounded.tsx";
import { textOf } from "../../../helpers/edge-text.ts";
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
    expect(() => view.getByText("Package notes")).toThrow(/not found/u);
    expect(view.getByText(textOf("Package notes")).text).toContain("Package notes");
  });

  it("is not found by a part of its label", async () => {
    const { view } = await mountKit(card("Package notes extra"));
    expect(view.queryByText(textOf("Package notes"))).toBeNull();
    expect(view.queryByText(textOf("notes extra"))).toBeNull();
    expect(view.getByText(textOf("Package notes extra")).text).toContain("Package notes extra");
  });
});
