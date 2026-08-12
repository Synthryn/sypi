import { describe, expect, it } from "vitest";
import { renderHud } from "../src/core/tui/statusline/hud-render.ts";

describe("goal display", () => {
  it("keeps persisted goal text out of the footer HUD", () => {
    const lines = renderHud(
      {
        modelName: "model",
        profile: "trusted",
        usage: [],
        goal: "ship the release",
      },
      Date.UTC(2026, 0, 1),
      80,
    );

    expect(
      lines
        .flat()
        .map((span) => span.text)
        .join("\n"),
    ).not.toContain("ship the release");
  });
});
