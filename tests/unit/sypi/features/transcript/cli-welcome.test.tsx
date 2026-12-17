import { describe, expect, it } from "vitest";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { mountFeature } from "../testing.tsx";

const open = (tour: Record<string, unknown>) =>
  mountFeature(transcriptFeature, ["transcript"], {
    settings: {
      ui: { mode: "minimal" },
      tour: { tips: "Alpha tip | Beta tip | Gamma tip", ...tour },
    },
    columns: 100,
    rows: 40,
  });

describe("minimal welcome tip", () => {
  it("shows the first tip when tipMode is first", async () => {
    const t = await open({ tipMode: "first" });
    expect(t.view.frame()).toContain("Tip: Alpha tip");
  });

  it("shows the tip of the day, not one that changes by the minute", async () => {
    const t = await open({ tipMode: "daily" });
    const day = Math.floor(Date.now() / 86_400_000) % 3;
    expect(t.view.frame()).toContain(["Alpha tip", "Beta tip", "Gamma tip"][day]);
  });

  it("shows no tip when tips are off", async () => {
    const t = await open({ tipsEnabled: false });
    expect(t.view.frame()).not.toContain("Tip:");
  });
});
