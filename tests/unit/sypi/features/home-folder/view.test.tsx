import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HomeFolderDialog } from "../../../../../apps/sypi/src/features/home-folder/view.tsx";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { GUARDED, pause, unseenWhenGranted } from "../../ui/reading.ts";
import { mountKit } from "../../ui/testing.tsx";

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => vi.useRealTimers());

async function mount(columns: number, rows: number) {
  const yes = vi.fn<() => void>();
  const no = vi.fn<() => void>();
  const never = vi.fn<() => void>();
  const question = { open: createStore(true), yes, no, never };
  const t = await mountKit(<HomeFolderDialog question={question} />, GUARDED, { columns, rows });
  return { ...t, yes, no, never };
}

it.each([
  [40, 12],
  [80, 24],
])("says all it allows before Yes, at %i x %i", async (columns, rows) => {
  const t = await mount(columns, rows);
  try {
    const said = ["started", "change", "anywhere", "commands", "anyway?"];
    expect(await unseenWhenGranted(t, said, () => t.yes.mock.calls.length > 0)).toEqual([]);
  } finally {
    await t.view.unmount();
  }
});

it("answers nothing to a key typed as it opens, and one press afterwards", async () => {
  const t = await mount(100, 30);
  try {
    await t.view.user.keyboard("{Enter}");
    await t.view.user.press(t.view.getByRole("button", { name: /Never ask again/u }));
    expect(t.yes).not.toHaveBeenCalled();
    expect(t.never).not.toHaveBeenCalled();
    await pause();
    await t.view.user.press(t.view.getByRole("button", { name: /Yes/u }));
    expect(t.yes).toHaveBeenCalledTimes(1);
  } finally {
    await t.view.unmount();
  }
});

it("lets the person leave at once", async () => {
  const t = await mount(40, 12);
  try {
    await t.view.user.press(t.view.getByRole("button", { name: /No, quit/u }));
    expect(t.no).toHaveBeenCalledTimes(1);
  } finally {
    await t.view.unmount();
  }
});
