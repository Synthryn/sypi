import { CHOICE_ROLE } from "../../../../helpers/sytui-version.ts";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { parsePluginSettings } from "../../../../../packages/protocol/src/schemas/plugin-settings.ts";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { inMemoryProfileEditor } from "../../../../../apps/sypi/src/runtime/profile-editor-memory.ts";
import { pluginSettingsFeature } from "../../../../../apps/sypi/src/features/plugin-settings/index.tsx";
import { mountFeature, cellAt } from "../testing.tsx";
import { mountSettings } from "../settings/harness.tsx";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { tabsOf } from "../../../../../apps/sypi/src/features/settings/model.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

/** The settings the plugin's own manifest declares, as the client receives them. */
function shipped(plugin: string) {
  const manifest = JSON.parse(
    readFileSync(
      new URL(`../../../../../plugins/${plugin}/sypi-plugin.json`, import.meta.url),
      "utf8",
    ),
  ) as {
    settings: unknown;
  };
  const fields = parsePluginSettings(manifest.settings);
  if (fields === undefined) throw new Error(`${plugin}: manifest settings do not parse`);
  return fields;
}

/** One installed package declaring its shipped settings, in a profile that has it on. */
async function installed(plugin: string, without: readonly string[]) {
  const details: ExtensionDetails = {
    id: plugin,
    name: plugin,
    displayName: plugin,
    version: "0.1.0",
    description: plugin,
    origin: `local:${plugin}`,
    permissions: { mode: "inherit-profile" },
    program: undefined,
    files: [],
    commands: [],
    tools: [],
    surfaces: { statusSegments: [], actions: [] },
    settings: shipped(plugin).filter((f) => !without.includes(f.id)),
  };
  const extensions = inMemoryExtensions({ "/p": details });
  const review = await extensions.review({ kind: "path", path: "/p" });
  if (review.ok) await extensions.install(review.review.token);
  const editor = inMemoryProfileEditor({
    profiles: [
      {
        id: "main",
        name: "Main",
        body: { packages: [{ origin: `local:${plugin}`, packageId: plugin, value: "{}" }] },
      },
    ],
    active: "main",
  });
  return { details, feature: pluginSettingsFeature({ extensions, editor }), editor };
}

/** `without`: older fields that would share a button or placeholder with the one under test. */
async function mount(plugin: string, columns: number, without: readonly string[] = []) {
  const { details, feature, editor } = await installed(plugin, without);
  const m = await mountFeature(feature, ["settings.section.plugins"], {
    columns,
    rows: 120,
  });
  unmount = () => m.view.unmount();
  await m.settle();
  const press = async (name: RegExp, role: typeof CHOICE_ROLE = "button") => {
    await m.view.user.press(m.view.getByRole(role, { name }));
    await m.settle();
  };
  const type = async (name: RegExp, text: string) => {
    await m.view.user.press(m.view.getByRole("textbox", { name }));
    await m.view.user.keyboard(text);
    await m.settle();
  };
  /** The cell of `text` in the field headed `label`: below its label and above the next field's. */
  const within = (label: string, text: string) => {
    const lines = m.view.frame().split("\n");
    // The heading is the label alone on its row: an empty text field below repeats it as its placeholder.
    const headed = (words: string) => lines.findIndex((line) => line.trim() === words);
    const start = headed(label);
    if (start < 0) throw new Error(`${label} is not on screen`);
    const fields = details.settings ?? [];
    const next = fields[fields.findIndex((f) => f.label === label) + 1];
    const found = next === undefined ? -1 : headed(next.label);
    const end = found < 0 ? lines.length : found;
    for (let row = start + 1; row < end; row += 1) {
      const column = lines[row]?.indexOf(text) ?? -1;
      if (column >= 0) return { row, column };
    }
    throw new Error(`no "${text}" in the ${label} field`);
  };
  const pressIn = async (label: string, text: string) => {
    await m.view.user.pointer({ ...within(label, text), action: "click" });
    await m.settle();
  };
  const typeIn = async (label: string, placeholder: string, text: string) => {
    await pressIn(label, placeholder);
    await m.view.user.keyboard(text);
    await m.settle();
  };
  const saved = () =>
    JSON.parse(editor.saved("main")?.packages[0]?.value ?? "null") as Record<string, unknown>;
  return { m, press, type, pressIn, typeIn, saved, fields: details.settings ?? [] };
}

