import { expect, it } from "vitest";
import { composerEntries } from "../../../../../apps/sypi/src/features/context-menu/items-composer.ts";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { mount } from "./harness.tsx";

async function pasteFromMenu(m: Awaited<ReturnType<typeof mount>>, text: string) {
  const entry = composerEntries(m.client, m.actions).find(({ id }) => id === "composer.paste");
  if (entry === undefined) throw new Error("no paste item");
  await entry.run({ kind: "composer", payload: undefined } as never, {
    config: testConfig(),
    copy: () => undefined,
    readText: () => Promise.resolve(text),
  });
  return selectDraft(m.client.get(), "s1");
}

it("the menu's Paste goes to the caret, over the selection, and to the end of a replaced draft", async () => {
  const m = await mount();
  try {
    m.client.switchSession("s1");
    await m.settle();
    await m.view.user.keyboard("one two{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    expect(await pasteFromMenu(m, "and ")).toBe("one and two");
    m.client.setDraft("s1", "fresh ");
    await m.settle();
    expect(await pasteFromMenu(m, "start")).toBe("fresh start");
    m.client.setDraft("s1", "");
    await m.settle();
    await m.view.user.keyboard("cat dog");
    await m.view.user.keyboard("{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}");
    expect(await pasteFromMenu(m, "cow")).toBe("cat cow");
  } finally {
    await m.view.unmount();
  }
});
