import { useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ModalSheet } from "../../../../../apps/sypi/src/features/modal-sheet.tsx";
import { showToast } from "../../../../../apps/sypi/src/features/toasts/hub.ts";
import { toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";
import { mountFeature } from "../testing.tsx";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;

const LINES = Array.from({ length: 12 }, (_, i) => `memory line ${i + 1}`);

// A sheet the user opens, tall enough that anything drawn over it hides some of its lines.
function SheetProbe(): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>open-sheet</button>
      {open && (
        <ModalSheet label="Memory" title="Memory" width={60} onClose={() => setOpen(false)}>
          {LINES.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </ModalSheet>
      )}
    </>
  );
}

async function mount(): Promise<Mounted> {
  mounted = await mountFeature(toastsFeature, ["probe", "toasts"], {
    settings: { toasts: { durationMs: 120_000 }, progress: { reduceMotion: true } },
    // A phone-width window: the sheet fills the screen under the toast layer.
    columns: 44,
    rows: 24,
    before: ({ slots }) => slots.declare("probe", () => <SheetProbe />),
  });
  return mounted;
}

async function openSheet(m: Mounted): Promise<void> {
  await m.view.user.press(m.view.getByText("open-sheet"));
  await m.settle();
  expect(m.view.getByText("Memory")).toBeTruthy();
}

async function closeSheet(m: Mounted): Promise<void> {
  await m.view.user.keyboard("{Escape}");
  await m.settle();
  expect(m.view.queryByText("memory line 1")).toBeNull();
}

const notice = { tone: "info", durationMs: 0, text: "packages moved notice" } as const;

function expectSheetReadable(m: Mounted): void {
  const frame = m.view.frame();
  for (const line of LINES) expect(frame).toContain(line);
}

afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("a notice and a sheet the user opened", () => {
  it("keeps a notice raised during the sheet off it, then shows it when the sheet closes", async () => {
    const m = await mount();
    await openSheet(m);
    showToast(m.app, notice);
    await m.settle();
    expectSheetReadable(m);
    expect(m.view.frame()).not.toContain("packages moved notice");
    await closeSheet(m);
    expect(m.view.frame()).toContain("packages moved notice");
  });

  it("takes a notice already on screen off a sheet that opens, and back after, in its order", async () => {
    const m = await mount();
    showToast(m.app, { ...notice, text: "older notice" });
    showToast(m.app, notice);
    await m.settle();
    expect(m.view.frame()).toContain("packages moved notice");
    await openSheet(m);
    expectSheetReadable(m);
    expect(m.view.frame()).not.toContain("older notice");
    expect(m.view.frame()).not.toContain("packages moved notice");
    await closeSheet(m);
    const frame = m.view.frame();
    // Newest on top, as before the sheet.
    expect(frame.indexOf("packages moved notice")).toBeGreaterThan(-1);
    expect(frame.indexOf("packages moved notice")).toBeLessThan(frame.indexOf("older notice"));
  });

  it("still answers over a sheet: a timed toast and a failure show while it is open", async () => {
    const m = await mount();
    await openSheet(m);
    showToast(m.app, { tone: "success", text: "saved answer" });
    showToast(m.app, { tone: "danger", durationMs: 0, text: "save failed" });
    await m.settle();
    expect(m.view.frame()).toContain("saved answer");
    expect(m.view.frame()).toContain("save failed");
  });
});
