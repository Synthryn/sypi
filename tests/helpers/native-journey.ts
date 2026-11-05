import assert from "node:assert/strict";
import type { ComponentTestRenderer } from "@sytui/testing";

type JourneyRenderer = Pick<ComponentTestRenderer, "screen" | "user">;
type JourneyRole = Parameters<JourneyRenderer["screen"]["getByRole"]>[0];

// Drive public native input routes; callers retain their own source-idle synchronization.
export function createNativeJourney(
  renderer: JourneyRenderer,
  idle = async () => {
    assert.ok((await renderer.user.idle()).ok);
  },
) {
  async function click(role: JourneyRole, name: string) {
    const receipt = await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }));
    assert.ok(receipt.ok);
    assert.equal(receipt.value.pointer?.activated, true);
    await idle();
    return receipt.value;
  }

  async function searchCommands(name: string) {
    // Minimal has no Search button; the palette keybinding needs `keymap: workspace.keymap`.
    if (renderer.screen.queryByRole("button", { name: "Search" })) await click("button", "Search");
    else {
      assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
      await idle();
    }
    await click("textbox", "Scoped search");
    assert.ok((await renderer.user.fill(`@commands ${name}`)).ok);
    await idle();
  }

  return { idle, click, searchCommands };
}
