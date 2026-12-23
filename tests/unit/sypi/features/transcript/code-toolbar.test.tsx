import { afterEach, describe, expect, it } from "vitest";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { mountMenu, unmountMenu } from "../context-menu/harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

afterEach(unmountMenu);

type Mounted = Awaited<ReturnType<typeof mountMenu>>;
type Settings = Record<string, Record<string, unknown>>;

const SHELL = "Try this command from the project root:\n\n```sh\n$ pnpm test\n$ pnpm lint\n```";
const NAMED = "Change it:\n\n```ts path=src/a.ts\nexport const a = 2;\n```";
const ABOVE = "Edit `src/b.ts`:\n\n```ts\nexport const b = 1;\n```";

async function mount(text: string, settings: Settings = {}): Promise<Mounted> {
  const m = await mountMenu({ settings });
  m.say("assistant-1", "assistant", text);
  await m.settle();
  return m;
}

const hover = async (m: Mounted, text: string): Promise<void> => {
  await m.view.user.hover(m.view.getByText(text, { exact: false }));
  await m.settle();
};

const press = async (m: Mounted, name: string): Promise<void> => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};

const has = (m: Mounted, name: string): boolean => m.view.queryByRole("button", { name }) !== null;

const draft = (m: Mounted): string => selectDraft(m.client.get(), "s1");

describe("code block toolbar", () => {
  it("shows while the pointer is over the block and hides again", async () => {
    const m = await mount(SHELL);
    expect(has(m, "Run")).toBe(false);
    await hover(m, "lint");
    expect(has(m, "Run")).toBe(true);
    await hover(m, "project root:");
    expect(has(m, "Run")).toBe(false);
  });

  it("opens from the keyboard by default, with no pointer", async () => {
    const m = await mount(SHELL);
    expect(has(m, "Run")).toBe(false);
    // The message bubble holds the block, so it takes the first stop and the block the next.
    for (let stops = 0; stops < 4 && !has(m, "Run"); stops += 1) {
      await m.view.user.keyboard("{Tab}");
      await m.settle();
    }
    expect(has(m, "Run")).toBe(true);
  });

  it("follows the show setting: always, off, and which buttons", async () => {
    const always = await mount(SHELL, { copy: { toolbar: "always" } });
    expect(has(always, "Run")).toBe(true);
    await unmountMenu();
    const off = await mount(SHELL, { copy: { toolbar: "off" } });
    await hover(off, "lint");
    expect(has(off, "Run")).toBe(false);
    await unmountMenu();
    const some = await mount(SHELL, {
      copy: { toolbar: "always", toolbarItems: "code.run,code.copy" },
    });
    expect(has(some, "Save")).toBe(false);
    expect(some.view.frame()).toMatch(/Run\s+Copy/u);
  });

  it("copies exactly the block, and a label setting renames or removes the button", async () => {
    const m = await mount(SHELL, { copy: { toolbar: "always", code: "yank {language} #{n}" } });
    await press(m, "yank sh #1");
    expect(m.copied).toEqual(["$ pnpm test\n$ pnpm lint"]);
    await unmountMenu();
    const hidden = await mount(SHELL, { copy: { toolbar: "always", code: "" } });
    expect(has(hidden, "Copy")).toBe(false);
    expect(has(hidden, "Run")).toBe(true);
  });

  it("offers Run only on shell blocks and puts the command, without prompts, in the prompt", async () => {
    const m = await mount(`${SHELL}\n\n${NAMED}`, { copy: { toolbar: "always" } });
    expect(m.view.frame().match(/\bRun\b/gu)).toHaveLength(1);
    await press(m, "Run");
    expect(draft(m)).toBe("!pnpm test\npnpm lint");
    expect(m.calls["composer.shell"]).toBeUndefined();
  });

  it("refuses to overwrite a prompt that already holds text", async () => {
    const m = await mount(SHELL, { copy: { toolbar: "always" } });
    m.client.setDraft("s1", "half a thought");
    await press(m, "Run");
    expect(draft(m)).toBe("half a thought");
    m.client.flush();
    await m.settle();
    expect(m.view.frame()).toContain("The prompt already holds text");
  });

  it("runs at once through the shell action when the run mode says so", async () => {
    const m = await mount(SHELL, { copy: { toolbar: "always", runMode: "run" } });
    m.client.setDraft("s1", "keep me");
    await press(m, "Run");
    expect(m.calls["composer.shell"]).toEqual(["pnpm test\npnpm lint"]);
    expect(draft(m)).toBe("keep me");
  });

  it("uses the shell prefix setting and honours a list without the language", async () => {
    const prefixed = await mount(SHELL, {
      copy: { toolbar: "always" },
      composer: { shellPrefix: "%" },
    });
    await press(prefixed, "Run");
    expect(draft(prefixed)).toMatch(/^%pnpm test/u);
    await unmountMenu();
    const none = await mount(SHELL, { copy: { toolbar: "always", shellLanguages: "zsh" } });
    expect(has(none, "Run")).toBe(false);
  });

  it("offers Apply for a block naming its file in the fence or the line above, and drafts an instruction", async () => {
    const both = await mount(`${NAMED}\n\n${ABOVE}`, { copy: { toolbar: "always" } });
    expect(both.view.frame().match(/\bApply\b/gu)).toHaveLength(2);
    await unmountMenu();
    const m = await mount(ABOVE, { copy: { toolbar: "always" } });
    await press(m, "Apply");
    expect(draft(m)).toBe("Apply this change to src/b.ts:\n\n```ts\nexport const b = 1;\n```");
    expect(m.calls["session.send"]).toBeUndefined();
  });

  it("words the Apply instruction from a setting and gives blocks without a file no Apply", async () => {
    const m = await mount(NAMED, {
      copy: { toolbar: "always", applyPrompt: "Please patch {path} with:\n{code}" },
    });
    await press(m, "Apply");
    expect(draft(m)).toBe("Please patch src/a.ts with:\nexport const a = 2;");
    await unmountMenu();
    const plain = await mount("```ts\nconst x = 1;\n```", { copy: { toolbar: "always" } });
    expect(has(plain, "Apply")).toBe(false);
  });

  it("never takes a path outside the workspace from a fence", async () => {
    const m = await mount("```ts path=../../etc/passwd\nx\n```", { copy: { toolbar: "always" } });
    expect(has(m, "Apply")).toBe(false);
  });

  it("opens the block in the editor pane and the save sheet for Save", async () => {
    const m = await mount(NAMED, { copy: { toolbar: "always" } });
    await press(m, "Open");
    // The block is written to a scratch file first: real I/O that outlasts the press.
    await eventually(() => expect(m.calls["panes.nvim.open"]).toHaveLength(1));
    expect(m.calls["panes.nvim.open"]?.[0]).toMatch(/\.ts$/u);
    await press(m, "Save");
    expect(m.view.frame()).toContain("Save code block");
  });

  it("reserves a row while hidden unless the setting is off", async () => {
    const rows = async (settings: Settings): Promise<number> => {
      const m = await mount(SHELL, settings);
      const lines = m.view.frame().split("\n");
      const at = lines.findIndex((line) => line.includes("pnpm test"));
      const start = lines.findIndex((line) => line.includes("project root:"));
      await unmountMenu();
      return at - start;
    };
    const bare = { showLanguage: false };
    expect(await rows({ copy: { ...bare, toolbarReserveRow: true } })).toBe(
      (await rows({ copy: { ...bare, toolbarReserveRow: false } })) + 1,
    );
  });
});
