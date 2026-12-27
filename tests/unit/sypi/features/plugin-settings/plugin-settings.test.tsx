import { CHOICE_ROLE } from "../../../../helpers/sytui-version.ts";
import { afterEach, describe, expect, it } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { inMemoryProfileEditor } from "../../../../../apps/sypi/src/runtime/profile-editor-memory.ts";
import { mountFeature } from "../testing.tsx";
import { pluginSettingsFeature } from "../../../../../apps/sypi/src/features/plugin-settings/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const NOTION: ExtensionDetails = {
  id: "notion",
  name: "notion",
  displayName: "Notion",
  version: "0.1.0",
  description: "Notion",
  origin: "local:notion",
  permissions: { mode: "inherit-profile" },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
  settings: [
    { id: "baseUrl", kind: "url", label: "API address", default: "https://api.notion.com" },
    { id: "limit", kind: "integer", label: "Search rows", min: 1, max: 20, default: 10 },
    { id: "notes", kind: "boolean", label: "Show notes", default: false },
    { id: "flavor", kind: "choice", label: "Flavor", choices: ["cloud", "self"], default: "cloud" },
  ],
};
const OLD = { destinations: [{ destinationId: "d" }], timeoutSeconds: 40, legacy: "kept" };

async function mount(
  onOpen: () => void = () => undefined,
  slots: readonly string[] = ["settings.section.plugins"],
) {
  const extensions = inMemoryExtensions({
    "/n": NOTION,
    "/plain": { ...NOTION, id: "plain", settings: [] },
  });
  for (const path of ["/n", "/plain"]) {
    const review = await extensions.review({ kind: "path", path });
    if (review.ok) await extensions.install(review.review.token);
  }
  const memory = inMemoryProfileEditor({
    profiles: [
      {
        id: "main",
        name: "Main",
        body: {
          packages: [{ origin: "local:notion", packageId: "notion", value: JSON.stringify(OLD) }],
        },
      },
    ],
    active: "main",
  });
  const editor = {
    ...memory,
    open: (id: string) => {
      onOpen();
      return memory.open(id);
    },
  };
  const m = await mountFeature(pluginSettingsFeature({ extensions, editor }), slots, {
    columns: 100,
    rows: 60,
  });
  unmount = () => m.view.unmount();
  await m.settle();
  return { ...m, extensions, editor };
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const press = async (m: Mounted, name: RegExp, role: typeof CHOICE_ROLE = "button") => {
  await m.view.user.press(m.view.getByRole(role, { name }));
  await m.settle();
};
const typeInto = async (m: Mounted, placeholder: RegExp, text: string) => {
  await m.view.user.press(m.view.getByRole("textbox", { name: placeholder }));
  await m.view.user.keyboard(text);
  await m.settle();
};
const savedOf = (m: Mounted) =>
  JSON.parse(m.editor.saved("main")?.packages[0]?.value ?? "null") as Record<string, unknown>;

describe("package settings form", () => {
  it("draws a form only for an installed, enabled package that declares settings", async () => {
    const m = await mount();
    const frame = m.view.frame();
    expect(frame).toContain("Notion settings");
    expect(frame).toContain("API address");
    expect(frame).toContain("Search rows");
    expect(frame).not.toContain("plain settings");
    await m.extensions.setEnabled("notion", false);
    await m.settle();
    expect(m.view.frame()).not.toContain("Notion settings");
  });

  it("saves the typed fields into the package's profile settings and keeps every other key", async () => {
    const m = await mount();
    await typeInto(m, /default 10/u, "15");
    await press(m, /^On$/u, CHOICE_ROLE);
    await press(m, /^self$/u, CHOICE_ROLE);
    await press(m, /Save settings/u);
    expect(m.view.frame()).toContain("Settings saved");
    expect(savedOf(m)).toEqual({ ...OLD, limit: 15, notes: true, flavor: "self" });
  });

  it("refuses a value outside the field's bounds before anything is saved", async () => {
    const m = await mount();
    await typeInto(m, /default 10/u, "99");
    await press(m, /Save settings/u);
    expect(m.view.frame()).toContain("Search rows: enter a whole number from 1 to 20");
    expect(savedOf(m)).toEqual(OLD);
  });

  it("removes a key when its field is saved blank, so the package default applies", async () => {
    const m = await mount();
    await typeInto(m, /default 10/u, "15");
    await press(m, /Save settings/u);
    await typeInto(m, /default 10/u, "{Backspace}{Backspace}");
    await press(m, /Save settings/u);
    expect(savedOf(m)).toEqual(OLD);
  });

  it("drops the section when the package is removed", async () => {
    const m = await mount();
    await m.extensions.remove("notion");
    await m.settle();
    expect(m.view.frame()).not.toContain("Notion settings");
  });

  it("redraws on a package change without reading the profile again, which would race a save", async () => {
    let opened = 0;
    const m = await mount(() => (opened += 1));
    expect(opened).toBe(1);
    await m.extensions.setEnabled("plain", false);
    await m.settle();
    expect(opened).toBe(1);
  });

  it("leaves the profile alone while its section is not shown, so a form saving settings is not superseded", async () => {
    let opened = 0;
    const m = await mount(() => (opened += 1), []);
    await m.extensions.setEnabled("notion", false);
    await m.extensions.setEnabled("notion", true);
    await m.settle();
    expect(opened).toBe(0);
  });
});
