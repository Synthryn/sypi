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

  // Settings hides the workspace top bar and Minimal never draws it: fall back to the Ctrl+P palette
  // (needs `keymap: workspace.keymap` on the renderer).
  async function openSearch() {
    if (renderer.screen.queryByRole("button", { name: "Search" })) await click("button", "Search");
    else {
      assert.ok((await renderer.user.keyboard({ key: "p", modifiers: ["ctrl"] })).ok);
      await idle();
    }
  }

  async function searchCommands(name: string) {
    await openSearch();
    await click("textbox", "Scoped search");
    assert.ok((await renderer.user.fill(`@commands ${name}`)).ok);
    await idle();
  }

  async function showSession() {
    if (renderer.screen.queryByRole("button", { name: "Session" })) {
      await click("button", "Session");
      return;
    }
    await searchCommands("Session");
    await click("listitem", "Session");
  }

  /** Leaves Settings through its own Close editor control, else through the palette Session route. */
  async function leaveSettings() {
    if (renderer.screen.queryByRole("button", { name: "Close editor" })) {
      await click("button", "Close editor");
      return;
    }
    await showSession();
  }

  return { idle, click, searchCommands, openSearch, showSession, leaveSettings };
}
