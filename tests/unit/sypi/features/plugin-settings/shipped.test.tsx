import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { parsePluginSettings } from "../../../../../packages/protocol/src/schemas/plugin-settings.ts";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { inMemoryProfileEditor } from "../../../../../apps/sypi/src/runtime/profile-editor-memory.ts";
import { pluginSettingsFeature } from "../../../../../apps/sypi/src/features/plugin-settings/index.tsx";
import { mountFeature } from "../testing.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

/** The settings the plugin's own manifest declares, as the client receives them. */
function shipped(plugin: string) {
  const manifest = JSON.parse(readFileSync(`plugins/${plugin}/sypi-plugin.json`, "utf8")) as {
    settings: unknown;
  };
  const fields = parsePluginSettings(manifest.settings);
  if (fields === undefined) throw new Error(`${plugin}: manifest settings do not parse`);
  return fields;
}

/** `without`: older fields that would share a button or placeholder with the one under test. */
async function mount(plugin: string, columns: number, without: readonly string[] = []) {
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
  const m = await mountFeature(
    pluginSettingsFeature({ extensions, editor }),
    ["settings.section.plugins"],
    {
      columns,
      rows: 120,
    },
  );
  unmount = () => m.view.unmount();
  await m.settle();
  const press = async (name: RegExp) => {
    await m.view.user.press(m.view.getByRole("button", { name }));
    await m.settle();
  };
  const type = async (name: RegExp, text: string) => {
    await m.view.user.press(m.view.getByRole("textbox", { name }));
    await m.view.user.keyboard(text);
    await m.settle();
  };
  const saved = () =>
    JSON.parse(editor.saved("main")?.packages[0]?.value ?? "null") as Record<string, unknown>;
  return { m, press, type, saved, fields: details.settings ?? [] };
}

describe.each([45, 100])("settings the shipped plugins declare, at %i columns", (columns) => {
  it.each(["plan", "advisor", "memory", "stream-rules", "git"])(
    "%s shows every declared field with its label",
    async (plugin) => {
      const { m, fields } = await mount(plugin, columns);
      const frame = m.view.frame().replace(/\s+/gu, " ");
      for (const field of fields) expect(frame).toContain(field.label.split(" ")[0]);
      expect(m.view.getByRole("button", { name: /Save settings/u })).toBeDefined();
    },
  );
});

describe("editing the shipped plugin settings", () => {
  it("plan: a toggle and a blank-able folder are saved, and blank removes the folder again", async () => {
    const { press, type, saved } = await mount("plan", 100, ["startInPlanMode"]);
    await press(/^On$/u);
    await type(/Folder for saved plans/u, "notes/plans");
    await press(/Save settings/u);
    expect(saved()).toMatchObject({ autosave: true, autosaveDir: "notes/plans" });
    await type(/Folder for saved plans/u, "{Backspace}".repeat(11));
    await press(/Save settings/u);
    expect(saved()).not.toHaveProperty("autosaveDir");
  });

  it("advisor: the cadence choice and the bounded integers are saved; out of range is refused", async () => {
    const { m, press, type, saved } = await mount("advisor", 100);
    await press(/^every-n-turns$/u);
    await type(/^default 3$/u, "5");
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
});

describe("settings added by the latest plugin versions", () => {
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
