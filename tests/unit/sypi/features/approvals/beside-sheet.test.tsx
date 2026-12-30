import { describe, expect, it } from "vitest";
import { ModalSheet } from "../../../../../apps/sypi/src/features/modal-sheet.tsx";
import { createQuitControl } from "../../../../../apps/sypi/src/features/quit/model.ts";
import { QuitDialog } from "../../../../../apps/sypi/src/features/quit/view.tsx";
import { Button } from "../../../../../apps/sypi/src/ui/button.tsx";
import { COMMAND, mount } from "./harness.tsx";

const LONG = {
  ...COMMAND,
  arguments: `command: ${"echo word && ".repeat(60)}true\ndirectory: /work/project`,
};

const quitting = async () => {
  const log: string[] = [];
  const control = createQuitControl(
    {
      state: () => Promise.resolve({ active: true, choice: null, approvalWaitMinutes: 60 }),
      remember: () => Promise.resolve(),
      quit: (behavior) => Promise.resolve(void log.push(behavior)),
    },
    () => void log.push("exit"),
    () => false,
    () => 1000,
  );
  const t = await mount({}, 32, 110, <QuitDialog control={control} />);
  return { t, control, log };
};

describe("quitting while an approval waits", () => {
  for (const first of ["the approval", "the dialog"])
    it(`shows the whole dialog and gives it every key when ${first} came first`, async () => {
      const { t, control, log } = await quitting();
      try {
        if (first === "the approval") await t.ask("a1", LONG);
        await control.request();
        await t.refresh();
        if (first === "the dialog") await t.ask("a1", LONG);
        const frame = t.view.frame();
        for (const label of [
          "Quit with work running?",
          "Remember my choice",
          "Cancel",
          "Stop and quit",
          "Keep running in background",
        ])
          expect(frame).toContain(label);
        // Neither the card's chords nor Tab reach the request under the dialog.
        await t.view.user.keyboard("{Alt>}w{/Alt}{Control>}x{/Control}");
        for (let tabs = 0; tabs < 4; tabs++) await t.view.user.keyboard("{Tab}");
        await t.view.user.keyboard("{Escape}");
        await t.refresh();
        expect(t.view.frame()).not.toContain("Quit with work running?");
        expect(t.control.answers).toEqual([]);
        expect(log).toEqual([]);
        await t.view.user.press(t.view.getByRole("button", { name: /Deny/u }));
        expect(t.control.answers).toEqual([["a1", "deny"]]);
      } finally {
        await t.view.unmount();
      }
    });

  it("keeps the work running on Enter", async () => {
    const { t, control, log } = await quitting();
    try {
      await t.ask("a1", LONG);
      await control.request();
      await t.refresh();
      await t.view.user.keyboard("{Enter}");
      expect(log).toEqual(["continue", "exit"]);
      expect(t.control.answers).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });
});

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
