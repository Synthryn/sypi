import { afterEach, describe, expect, it } from "vitest";
import type { Feature } from "../feature.ts";
import { mountFeature } from "../testing.tsx";
import { createTranscriptFeature } from "../transcript/index.ts";
import { findBarFeature, FIND_OPEN } from "./index.tsx";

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
  it("keeps the field visible with its own row and the options under it", async () => {
    const lines = await opened(40);
    const field = lines.findIndex((line) => line.includes("Find in conversation"));
    expect(field).toBeGreaterThan(-1);
    expect(lines[field]).toContain("\u2715");
    expect(lines[field + 1]).toContain("Aa");
    expect(lines[field + 1]).toContain("\u2193");
  });

  it("keeps everything on one row on a wide window", async () => {
    const lines = await opened(100);
    const field = lines.find((line) => line.includes("Find in conversation"));
    expect(field).toContain("Aa");
    expect(field).toContain("\u2715");
  });
});
