import { expect, it } from "vitest";
import { ModalSheet } from "../../../../../apps/sypi/src/features/modal-sheet.tsx";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { useStore } from "../../../../../apps/sypi/src/state/store.ts";
import { EDIT, mount, type Mounted } from "./harness.tsx";

const wide = createStore(false);
const Alone = () =>
  useStore(wide, (open) => open) ? (
    <ModalSheet label="Quit" title="Quit" width={60} alone onClose={() => wide.set(false)}>
      <span>Really quit?</span>
    </ModalSheet>
  ) : null;

/** Every key and answer; not Escape, which would close the sheet. */
const everyKey = async (t: Mounted) => {
  for (const action of ["allowOnce", "allowSession", "allowAlways"])
    await t.actions.run(`approval.${action}`);
  for (const choice of ["once", "always"] as const) await t.approvals.decide("a1", choice);
  await t.refresh();
};

it("allows nothing that came or changed behind a sheet with the window to itself", async () => {
  const t = await mount({}, 40, 100, <Alone />);
  try {
    wide.set(true);
    await t.refresh();
    await t.ask("a1", EDIT);
    await everyKey(t);
    await t.ask("a1", { ...EDIT, arguments: "path: src/other.ts" });
    await everyKey(t);
    expect(t.control.answers).toEqual([]);
    wide.set(false);
    await t.refresh();
    await t.refresh();
    await t.actions.run("approval.allowOnce");
    expect(t.control.answers).toEqual([["a1", "once"]]);
  } finally {
    wide.set(false);
    await t.view.unmount();
  }
});

it("allows nothing on a window with no row for the request", async () => {
  const t = await mount({}, 3, 100);
  try {
    await t.ask("a1", EDIT);
    await everyKey(t);
    expect(t.control.answers).toEqual([]);
  } finally {
    await t.view.unmount();
  }
});
