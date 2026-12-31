import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { CONNECTING_SESSION } from "../../../../../apps/sypi/src/runtime/pending.ts";
import { keepUnsent } from "../../../../../apps/sypi/src/runtime/unsent.ts";
import type { ActionResult } from "../../../../../apps/sypi/src/actions/registry.ts";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { mount } from "./harness.tsx";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

/** A message box whose sends wait for `answer`, and the texts kept on disk meanwhile. */
async function composer() {
  const home = mkdtempSync(join(tmpdir(), "sypi-unsent-"));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const m = await mount();
  cleanup.push(() => m.view.unmount());
  keepUnsent(m.client, { home, state: "state", workspace: () => "folder", private: () => false });
  const waiting: ((result: ActionResult) => void)[] = [];
  const run = () => new Promise<ActionResult>((done) => void waiting.push(done));
  m.actions.provide({ id: "session.send", title: "Send", run });
  m.client.switchSession(CONNECTING_SESSION);
  await m.settle();
  return {
    ...m,
    type: (keys: string) => m.view.user.keyboard(keys),
    draft: () => selectDraft(m.client.get(), CONNECTING_SESSION),
    async answer(result: ActionResult) {
      waiting.shift()?.(result);
      await m.settle();
      await m.settle();
    },
    kept(): string[] {
      const folder = join(home, "unsent");
      if (!existsSync(folder)) return [];
      return readdirSync(folder)
        .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as { text: string })
        .map((entry) => entry.text)
        .toSorted();
    },
  };
}

it("keeps a message from Enter on, and one that waits behind it, until each is sent", async () => {
  const box = await composer();
  await box.type("first{Enter}");
  expect(box.draft()).toBe("");
  expect(box.kept()).toEqual(["first"]);
  await box.type("second{Enter}");
  expect(box.kept()).toEqual(["first", "second"]);
  await box.answer({ ok: true });
  expect(box.kept()).toEqual(["second"]);
  await box.answer({ ok: true });
  expect(box.kept()).toEqual([]);
});

it("keeps a refused message until it is sent from the message box or deleted there", async () => {
  const box = await composer();
  await box.type("refused{Enter}");
  await box.answer({ ok: false, reason: "no" });
  expect(box.draft()).toBe("refused");
  expect(box.kept()).toEqual(["refused"]);
  await box.type("{Enter}");
  expect(box.kept()).toEqual(["refused"]);
  await box.answer({ ok: true });
  expect(box.kept()).toEqual([]);
});
