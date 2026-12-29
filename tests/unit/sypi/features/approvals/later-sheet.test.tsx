import { describe, expect, it } from "vitest";
import { ModalSheet } from "../../../../../apps/sypi/src/features/modal-sheet.tsx";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { useStore } from "../../../../../apps/sypi/src/state/store.ts";
import { Button } from "../../../../../apps/sypi/src/ui/button.tsx";
import { COMMAND, mount } from "./harness.tsx";

describe("a sheet opened while a card waits", () => {
  it("keeps the keys, and the card answers again once it closes", async () => {
    const open = createStore(false);
    function Later() {
      return useStore(open, (value) => value) ? (
        <ModalSheet
          label="S"
          title="S"
          width={60}
          spotlight={{ top: 1 }}
          onClose={() => open.set(false)}
        >
          <Button label="Probe" onPress={() => {}} />
        </ModalSheet>
      ) : null;
    }
    const t = await mount({}, 30, 100, <Later />);
    try {
      await t.ask("a1", COMMAND);
      open.set(true);
      await t.refresh();
      await t.view.findByText("Probe");
      // The card stays under it, so the answer chord does nothing while it is open.
      await t.view.user.keyboard("{Alt>}o{/Alt}");
      expect(t.control.answers).toEqual([]);
      open.set(false);
      await t.refresh();
      await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
      expect(t.control.answers).toEqual([["a1", "once"]]);
    } finally {
      await t.view.unmount();
    }
  });
});
