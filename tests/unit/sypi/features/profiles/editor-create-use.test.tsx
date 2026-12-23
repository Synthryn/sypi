import { expect, it } from "vitest";
import { gate } from "../onboarding/harness.tsx";
import { openPage } from "./editor-kit.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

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
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("Created Bound");
    });
    await m.view.user.press(m.view.getByRole("button", { name: "Use" }));
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("Now using Bound");
    });
    expect(switched).toEqual(["bound"]);
  },
);

it.each([
  [
    "the Delete button",
    (m: Awaited<ReturnType<typeof mountProfiles>>) =>
      m.view.user.press(m.view.getByRole("button", { name: "Delete" })),
  ],
  ["the Delete key", (m: Awaited<ReturnType<typeof mountProfiles>>) => m.keys("{Delete}")],
])(
  "%s while a new profile is being created deletes nothing; the profile in use stays",
  async (_, remove) => {
    const { admin, held } = heldCreate();
    const removed: string[] = [];
    const editor = admin.editor;
    admin.editor = Object.assign(Object.create(editor) as typeof editor, {
      remove(id: string) {
        removed.push(id);
        return editor.remove(id);
      },
    });
    const m = await mountProfiles(admin, { columns: 45, rows: 60 });
    await startCreate(m);
    expect(m.view.getByRole("button", { name: "Delete", disabled: true })).toBeTruthy();
    // Twice: the second press is the one that would confirm a delete.
    await remove(m);
    await remove(m);
    await m.settle();
    held.resolve();
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("Created Bound");
    });
    expect(removed).toEqual([]);
    const listed = await admin.editor.list();
    expect(listed.ok && listed.profiles.map((p) => p.id)).toEqual(
      expect.arrayContaining(["main", "alpha", "bound"]),
    );
  },
);

/** Every button that acts on the selected profile or starts another one, by its default label. */
const TOOLS = [
  "New profile",
  "Copy",
  "Portable export preview",
  "Import file",
  "Find other tools",
  "Save",
  "Discard edits",
  "Use",
  "Delete",
];

it.each([
  [45, 60],
  [150, 44],
])(
  "at %ix%i every profile tool is shown disabled while a new profile is made",
  async (columns, rows) => {
    const { admin, held } = heldCreate();
    const m = await mountProfiles(admin, { columns, rows });
    await startCreate(m);
    const disabled = (name: string) => m.view.queryByRole("button", { name, disabled: true })?.name;
    expect(TOOLS.map(disabled)).toEqual(TOOLS);
    held.resolve();
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("Created Bound");
    });
    expect(TOOLS.map(disabled)).toEqual(TOOLS.map(() => undefined));
  },
);
