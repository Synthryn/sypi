import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { draftEditorFeature } from "../../../../../apps/sypi/src/features/draft-editor/index.tsx";
import { createToastHub } from "../../../../../apps/sypi/src/features/toasts/hub.ts";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { eventually } from "../../../../helpers/eventually.ts";
import { mountFeature } from "../testing.tsx";

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "sypi-editor-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

/** Edits the draft "old" with an editor that waits until it is drawn, runs `script` on the file and ends. */
async function edit(script: string) {
  const editor = join(folder, "my-editor");
  const drawn = join(folder, "drawn");
  writeFileSync(editor, `#!/bin/sh\nwhile [ ! -e '${drawn}' ]; do sleep 0.02; done\n${script}\n`);
  chmodSync(editor, 0o755);
  vi.stubEnv("VISUAL", editor);
  const m = await mountFeature(draftEditorFeature(), ["palette"], { workspace: folder });
  const { hub, dispose } = createToastHub(m.app, () => m.config.get().toasts);
  try {
    m.client.switchSession("s1");
    m.client.setDraft("s1", "old");
    expect(await m.actions.run("composer.editDraft")).toMatchObject({ ok: true });
    await m.settle();
    expect(m.view.frame()).toContain("Editing the draft");
    writeFileSync(drawn, "");
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).not.toContain("Editing the draft");
    });
    return {
      draft: selectDraft(m.client.get(), "s1"),
      toasts: hub.queue.visibleToasts.map((toast) => toast.content.text),
    };
  } finally {
    dispose();
    m.uninstall();
    await m.view.unmount();
  }
}

// The script is a POSIX one; what is decided after the editor ends is the same on every system.
it.skipIf(process.platform === "win32")(
  "says how to make a window editor wait when it ends at once with nothing changed",
  async () => {
    const { draft, toasts } = await edit("exit 0");
    expect(draft).toBe("old");
    expect(toasts).toEqual([expect.stringMatching(/my-editor closed at once.*--wait/u)]);
  },
);

it.skipIf(process.platform === "win32")("says nothing when the editor saved a change", async () => {
  const { draft, toasts } = await edit('printf new > "$1"');
  expect(draft).toBe("new");
  expect(toasts).toEqual([]);
});
