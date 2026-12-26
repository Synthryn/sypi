import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSlotRegistry } from "../../../apps/sypi/src/slots/registry.ts";
import { Slot, SlotsProvider } from "../../../apps/sypi/src/slots/slot.tsx";
import { createActionRegistry } from "../../../apps/sypi/src/actions/registry.ts";
import { bindPage } from "../../../apps/sypi/src/features/page.ts";
import { ModalSheet } from "../../../apps/sypi/src/features/modal-sheet.tsx";
import { createStore } from "../../../apps/sypi/src/state/create-store.ts";
import { mountKit } from "./ui/testing.tsx";

let mounted: Awaited<ReturnType<typeof mountKit>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

let broken = true;
function Fragile(): ReactElement {
  if (broken) throw new Error("bad data");
  return <span>drawn again</span>;
}

async function mountSlots(...ids: string[]) {
  broken = true;
  const slots = createSlotRegistry();
  slots.declare("header", () => <span>HEADER</span>);
  slots.declare("statusline", () => <Fragile />);
  slots.declare("palette", () => <Fragile />);
  slots.declare("transcript", () => <span>CHAT</span>);
  const t = await mountKit(
    <SlotsProvider value={slots}>
      <div className="flex flex-col w-full h-full">
        {ids.map((id) => (
          <Slot key={id} id={id} />
        ))}
      </div>
    </SlotsProvider>,
  );
  mounted = t;
  return { t, slots };
}

describe("a part that cannot be drawn", () => {
  it("leaves the rest of the screen, says why, and draws again on Try again", async () => {
    const { t } = await mountSlots("header", "statusline");
    expect(t.view.frame()).toContain("HEADER");
    expect(t.view.frame()).toContain("statusline could not be drawn");
    expect(t.view.frame()).toContain("bad data");
    broken = false;
    await t.view.user.press(t.view.getByRole("button", { name: "Try again" }));
    expect(t.view.frame()).toContain("drawn again");
  });

  it("closes a failed overlay on Escape, and the next action opens it afresh", async () => {
    const { t } = await mountSlots("header", "palette");
    expect(t.view.frame()).toContain("palette could not be drawn");
    await t.view.user.keyboard("{Escape}");
    expect(t.view.frame()).not.toContain("could not be drawn");
    broken = false;
    const actions = createActionRegistry();
    actions.register({ id: "open", title: "Open", run: () => undefined });
    await actions.run("open");
    await vi.waitFor(() => expect(t.view.frame()).toContain("drawn again"));
  });

  it("closes a failed page on Escape and gives the chat back", async () => {
    const { t, slots } = await mountSlots("header", "transcript");
    const open = createStore({ open: true });
    bindPage(
      slots,
      "library",
      open,
      () => <Fragile />,
      () => open.set({ open: false }),
    );
    await vi.waitFor(() => expect(t.view.frame()).toContain("library could not be drawn"));
    await t.view.user.keyboard("{Escape}");
    expect(open.get().open).toBe(false);
    await vi.waitFor(() => expect(t.view.frame()).toContain("CHAT"));
  });

  it("keeps a failed sheet body inside a sheet that still closes", async () => {
    broken = true;
    let closed = 0;
    mounted = await mountKit(
      <ModalSheet label="Search" title="Search items" width={50} onClose={() => void (closed += 1)}>
        <Fragile />
      </ModalSheet>,
    );
    expect(mounted.view.frame()).toContain("Search items");
    expect(mounted.view.frame()).toContain("Search could not be drawn");
    await mounted.view.user.keyboard("{Escape}");
    expect(closed).toBe(1);
  });
});
