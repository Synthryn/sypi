import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { createEffortOnce } from "../../../../../apps/sypi/src/features/effort/once.ts";
import {
  ConsentSheet,
  createConsent,
} from "../../../../../apps/sypi/src/features/prompts/consent.tsx";
import { createPromptsFeature } from "../../../../../apps/sypi/src/features/prompts/index.tsx";
import { parseTemplate } from "../../../../../apps/sypi/src/features/prompts/templates.ts";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { ModelEntry, ModelsSource } from "../../../../../apps/sypi/src/runtime/models.ts";
import type { ClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { mountFeature } from "../testing.tsx";
import { mountKit } from "../../ui/testing.tsx";
import { mountPrompts } from "./rig.ts";
import { eventually } from "../../../../helpers/eventually.ts";

const entry = (key: string, efforts: string[]): ModelEntry => ({
  key,
  credentialId: `c-${key}`,
  provider: "acme",
  providerLabel: "Acme",
  billing: "API billing",
  model: `id-${key}`,
  name: `Model ${key}`,
  contextWindow: null,
  maxOutputTokens: null,
  tools: null,
  vision: null,
  efforts,
  thinking: [],
  pricing: null,
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
});

/** Prompts over throwaway folders and a runtime whose shell prints `ran:<command>` and whose models are k1 and k2. */
async function mount(files: { global?: Record<string, string>; project?: Record<string, string> }) {
  const root = mkdtempSync(join(tmpdir(), "sypi-prompt-run-"));
  const folders = { global: join(root, "home"), project: join(root, "project") };
  for (const [scope, dir] of Object.entries(folders)) {
    mkdirSync(dir);
    for (const [name, text] of Object.entries(files[scope as "global" | "project"] ?? {}))
      writeFileSync(join(dir, `${name}.md`), text);
  }
  const ran: string[] = [];
  const selected: string[] = [];
  let current = "k1";
  let shown: ClientStore | undefined;
  const models = {
    current: () => Promise.resolve(current),
    models: () =>
      Promise.resolve({
        ok: true as const,
        models: [entry("k1", ["low", "high"]), entry("k2", ["low", "high"])],
        current,
        failures: [],
      }),
    refs: (e: ModelEntry) =>
      Promise.resolve({ ok: true as const, credential: e.credentialId, model: e.model }),
    controls: () => Promise.resolve(undefined),
    select: (e: ModelEntry, controls: { effort?: string } | undefined) => {
      current = e.key;
      selected.push(`${e.key}${controls?.effort === undefined ? "" : `:${controls.effort}`}`);
      return Promise.resolve({ ok: true as const });
    },
  } as unknown as ModelsSource;
  const once = createEffortOnce();
  const control = {
    shell(command: string) {
      ran.push(command);
      const id = `${ran.length}`;
      const sessionId = "s1";
      const base = { sessionId, messageId: `shell-${id}`, toolCallId: `shell-${id}` };
      shown?.push(
        {
          type: "message.started",
          sessionId,
          seq: 1000 + ran.length * 10,
          messageId: base.messageId,
          role: "assistant",
        },
        {
          type: "toolcall.started",
          ...base,
          seq: 1001 + ran.length * 10,
          name: "shell",
          input: command,
        },
        {
          type: "toolcall.output",
          sessionId,
          seq: 1002 + ran.length * 10,
          toolCallId: base.toolCallId,
          text: `ran:${command}\n`,
        },
        {
          type: "toolcall.finished",
          sessionId,
          seq: 1003 + ran.length * 10,
          toolCallId: base.toolCallId,
          ok: true,
        },
      );
      return Promise.resolve({ ok: true as const, shellId: id });
    },
  } as unknown as RuntimeControl;
  const feature = createPromptsFeature({ runtime: () => ({ control, models, once }) });
  const m = await mountFeature(feature, ["palette"], {
    rows: 40,
    settings: {
      prompts: { directory: folders.global, projectDirectory: folders.project },
      ui: { motionScale: 0 },
    },
  });
  shown = m.client;
  m.client.switchSession("s1");
  await m.settle();
  cleanups.push(async () => {
    await m.view.unmount();
    rmSync(root, { recursive: true, force: true });
  });
  await eventually(() => expect(m.actions.list().length).toBeGreaterThan(0));
  const loaded = (name: string) =>
    eventually(() => expect(m.actions.get(`prompts.use.${name}`)).toBeDefined());
  const draft = (): string => selectDraft(m.client.get(), "s1");
  return { ...m, ran, selected, once, loaded, draft, current: () => current };
}

describe("prompt model and effort", () => {
  it("reads model and effort from the front matter", () => {
    expect(parseTemplate("---\nmodel: k2\neffort: high\n---\nHi\n")).toMatchObject({
      model: "k2",
      effort: "high",
    });
  });

  it("puts the next prompt on its model and effort, and back after that prompt is sent", async () => {
    const m = await mount({ global: { deep: "---\nmodel: k2\neffort: high\n---\nThink.\n" } });
    await m.loaded("deep");
    expect(await m.actions.run("prompts.use.deep", "")).toMatchObject({ ok: true });
    expect(m.current()).toBe("k2");
    expect(m.selected).toEqual(["k2:high"]);
    expect(m.draft()).toBe("Think.");
    await m.once.restore();
    expect(m.current()).toBe("k1");
  });

  it("refuses an unknown model clearly and switches nothing", async () => {
    const m = await mount({ global: { bad: "---\nmodel: nonesuch\n---\nHi\n" } });
    await m.loaded("bad");
    const result = await m.actions.run("prompts.use.bad", "");
    expect(result).toMatchObject({ ok: false });
    expect(result).toMatchObject({ reason: 'no model matches "nonesuch"' });
    expect(m.selected).toEqual([]);
    expect(m.draft()).toBe("");
  });
});

describe("prompt commands", () => {
  it("runs a user prompt's commands without asking and puts their output in the text", async () => {
    const m = await mount({ global: { diff: "Review:\n!`git diff --stat`\nthanks $1\n" } });
    await m.loaded("diff");
    expect(await m.actions.run("prompts.use.diff", "bob")).toMatchObject({ ok: true });
    expect(m.ran).toEqual(["git diff --stat"]);
    expect(m.draft()).toBe("Review:\nran:git diff --stat\nthanks bob");
  });

  it("asks before a project prompt's command, showing it, and runs nothing when refused", async () => {
    const m = await mount({ project: { build: "Out: !`make all`\n" } });
    await m.loaded("build");
    const pending = m.actions.run("prompts.use.build", "");
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("make all");
    });
    await m.view.user.press(m.view.getByRole("button", { name: "Cancel" }));
    expect(await pending).toMatchObject({
      ok: false,
      reason: 'the commands in "build" were not allowed',
    });
    expect(m.ran).toEqual([]);
    expect(m.draft()).toBe("");
  });

  it("says what a session without a runtime cannot do for a prompt", async () => {
    const m = await mountPrompts({}, {}, ({ global }) =>
      writeFileSync(join(global, "diff.md"), "!`git diff`\n"),
    );
    await eventually(() => expect(m.actions.get("prompts.use.diff")).toBeDefined());
    expect(await m.actions.run("prompts.use.diff", "")).toMatchObject({
      ok: false,
      reason: "this session cannot run that prompt's commands or switch its model",
    });
  });

  it("runs a project prompt's command once the person allows it", async () => {
    const m = await mount({ project: { build: "Out: !`make all`\n" } });
    await m.loaded("build");
    const pending = m.actions.run("prompts.use.build", "");
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).toContain("make all");
    });
    await m.view.user.press(m.view.getByRole("button", { name: "Run" }));
    expect(await pending).toMatchObject({ ok: true });
    expect(m.ran).toEqual(["make all"]);
    expect(m.draft()).toBe("Out: ran:make all");
  });

  it("never reads a command's output as an argument placeholder", async () => {
    const m = await mount({ global: { cost: "!`price` $1\n" } });
    await m.loaded("cost");
    await m.actions.run("prompts.use.cost", "x");
    expect(m.draft()).toBe("ran:price x");
  });
});

it("writes out hidden characters in what a project prompt asks to run", async () => {
  const consent = createConsent();
  const answer = consent.ask("bui\u202Eld", ["make\u200B all"]);
  const t = await mountKit(
    createElement(ConsentSheet, { consent }),
    {},
    { columns: 100, rows: 30 },
  );
  try {
    expect(t.view.frame()).toContain("$ make\u27E8U+200B\u27E9 all");
    expect(t.view.frame()).toContain('prompt "bui\u27E8U+202E\u27E9ld" runs');
    await t.view.user.press(t.view.getByRole("button", { name: "Cancel" }));
    expect(await answer).toBe(false);
  } finally {
    await t.view.unmount();
  }
});
