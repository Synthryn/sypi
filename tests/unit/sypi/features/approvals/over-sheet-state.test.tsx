import { describe, expect, it, vi } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import { ModalSheet } from "../../../../../apps/sypi/src/features/modal-sheet.tsx";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { useStore } from "../../../../../apps/sypi/src/state/store.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { Button } from "../../../../../apps/sypi/src/ui/button.tsx";
import { COMMAND, EDIT, mount } from "./harness.tsx";
import { textOf } from "../../../../helpers/edge-text.ts";

const numbered = Array.from({ length: 30 }, (_, i) => `line ${i}`);
const changed = numbered.map((line, i) => (i === 2 ? "TWO" : i === 14 ? "FOURTEEN" : line));
changed.splice(27, 1);
const preview = changePreview("src/app.ts", `${numbered.join("\n")}\n`, `${changed.join("\n")}\n`);
if (preview === undefined) throw new Error("the sample edit changes nothing");
const THREE: ApprovalDetail = { ...EDIT, diff: preview };

/** A sheet the test opens and closes, and the keys pressed inside it. */
function toggled() {
  const open = createStore(false);
  const presses = { count: 0 };
  function Sheet() {
    const shown = useStore(open, (value) => value);
    return shown ? (
      <ModalSheet label="Servers" title="Servers" width={60} onClose={() => open.set(false)}>
        <Button label="Probe" onPress={() => void (presses.count += 1)} />
      </ModalSheet>
    ) : null;
  }
  return { open, presses, element: <Sheet /> };
}

const layout = { layout: { dockMaxRows: 60 } };

