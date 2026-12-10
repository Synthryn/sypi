import { describe, expect, it } from "vitest";
import { mountKit } from "../ui/testing.tsx";
import { GemMark } from "../../../../apps/sypi/src/shell/gem-mark.tsx";

const draw = async (gem: Record<string, unknown>) => {
  const t = await mountKit(<GemMark rows={2} />, { gem });
  const frame = t.view.frame();
  await t.view.unmount();
  return frame;
};

describe("the brand mark", () => {
  it("is the theme's outline gem glyph on the cell route by default", async () => {
    expect(await draw({})).toContain("\u25c7");
  });

  it("is nothing when the mark is none", async () => {
    expect((await draw({ mark: "none" })).trim()).toBe("");
  });

  it("is the user's glyph text when the mark is a glyph, and not the gem", async () => {
    const frame = await draw({ mark: "glyph", glyph: "@" });
    expect(frame).toContain("@");
    expect(frame).not.toContain("\u25c7");
  });

  it("falls back to the glyph while the picture of a mark cannot be read", async () => {
    expect(await draw({ mark: "image", image: "/nonexistent/mark.png", glyph: "#" })).toContain(
      "#",
    );
  });
});
