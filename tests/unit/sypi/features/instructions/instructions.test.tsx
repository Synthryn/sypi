import { mkdtempSync, rmSync, watch, writeFileSync } from "node:fs";
import { eventually } from "../../../../helpers/eventually.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  InstructionPreview,
  InstructionPreviewControl,
} from "../../../../../apps/sypi/src/runtime/instructions.ts";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { mountFeature } from "../testing.tsx";
import { deferred } from "../usage/saved-harness.tsx";
import { INSTRUCTIONS_PREVIEW } from "../../../../../apps/sypi/src/features/instructions/ids.ts";
import { instructionsFeature } from "../../../../../apps/sypi/src/features/instructions/index.tsx";

const wait = (): Promise<unknown> => new Promise((resolve) => setImmediate(resolve));

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
  vi.useRealTimers();
});

const ready = (
  text: string,
  extra: Partial<Extract<InstructionPreview, { status: "ready" }>> = {},
): InstructionPreview => ({
  status: "ready",
  text,
  settingsRevision: 4,
  skillCount: 2,
  sources: [{ kind: "profile-instructions", id: "snap-1" }],
  revisions: [{ profileId: "profile-a", status: "available", revision: "r9" }],
  ...extra,
});

async function mountPreview(
  preview: InstructionPreviewControl | undefined,
  options: { readonly columns?: number; readonly shellRows?: boolean } = {},
) {
  const send = vi.fn<() => void>();
  const control = { instructionPreview: preview, send } as unknown as RuntimeControl;
  const m = await mountFeature(
    instructionsFeature({ control, admin: {} as never }),
    ["transcript", "composer"],
    {
      columns: options.columns ?? 100,
      shellRows: options.shellRows ?? false,
      before: ({ slots }) => {
        slots.declare("transcript", () => <span>TRANSCRIPT</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
      },
    },
  );
  unmounts.push(() => m.view.unmount());
  const open = async (): Promise<void> => {
    void m.actions.run(INSTRUCTIONS_PREVIEW);
    await wait();
    await m.settle();
  };
  const keys = async (text: string): Promise<void> => {
    await m.view.user.keyboard(text);
    await wait();
    await m.settle();
  };
  const frame = (): string => m.view.frame();
  const flat = (): string => frame().replaceAll(/\s+/gu, " ");
  return { ...m, open, keys, frame, flat, send };
}

describe("instruction preview", () => {
  it("scrolls to the last line between the shell header and status line", async () => {
    const text = Array.from({ length: 60 }, (_, at) => `rule ${at + 1}`).join("\n");
    const m = await mountPreview(() => Promise.resolve(ready(text)), { shellRows: true });
    await m.open();
    await m.keys("{PageDown}{PageDown}{PageDown}{PageDown}{PageDown}");
    expect(m.frame()).toContain("rule 60");
    expect(m.frame()).toMatch(/Esc\s+close/u);
  });

  it("reads when opened, says what it is and admits nothing", async () => {
    const reads = vi.fn<() => Promise<InstructionPreview>>(() =>
      Promise.resolve(ready("Be careful.\nUse tests.")),
    );
    const m = await mountPreview(reads);
    expect(reads).not.toHaveBeenCalled();
    await m.open();
    expect(reads).toHaveBeenCalledTimes(1);
    expect(m.frame()).not.toContain("TRANSCRIPT");
    expect(m.frame()).toContain("Be careful.");
    expect(m.frame()).toContain("Use tests.");
    expect(m.frame()).toContain("PgUp/PgDn page");
    expect(m.flat()).toContain("not an admitted task or a future request");
    expect(m.flat()).toContain("Settings revision 4 · 2 skills");
    expect(m.flat()).toContain("sent and queued messages keep their captured instructions");
    expect(m.flat()).toContain("profile-instructions: snap-1");
    expect(m.flat()).toContain("profile-a: available r9");
    expect(m.send).not.toHaveBeenCalled();
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TRANSCRIPT");
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("refreshes on its key and shows the newer text", async () => {
    let text = "first";
    const m = await mountPreview(() => Promise.resolve(ready(text)));
    await m.open();
    text = "second";
    await m.keys("r");
    expect(m.frame()).toContain("second");
    expect(m.frame()).not.toContain("first");
  });

  it("says unavailable, refused or unsupported without showing a stale preview", async () => {
    let answer: () => Promise<InstructionPreview> = () => Promise.resolve(ready("OLD TEXT"));
    const m = await mountPreview(() => answer());
    await m.open();
    answer = () => Promise.resolve({ status: "unavailable" });
    await m.keys("r");
    expect(m.flat()).toContain("Instruction preview unavailable");
    expect(m.frame()).not.toContain("OLD TEXT");
    answer = () => Promise.reject(new Error("refused"));
    await m.keys("r");
    expect(m.flat()).toContain("Instruction preview refused or unavailable");
    const none = await mountPreview(undefined);
    await none.open();
    expect(none.flat()).toContain("This runtime cannot preview instructions");
  });

  it("previews the next profile after a switch and drops the previous profile's late answer", async () => {
    const first = deferred<InstructionPreview>();
    const asked: string[] = [];
    const m = await mountPreview(() => {
      asked.push(m.app.get().runtime?.profile ?? "");
      return asked.length === 1 ? first.promise : Promise.resolve(ready("NEXT PROFILE"));
    });
    await m.open();
    m.app.set((s) => ({ ...s, runtime: { profile: "Other", workspace: "/work/project" } }));
    await wait();
    await m.settle();
    expect(asked).toEqual(["Default", "Other"]);
    first.resolve(ready("OLD PROFILE"));
    await wait();
    await m.settle();
    expect(m.frame()).toContain("NEXT PROFILE");
    expect(m.frame()).not.toContain("OLD PROFILE");
  });

  it("closes when the runtime goes away and ignores what arrives later", async () => {
    const late = deferred<InstructionPreview>();
    const m = await mountPreview(() => late.promise);
    await m.open();
    m.app.set((s) => ({ ...s, runtime: undefined }));
    await m.settle();
    expect(m.frame()).toContain("TRANSCRIPT");
    late.resolve(ready("AFTER DISCONNECT"));
    await wait();
    await m.settle();
    expect(m.frame()).not.toContain("AFTER DISCONNECT");
  });

  it("drops an answer that arrives after Escape", async () => {
    const late = deferred<InstructionPreview>();
    const m = await mountPreview(() => late.promise);
    await m.open();
    expect(m.flat()).toContain("Reading the composed instructions");
    await m.keys("{Escape}");
    late.resolve(ready("AFTER CLOSE"));
    await wait();
    await m.settle();
    expect(m.frame()).toContain("TRANSCRIPT");
    expect(m.frame()).not.toContain("AFTER CLOSE");
  });

  it("wraps and scrolls a long preview within a narrow window", async () => {
    const text = Array.from(
      { length: 60 },
      (_, index) => `line ${index + 1} ${"x".repeat(50)}`,
    ).join("\n");
    const m = await mountPreview(() => Promise.resolve(ready(text)), { columns: 40 });
    await m.open();
    expect(m.frame()).toMatch(/line 1\b/u);
    expect(m.frame()).not.toMatch(/line 30\b/u);
    const widest = Math.max(
      ...m
        .frame()
        .split("\n")
        .map((row) => row.length),
    );
    expect(widest).toBeLessThanOrEqual(40);
    await m.keys("{ArrowDown}");
    expect(m.frame()).not.toMatch(/line 1\b/u);
    await m.keys("{PageDown}".repeat(40));
    expect(m.frame()).toMatch(/line 60\b/u);
    await m.keys("{PageUp}".repeat(40));
    expect(m.frame()).toMatch(/line 1\b/u);
  });

  it("shows each rule file as a source, with why one was cut or left out", async () => {
    const m = await mountPreview(() =>
      Promise.resolve(
        ready("Workspace rule files", {
          sources: [
            { kind: "profile-instructions", id: "snap-1" },
            { kind: "rule-file", id: "AGENTS.md" },
            { kind: "rule-file", id: ".clinerules/a.md (truncated at 32 KiB)" },
            { kind: "rule-file-skipped", id: "CLAUDE.md (same text as AGENTS.md)" },
          ],
        }),
      ),
    );
    await m.open();
    expect(m.flat()).toContain("rule-file: AGENTS.md");
    expect(m.flat()).toContain("rule-file: .clinerules/a.md (truncated at 32 KiB)");
    expect(m.flat()).toContain("rule-file-skipped: CLAUDE.md (same text as AGENTS.md)");
  });

  it("reads again when a rule file in the workspace changes, without polling", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "sypi-instructions-watch-"));
    try {
      let text = "before";
      const reads = vi.fn<() => Promise<InstructionPreview>>(() => Promise.resolve(ready(text)));
      const m = await mountPreview(reads);
      m.app.set((s) => ({ ...s, runtime: { profile: "main", workspace } }));
      // The debounce after a change, and any polling, run only when the test moves this clock.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
      await m.open();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reads).toHaveBeenCalledTimes(1);
      // Watches after the preview's own watcher, so an event seen here has already reached it.
      const seen = new Set<string>();
      const probe = watch(workspace, (_event, name) => void seen.add(String(name)));
      /** Writes a file, waits for its change to arrive, then lets the debounce run out. */
      const write = async (name: string, content: string): Promise<void> => {
        seen.delete(name);
        // Written again until seen: a watch that is still starting drops the event for good.
        await eventually(() => {
          writeFileSync(join(workspace, name), content);
          expect(seen).toContain(name);
        });
        await vi.advanceTimersByTimeAsync(1000);
        await m.settle();
      };
      try {
        text = "after";
        await write("CLAUDE.md", "changed");
        expect(reads).toHaveBeenCalledTimes(2);
        expect(m.frame()).toContain("after");
        // A late second event for CLAUDE.md is delivered before this one, and counted here.
        await write("first.txt", "x");
        const read = reads.mock.calls.length;
        await write("unrelated.txt", "x");
        expect(reads).toHaveBeenCalledTimes(read);
        await m.view.user.keyboard("{Escape}");
        await write("AGENTS.md", "closed");
        expect(reads).toHaveBeenCalledTimes(read);
      } finally {
        probe.close();
      }
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("follows its wording, keys and the sources setting", async () => {
    const reads = vi.fn<() => Promise<InstructionPreview>>(() => Promise.resolve(ready("body")));
    const m = await mountPreview(reads);
    m.config.set(
      testConfig({
        instructions: {
          title: "Next prompt",
          keyRefresh: "k",
          reading: "Composing",
          showSources: false,
          revision: "rev {revision}/{skills}",
        },
      }),
    );
    await m.settle();
    await m.open();
    expect(m.frame()).toContain("Next prompt");
    expect(m.frame()).toContain("rev 4/2");
    expect(m.frame()).not.toContain("profile-instructions: snap-1");
    await m.keys("r");
    expect(reads).toHaveBeenCalledTimes(1);
    await m.keys("k");
    expect(reads).toHaveBeenCalledTimes(2);
  });
});