describe("the review across an open sheet", () => {
  it("applies the whole edit when the review was left before the sheet opened", async () => {
    const sheet = toggled();
    const t = await mount(layout, 50, 100, sheet.element);
    try {
      await t.ask("a1", THREE);
      await t.view.findByText(/Change 1 of 3/u);
      // The card starts on the sheet's keys: a click on a change hands them to the review.
      await t.view.user.press(t.view.getByRole("button", { name: /Change 2 of 3/u }));
      await t.view.user.keyboard("{Escape}");
      await t.view.findByText(/Allow once/u);
      sheet.open.set(true);
      await t.refresh();
      // The card above the sheet shows the whole diff, so Allow once must carry no selection.
      await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
      expect(t.control.reviews).toEqual([undefined]);
    } finally {
      await t.view.unmount();
    }
  });

  it("applies only the kept changes when the review was open before the sheet opened", async () => {
    const sheet = toggled();
    const t = await mount(layout, 50, 100, sheet.element);
    try {
      await t.ask("a1", THREE);
      await t.view.findByText(/Change 1 of 3/u);
      await t.view.user.keyboard(" ");
      await t.view.findByText(/Apply 2 of 3/u);
      sheet.open.set(true);
      await t.refresh();
      await t.view.findByText(/Apply 2 of 3/u);
      await t.view.user.press(t.view.getByRole("button", { name: /Apply 2 of 3/u }));
      expect(t.control.reviews).toEqual([{ accepted: [1, 2], edits: [] }]);
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps a review left above the sheet left once the sheet closes", async () => {
    const sheet = toggled();
    const t = await mount(layout, 50, 100, sheet.element);
    try {
      sheet.open.set(true);
      await t.refresh();
      await t.view.findByText(textOf("Probe"));
      await t.ask("a1", THREE);
      await t.view.findByText(/Change 1 of 3/u);
      await t.view.user.press(t.view.getByRole("button", { name: /Review as a whole/u }));
      sheet.open.set(false);
      await t.refresh();
      await t.view.findByText(/Allow once/u);
      await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
      expect(t.control.reviews).toEqual([undefined]);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("keys while a card floats above a sheet", () => {
  it("does not answer on an Enter meant for the sheet", async () => {
    const sheet = toggled();
    const t = await mount({}, 30, 100, sheet.element);
    try {
      sheet.open.set(true);
      await t.refresh();
      await t.view.findByText(textOf("Probe"));
      await t.ask("a1", COMMAND);
      await t.view.user.keyboard("{Enter}");
      expect(t.control.answers).toEqual([]);
      await t.view.user.keyboard("{Alt>}o{/Alt}");
      expect(t.control.answers).toEqual([["a1", "once"]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps a multi-change review off the keys meant for the sheet", async () => {
    const sheet = toggled();
    const t = await mount(layout, 50, 100, sheet.element);
    try {
      sheet.open.set(true);
      await t.refresh();
      await t.view.findByText(textOf("Probe"));
      await t.ask("a1", THREE);
      await t.view.findByText(/Change 1 of 3/u);
      const before = t.approvals.review.state.get();
      await t.view.user.keyboard("{Enter}jk a r e");
      expect(t.control.answers).toEqual([]);
      expect(t.approvals.review.state.get()).toEqual(before);
      // A deliberate click on a change moves the keys to the review.
      await t.view.user.press(t.view.getByRole("button", { name: /Change 2 of 3/u }));
      expect(t.approvals.review.state.get().cursor).toBe(1);
      const picked = t.approvals.review.state.get().kept;
      await t.view.user.keyboard("j");
      expect(t.approvals.review.state.get().cursor).toBe(2);
      await t.view.user.keyboard("k");
      expect(t.approvals.review.state.get().cursor).toBe(1);
      await t.view.user.keyboard(" ");
      expect(t.approvals.review.state.get().kept).not.toEqual(picked);
      expect(t.control.answers).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });

  it("answers a multi-change review above a sheet with the answer chord", async () => {
    const sheet = toggled();
    const t = await mount(layout, 50, 100, sheet.element);
    try {
      sheet.open.set(true);
      await t.refresh();
      await t.view.findByText(textOf("Probe"));
      await t.ask("a1", THREE);
      await t.view.findByText(/Change 1 of 3/u);
      await t.view.user.keyboard("{Alt>}o{/Alt}");
      expect(t.control.answers).toEqual([["a1", "once"]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("scrolls the card with the scroll chords", async () => {
    const sheet = toggled();
    const t = await mount(
      { layout: { dockMaxRows: 10 }, approvals: { codeRows: 40, maxArgumentLines: 40 } },
      30,
      100,
      sheet.element,
    );
    try {
      sheet.open.set(true);
      await t.refresh();
      await t.view.findByText(textOf("Probe"));
      const lines = Array.from({ length: 40 }, (_, i) => `argument ${i}`).join("\n");
      await t.ask("a1", { ...COMMAND, arguments: lines });
      const row = () => t.approvals.scrollBox.current?.getScroll()?.offset.row ?? 0;
      expect(row()).toBe(0);
      await t.view.user.keyboard("{Alt>}{ArrowDown}{/Alt}");
      expect(row()).toBeGreaterThan(0);
      await t.view.user.keyboard("{Alt>}{ArrowUp}{/Alt}");
      expect(row()).toBe(0);
      expect(t.control.answers).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });

  it("returns the keys to the open sheet once the card is answered", async () => {
    for (const early of [true, false]) {
      const sheet = toggled();
      const t = await mount({}, 30, 100, sheet.element);
      try {
        if (early) await t.ask("a1", COMMAND);
        sheet.open.set(true);
        await t.refresh();
        await t.view.findByText(textOf("Probe"));
        if (!early) await t.ask("a1", COMMAND);
        await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
        await t.resolve("a1");
        // The sheet takes the keys back on the next tick, after the card's own focus restore.
        await vi.waitFor(async () => {
          await t.view.user.keyboard("{Enter}");
          expect(sheet.presses.count).toBe(1);
        });
      } finally {
        await t.view.unmount();
      }
    }
  });
});

describe("leaving a review above a sheet", () => {
  it("keeps the keys in the sheet, not the composer", async () => {
    const sheet = toggled();
    const t = await mount(layout, 50, 100, sheet.element);
    const composer = { focused: 0 };
    const unprovide = t.actions.provide({
      id: "composer.focus",
      title: "focus composer",
      run: () => void composer.focused++,
    });
    try {
      sheet.open.set(true);
      await t.refresh();
      await t.ask("a1", THREE);
      await t.view.findByText(/Change 1 of 3/u);
      // The card starts on the sheet's keys: a click on a change hands them to the review.
      await t.view.user.press(t.view.getByRole("button", { name: /Change 2 of 3/u }));
      await t.view.user.keyboard("{Escape}");
      await t.view.findByText(/Allow once/u);
      await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
      await t.resolve("a1");
      await vi.waitFor(async () => {
        await t.view.user.keyboard("{Enter}");
        expect(sheet.presses.count).toBe(1);
      });
      expect(composer.focused).toBe(0);
    } finally {
      unprovide();
      await t.view.unmount();
    }
  });
});
