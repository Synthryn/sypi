import { describe, expect, it, vi } from "vitest";
import { shellKeys } from "../../../../../apps/sypi/src/shell/shell-keys.ts";
import { ModalSheet } from "../../../../../apps/sypi/src/features/modal-sheet.tsx";
import { shippedActionRegistry } from "../../../../helpers/shipped-actions.ts";
import { COMMAND, mount } from "./harness.tsx";

const press = (key: string, modifiers: string[]) => ({
  key,
  shortcutKey: key,
  modifiers,
  preventDefault: vi.fn<() => void>(),
  stopPropagation: vi.fn<() => void>(),
});

describe("a card floating above a sheet", () => {
  it("answers its chords from the shell, wherever Escape left the keys, with the main answer last", async () => {
    const sheet = (
      <ModalSheet label="S" title="S" width={60} onClose={() => {}}>
        <span>sheet-body</span>
      </ModalSheet>
    );
    const t = await mount({}, 30, 100, sheet);
    await t.ask("a1", COMMAND);
    const frame = t.view.frame();
    expect(frame.indexOf("Deny")).toBeLessThan(frame.indexOf("Allow once"));

    const event = press("o", ["alt"]);
    shellKeys(shippedActionRegistry(), false).onKeyDownCapture(event);
    await t.refresh();
    expect(t.control.answers).toEqual([["a1", "once"]]);
    expect(event.stopPropagation).toHaveBeenCalled();
    await t.view.unmount();
  });
});