describe.each([45, 100])("settings the shipped plugins declare, at %i columns", (columns) => {
  it.each(["plan", "advisor", "memory", "stream-rules", "git"])(
    "%s shows every declared field with its label",
    async (plugin) => {
      const { details, feature } = await installed(plugin, []);
      const fields = details.settings ?? [];
      const m = await mountSettings({}, [feature], { columns, rows: 120 });
      await m.open();
      await m.keys("{Tab}".repeat(tabsOf(SETTINGS.definitions).indexOf("Plugins")));
      // What a person sees scrolling the Plugins tab down to the form's Save button.
      let seen = m.frame();
      const save = () => m.view.getByRole("button", { name: /Save settings/u });
      // The wheel over the middle of the page, where the tab's content is.
      const middle = cellAt(columns >> 1, 60);
      for (let notch = 0; save().row === null && notch < 40; notch += 1) {
        await m.view.user.scroll(middle, 5);
        await m.settle();
        seen += `\n${m.frame()}`;
      }
      expect(save().row).not.toBeNull();
      const words = seen.replace(/\s+/gu, " ");
      expect(fields.length).toBeGreaterThan(0);
      for (const field of fields) expect(words).toContain(field.label.split(" ")[0]);
    },
  );
});

describe("editing the shipped plugin settings", () => {
  it("plan: a toggle and a blank-able folder are saved, and blank removes the folder again", async () => {
    const { press, pressIn, type, saved } = await mount("plan", 100);
    await pressIn("Save plans to a file", "On");
    await type(/Folder for saved plans/u, "notes/plans");
    await press(/Save settings/u);
    expect(saved()).toMatchObject({ autosave: true, autosaveDir: "notes/plans" });
    await type(/Folder for saved plans/u, "{Backspace}".repeat(11));
    await press(/Save settings/u);
    expect(saved()).not.toHaveProperty("autosaveDir");
  });

  it("advisor: the cadence choice and the bounded integers are saved; out of range is refused", async () => {
    const { m, press, typeIn, type, saved } = await mount("advisor", 100);
    await press(/^every-n-turns$/u, CHOICE_ROLE);
    await typeIn("Turns between consults", "default 3", "5");
    await press(/Save settings/u);
    expect(saved()).toMatchObject({ cadence: "every-n-turns", everyN: 5 });
    await type(/^default 1$/u, "9");
    await press(/Save settings/u);
    expect(m.view.frame()).toContain("Reminders per request: enter a whole number from 1 to 5");
    expect(saved()).not.toHaveProperty("maxNotes");
  });

  it("memory: automatic notes and their cap are saved", async () => {
    const { press, type, saved } = await mount("memory", 100);
    await type(/^default 20$/u, "7");
    await press(/Save settings/u);
    expect(saved()).toEqual({ autoRetainMax: 7 });
  });

  it("stream-rules: the judge time limit stops at the host's cut-off", async () => {
    const { m, type, press, saved } = await mount("stream-rules", 100);
    await type(/^default 3$/u, "5");
    await press(/Save settings/u);
    expect(m.view.frame()).toContain("whole number from 1 to 4");
    await type(/^default 3$/u, "{Backspace}4");
    await press(/Save settings/u);
    expect(saved()).toEqual({ judgeSeconds: 4 });
  });

  it("git: the map-reduce size is saved", async () => {
    const { press, type, saved, fields } = await mount("git", 100, ["commitDiffChars"]);
    const size = fields.find((f) => f.id === "commitMapReduceChars");
    expect(size?.kind).toBe("integer");
    await type(new RegExp(`^default ${size?.default}$`, "u"), "12000");
    await press(/Save settings/u);
    expect(saved()).toMatchObject({ commitMapReduceChars: 12000 });
  });

  it("github: the git program is saved", async () => {
    const { press, type, saved } = await mount("github", 100);
    await type(/^default git$/u, "/opt/git");
    await press(/Save settings/u);
    expect(saved()).toMatchObject({ gitCommand: "/opt/git" });
  });

  it("memory: summarizing sessions and its cap are saved; out of range is refused", async () => {
    const { m, press, type, saved } = await mount("memory", 100, ["autoLearn", "autoRetain"]);
    await type(/^default 3$/u, "9");
    await press(/Save settings/u);
    expect(m.view.frame().replace(/\s+/gu, " ")).toContain("from 1 to 8");
    expect(saved()).not.toHaveProperty("autoSummarizeMax");
    await type(/^default 3$/u, "{Backspace}4");
    await press(/Save settings/u);
    expect(saved()).toMatchObject({ autoSummarizeMax: 4 });
  });
});
