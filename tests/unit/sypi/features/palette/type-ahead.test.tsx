import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import {
  PALETTE_OPEN,
  paletteFeature,
} from "../../../../../apps/sypi/src/features/palette/index.tsx";
import { typeAhead, type TypeAheadKey } from "../../../../../apps/sypi/src/ui/type-ahead.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  typeAhead.release();
  await unmount?.();
  unmount = undefined;
});

const press = (key: string, text?: string, modifiers: string[] = []): TypeAheadKey => ({
  key,
  shortcutKey: key,
  text: text ?? null,
  modifiers,
  preventDefault: () => undefined,
  stopPropagation: () => undefined,
});

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const m = await mountFeature(paletteFeature, ["palette"], { settings });
  unmount = () => m.view.unmount();
  const ran: string[] = [];
  m.actions.register({
    id: "model.pick",
    title: "Choose model",
    run: () => void ran.push("model"),
  });
  return { ...m, ran };
}

describe("palette type-ahead", () => {
  it("arms on the chord the palette really opens with", async () => {
    await mount();
    expect(typeAhead.take(press("k", undefined, ["control"]))).toBe(false);
    expect(typeAhead.take(press("a", "a"))).toBe(true);
  });

  it("does not arm on the default chord once the palette is bound elsewhere", async () => {
    await mount({ actions: { keymap: { "palette.open": { keys: ["f1"] } } } });
    expect(typeAhead.take(press("k", undefined, ["control"]))).toBe(false);
    expect(typeAhead.take(press("a", "a"))).toBe(false);
    expect(typeAhead.take(press("F1"))).toBe(false);
    expect(typeAhead.take(press("a", "a"))).toBe(true);
  });

  it("runs the first result on a later Enter after an Enter that matched nothing", async () => {
    const m = await mount();
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const keys: TypeAheadKey[] = [
      ..."qjxzq".split("").map((c) => press(c, c)),
      press("Enter"),
      ...[1, 2, 3, 4, 5].map(() => press("Backspace")),
      ..."choose".split("").map((c) => press(c, c)),
      press("Enter"),
    ];
    for (const key of keys) {
      typeAhead.take(key);
      await m.settle();
    }
    expect(m.ran).toEqual(["model"]);
  });

  it("runs the row the pointer is over, not the first result, after queued text", async () => {
    const m = await mount();
    for (const at of [1, 2, 3]) {
      m.actions.register({
        id: `test.item${String(at)}`,
        title: `Item number ${String(at)}`,
        run: () => void m.ran.push(`item${String(at)}`),
      });
    }
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    for (const c of "item number") typeAhead.take(press(c === " " ? " " : c, c));
    await m.settle();
    await m.view.user.hover(m.view.getByRole("option", { name: "Item number 2" }));
    await m.settle();
    // The shell offers a key to type-ahead first; one it leaves goes on to the focused row.
    if (!typeAhead.take(press("Enter"))) await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.ran).toEqual(["item2"]);
  });
});
