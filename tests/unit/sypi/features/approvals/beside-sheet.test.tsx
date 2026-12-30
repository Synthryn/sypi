import { describe, expect, it } from "vitest";
import { ModalSheet } from "../../../../../apps/sypi/src/features/modal-sheet.tsx";
import { Button } from "../../../../../apps/sypi/src/ui/button.tsx";
import { COMMAND, mount } from "./harness.tsx";

const LONG = {
  ...COMMAND,
  arguments: `command: ${"echo word && ".repeat(60)}true\ndirectory: /work/project`,
};

describe("a sheet and the card that waits", () => {
  it.each([
    [110, 32],
    [100, 24],
    [44, 30],
  ])("hide none of each other's buttons at %dx%d", async (columns, rows) => {
    const presses: string[] = [];
    const sheet = (
      <ModalSheet
        label="Servers"
        title="Servers"
        width={60}
        height={40}
        onClose={() => void presses.push("close")}
        footer={<Button label="Save" onPress={() => void presses.push("save")} />}
      >
        {Array.from({ length: 40 }, (_, at) => (
          <span key={at}>{`server ${at}`}</span>
        ))}
      </ModalSheet>
    );
    const t = await mount({}, rows, columns, sheet);
    try {
      await t.ask("a1", LONG);
      const frame = t.view.frame();
      for (const text of ["Servers", "server 0", "Save", "Allow once", "Deny"])
        expect(frame, frame).toContain(text);
      // A press on the card closes nothing; the sheet's own buttons work beside it.
      await t.view.user.press(t.view.getByRole("button", { name: "Save" }));
      await t.view.user.press(t.view.getByRole("button", { name: /Deny/u }));
      await t.view.user.press(t.view.getByRole("button", { name: /Close/u }));
      expect(presses).toEqual(["save", "close"]);
      expect(t.control.answers).toEqual([["a1", "deny"]]);
    } finally {
      await t.view.unmount();
    }
  });
});
