import { expect, it, vi } from "vitest";
import { gate } from "../onboarding/harness.tsx";
import { openPage } from "./editor-kit.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";

/** An admin whose new profiles stay in creation until released, and that records every switch it is sent. */
function heldCreate() {
  const base = testAdmin();
  const held = gate();
  const switched: string[] = [];
  const editor = Object.assign(Object.create(base.editor) as typeof base.editor, {
    async create(name: string) {
      await held.promise;
      return base.editor.create(name);
    },
    activate(id: string) {
      switched.push(id);
      return base.editor.activate(id);
    },
  });
  return { admin: { ...base, editor }, held, switched };
}

async function startCreate(m: Awaited<ReturnType<typeof mountProfiles>>): Promise<void> {
  await openPage(m);
  await m.keys("n");
  await m.keys("Bound");
  await m.keys("{Enter}");
}

it.each([
  [
    "the Use button",
    (m: Awaited<ReturnType<typeof mountProfiles>>) =>
      m.view.user.press(m.view.getByRole("button", { name: "Use" })),
  ],
  [
    "Enter on the profile list",
    (m: Awaited<ReturnType<typeof mountProfiles>>) => m.keys("{Enter}"),
  ],
])(
  "%s while a new profile is being created switches nothing, then switches to it",
  async (_, use) => {
    const { admin, held, switched } = heldCreate();
    const m = await mountProfiles(admin, { columns: 45, rows: 60 });
    await startCreate(m);
    // The profile still shown is the one in use, not the one being made: Use must not go to it.
    expect(m.view.getByRole("button", { name: "Use", disabled: true })).toBeTruthy();
    await use(m);
    await m.settle();
    expect(switched).toEqual([]);
    held.resolve();
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.frame()).toContain("Created Bound");
    });
    await m.view.user.press(m.view.getByRole("button", { name: "Use" }));
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.frame()).toContain("Now using Bound");
    });
    expect(switched).toEqual(["bound"]);
  },
);
