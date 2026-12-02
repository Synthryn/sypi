import { afterEach, describe, expect, it } from "vitest";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { mountFeature } from "../testing.tsx";
import { createTranscriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import {
  findBarFeature,
  FIND_OPEN,
} from "../../../../../apps/sypi/src/features/find-bar/index.tsx";

const both: Feature = {
  id: "transcript-and-find",
  install(context) {
    const undo = [createTranscriptFeature(), findBarFeature].map((f) => f.install(context));
    return () => undo.toReversed().forEach((step) => step());
  },
};

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function opened(columns: number) {
  const t = await mountFeature(both, ["transcript"], { columns, rows: 24 });
  unmount = () => t.view.unmount();
  await t.actions.run(FIND_OPEN);
  await t.settle();
  return t.view.frame().split("\n");
}

describe("the find bar on a narrow window", () => {
  it("keeps the field visible on its own row and the options under it", async () => {
    const lines = await opened(40);
    const field = lines.findIndex((line) => line.includes("Find in conversation"));
    expect(field).toBeGreaterThan(-1);
    expect(lines[field]).toContain("\u2715");
    // Tap targets are three rows tall here, so the options sit a few rows below the field.
    const options = lines.findIndex((line, at) => at > field && line.includes("Aa"));
    expect(options).toBeGreaterThan(field);
    expect(lines[options]).toContain("\u2193");
  });

  it("keeps everything on one row on a wide window", async () => {
    const lines = await opened(100);
    const field = lines.find((line) => line.includes("Find in conversation"));
    expect(field).toContain("Aa");
    expect(field).toContain("\u2715");
  });
});
