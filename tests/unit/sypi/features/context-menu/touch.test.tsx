import { afterEach, describe, expect, it } from "vitest";
import { mountMenu, toolCall, unmountMenu } from "./harness.tsx";

afterEach(unmountMenu);

async function conversation(options: Parameters<typeof mountMenu>[0]) {
  const m = await mountMenu(options);
  m.say("assistant-1", "assistant", "Looking at the file now.");
  toolCall(m, { id: "t1", name: "read", input: '{"path":"src/app.ts"}', output: "export {};" });
  await m.settle();
  return m;
}

// The message bar's Markdown button is an icon: Ⓜ.
const MARKDOWN = "\u24c2";
const MORE = "Actions";

describe("touch", () => {
  it("leaves a wide window without the tool card button or a standing message bar", async () => {
    const m = await conversation({});
    expect(m.view.queryByRole("button", { name: MORE })).toBeNull();
    expect(m.view.frame()).not.toContain(MARKDOWN);
  });

  it("the Touch switch enlarges targets, shows the newest reply's bar and the card's button", async () => {
    const m = await conversation({ settings: { ui: { touch: true } } });
    expect(m.view.frame()).toContain(MARKDOWN);
    await m.view.user.press(m.view.getByRole("button", { name: MORE }));
    await m.settle();
    expect(m.view.queryByRole("menuitem", { name: "Copy output" })).not.toBeNull();
  });

  it("shows the card's button on a narrow window, inside the screen", async () => {
    const m = await conversation({ columns: 40, rows: 20 });
    const more = m.view.getByRole("button", { name: MORE });
    expect(more.column).toBeLessThan(40);
    expect(more.row).toBeLessThan(20);
  });
});
