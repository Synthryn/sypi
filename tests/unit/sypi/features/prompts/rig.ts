import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect } from "vitest";
import { composerFeature } from "../../../../../apps/sypi/src/features/composer/index.ts";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { createPromptsFeature } from "../../../../../apps/sypi/src/features/prompts/index.tsx";
import { eventually } from "../../../../helpers/eventually.ts";
import { mountFeature } from "../testing.tsx";

export const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
});

export const REVIEW =
  "---\ndescription: Review a file\narguments: <file> [focus]\n---\nReview $1 for $2 issues.\n";

/** Prompts and composer over a throwaway global and project prompts folder. */
export async function mountPrompts(
  settings: Record<string, unknown> = {},
  size: { columns?: number; rows?: number } = {},
  /** Adds files before the prompts are first read, for a test that is not about following changes. */
  add: (folders: { global: string; project: string }) => void = () => undefined,
) {
  const root = mkdtempSync(join(tmpdir(), "sypi-prompts-"));
  const global = join(root, "home");
  const project = join(root, "project");
  for (const folder of [global, project]) mkdirSync(folder);
  writeFileSync(join(global, "review.md"), REVIEW);
  writeFileSync(join(global, "hello.md"), "Say hello.\n");
  writeFileSync(join(project, "hello.md"), "Say hello to the project.\n");
  add({ global, project });
  const opened: string[] = [];
  const prompts = createPromptsFeature({ open: (path) => opened.push(path) });
  const both: Feature = {
    id: "prompts-and-composer",
    install(context) {
      const undo = [composerFeature.install(context), prompts.install(context)];
      return () => {
        for (const step of undo.toReversed()) step();
      };
    },
  };
  const m = await mountFeature(both, ["palette", "composer"], {
    // The sheet scrolls inside the window, so its buttons need room to be in view.
    rows: 40,
    ...size,
    settings: {
      prompts: { directory: global, projectDirectory: project, ...settings },
      ui: { motionScale: 0 }, // a sheet still sliding in moves the buttons a press aims at
    },
  });
  m.client.switchSession("s1");
  await m.settle();
  cleanups.push(async () => {
    await m.view.unmount();
    rmSync(root, { recursive: true, force: true });
  });
  const draft = (): string => selectDraft(m.client.get(), "s1");
  const keys = async (text: string): Promise<void> => {
    await m.view.user.keyboard(text);
    await m.settle();
  };
  const press = async (name: string): Promise<void> => {
    await m.settle();
    await m.view.user.press(m.view.getByRole("button", { name }));
    await m.settle();
  };
  /** The saved prompts are read just after the first frame. */
  const loaded = (id: string) => eventually(() => expect(m.actions.get(id)).toBeDefined());
  return { ...m, global, project, opened, draft, keys, press, loaded, frame: () => m.view.frame() };
}
