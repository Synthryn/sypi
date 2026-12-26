import { expect, it, vi } from "vitest";
import { enableRuleSources } from "../../../../apps/sypi/src/features/instructions/index.tsx";
import { unreadSources } from "../../../../apps/sypi/src/features/instructions/model.ts";

const admin = (dirty: boolean) => {
  const draft = { dirty, context: { ruleFiles: "AGENTS.md" } };
  const editor = {
    open: vi.fn<() => Promise<unknown>>(async () => ({ ok: true, draft })),
    setContext: vi.fn<() => Promise<unknown>>(async () => ({ ok: true, draft })),
    save: vi.fn<() => Promise<unknown>>(async () => ({ ok: true, draft })),
  };
  return { editor, grants: { profile: () => "main" } };
};

it("turns on the unread sources in the profile in use and saves it", async () => {
  const names = unreadSources({
    sources: [{ kind: "rule-file-skipped", id: "../CLAUDE.md (present, not turned on)" }],
  } as never);
  const ok = admin(false);
  expect(await enableRuleSources(ok as never, names)).toBeUndefined();
  expect(ok.editor.setContext).toHaveBeenCalledWith("main", {
    updates: { ruleFiles: "AGENTS.md, CLAUDE.md" },
  });
  expect(ok.editor.save).toHaveBeenCalledWith("main");
});

it("does not save over a person's unsaved profile edits", async () => {
  const dirty = admin(true);
  expect(await enableRuleSources(dirty as never, ["CLAUDE.md"])).toMatch(/unsaved/u);
  expect(dirty.editor.save).not.toHaveBeenCalled();
});
