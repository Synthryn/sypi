import { afterEach, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import {
  PALETTE_OPEN,
  paletteFeature,
} from "../../../../../apps/sypi/src/features/palette/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

it("writes the command left of the key in every row", async () => {
  const m = await mountFeature(paletteFeature, ["palette"], { columns: 100, rows: 30 });
  unmount = () => m.view.unmount();
  m.actions.provide({ id: "session.new", title: "New session", slash: ["new"], run: () => {} });
  m.actions.provide({
    id: "session.switch",
    title: "Switch session",
    keys: ["ctrl+o"],
    slash: ["resume"],
    run: () => {},
  });
  await m.actions.run(PALETTE_OPEN);
  await m.settle();
  const frame = m.view.frame();
  expect(frame).toMatch(/\/new\s+Ctrl\+N/u);
  expect(frame).toMatch(/\/resume\s+Ctrl\+O/u);
});
