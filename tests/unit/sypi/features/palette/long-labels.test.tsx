import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import {
  PALETTE_OPEN,
  paletteFeature,
} from "../../../../../apps/sypi/src/features/palette/index.tsx";
import { clampLabel } from "../../../../../apps/sypi/src/features/palette/scopes.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const TAIL = "/localmodels pull [model] and /localmodels remove [model] ask first.";
const describing = (length: number): string =>
  "Manage local models, runtimes and their downloads. "
    .repeat(30)
    .slice(0, length - TAIL.length - 1) + ` ${TAIL}`;

async function open(title: string, settings: Record<string, Record<string, unknown>> = {}) {
  const m = await mountFeature(paletteFeature, ["palette"], { settings });
  unmount = () => m.view.unmount();
  m.actions.register({ id: "plugin.long", title, slash: ["localmodels"], run: () => {} });
  await m.actions.run(PALETTE_OPEN);
  await m.settle();
  return m.view.frame();
}

describe("palette entries with a long name", () => {
  it.each([254, 340, 361, 1000])("opens with a %i-character command title", async (length) => {
    const title = describing(length);
    expect(title).toHaveLength(length);
    expect(await open(title)).toContain("Manage local models");
  });

  it("cuts the name to the entry-name setting, which can be changed", async () => {
    const title = describing(361);
    const short = await open(title, { palette: { labelLength: 30 } });
    await unmount?.();
    expect(short).not.toContain("downloads");
    expect(short).toContain("Manage local models, runtimes…");
    const long = await open(title, { palette: { labelLength: 240 } });
    expect(long).toContain("Manage local models, runtimes and their");
  });

  it("never splits an emoji when cutting", () => {
    expect(clampLabel("ab😀cd", 4)).toBe("ab…");
    expect(clampLabel("ab😀cd", 5)).toBe("ab😀…");
  });
});
