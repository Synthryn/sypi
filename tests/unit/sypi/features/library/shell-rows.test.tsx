import { expect, it } from "vitest";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { mountFeature } from "../testing.tsx";
import { FakeLibrary, fixture } from "./harness.tsx";
import { LIBRARY_OPEN } from "../../../../../apps/sypi/src/features/library/ids.ts";
import { libraryFeature } from "../../../../../apps/sypi/src/features/library/index.tsx";

it("keeps the selected row and the hints on screen between the shell header and status line", async () => {
  const control = { library: new FakeLibrary(fixture(60)) } as unknown as RuntimeControl;
  const m = await mountFeature(libraryFeature({ control }), ["transcript", "composer"], {
    columns: 120,
    shellRows: true,
    before: ({ slots }) => {
      slots.declare("transcript", () => <span>TRANSCRIPT</span>);
      slots.declare("composer", () => <span>COMPOSER</span>);
    },
  });
  await m.actions.run(LIBRARY_OPEN);
  await m.settle();
  await m.view.user.keyboard("{ArrowDown}".repeat(30));
  await m.settle();
  expect(m.view.frame()).toContain("Session 030");
  expect(m.view.frame()).not.toContain("Session 060");
  expect(m.view.frame()).toMatch(/Esc\s+close/u);
  await m.view.unmount();
});
