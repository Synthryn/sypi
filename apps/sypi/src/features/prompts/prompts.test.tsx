import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { composerFeature } from "../composer/index.ts";
import { selectDraft } from "../../state/selectors.ts";
import { testConfig } from "../../testing/settings.ts";
import type { Feature } from "../feature.ts";
import { mountFeature } from "../testing.tsx";
import { createPromptsFeature, PROMPTS_OPEN } from "./index.tsx";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
});

const REVIEW = "---\ndescription: Review a file\n---\nReview $1 for $2 issues.\n";

/** Prompts and composer over a throwaway global and project prompts folder. */
async function mountPrompts(settings: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), "sypi-prompts-"));
  const global = join(root, "home");
  const project = join(root, "project");
  mkdirSync(global);
  mkdirSync(project);
  writeFileSync(join(global, "review.md"), REVIEW);
  writeFileSync(join(global, "hello.md"), "Say hello.\n");
  writeFileSync(join(project, "hello.md"), "Say hello to the project.\n");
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
    settings: {
      prompts: { directory: global, projectDirectory: project, ...settings },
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
  return { ...m, global, opened, draft, keys, frame: () => m.view.frame() };
}

describe("prompt templates", () => {
  it("puts a template in the composer with its arguments filled in", async () => {
    const m = await mountPrompts();
    await m.keys("/prompts review src/app.ts security{Enter}");
    expect(m.draft()).toBe("Review src/app.ts for security issues.");
    expect(m.frame()).toContain("Review src/app.ts for security issues.");
  });

  it("prefers the project's template and appends arguments to one without placeholders", async () => {
    const m = await mountPrompts();
    await m.actions.run(PROMPTS_OPEN, 'hello "and goodbye"');
    expect(m.draft()).toBe("Say hello to the project.\n\nand goodbye");
  });

  it("lists templates and asks for arguments of the one chosen", async () => {
    const m = await mountPrompts();
    await m.actions.run(PROMPTS_OPEN);
    await m.settle();
    expect(m.frame()).toContain("Review a file");
    await m.keys("review{Enter}");
    expect(m.draft()).toBe("/prompts review ");
  });

  it("refuses an unknown name and creates a new template file to open", async () => {
    const m = await mountPrompts();
    const missing = await m.actions.run(PROMPTS_OPEN, "nope");
    expect(missing).toEqual({ ok: false, reason: "No prompt template named nope" });
    const traversal = await m.actions.run(PROMPTS_OPEN, "new ../escape");
    expect(traversal.ok).toBe(false);
    expect(existsSync(join(m.global, "..", "escape.md"))).toBe(false);
    await m.actions.run(PROMPTS_OPEN, "new standup");
    const path = join(m.global, "standup.md");
    expect(readFileSync(path, "utf8")).toContain("$ARGUMENTS");
    expect(m.opened).toEqual([path]);
  });

  it("is absent while the plugin is turned off and follows its labels", async () => {
    const m = await mountPrompts({ enabled: false });
    expect(m.actions.get(PROMPTS_OPEN)).toBeUndefined();
    m.config.set(
      testConfig({
        prompts: { enabled: true, directory: m.global, notFound: "nothing called {name}" },
      }),
    );
    const result = await m.actions.run(PROMPTS_OPEN, "nope");
    expect(result).toEqual({ ok: false, reason: "nothing called nope" });
  });
});
