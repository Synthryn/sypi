import { describe, expect, it } from "vitest";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { mount } from "./harness.tsx";

/** A send action that answers only when the test releases it, as a busy runtime does. */
async function slowSend(answer: { ok: true } | { ok: false; reason: string }) {
  const m = await mount();
  const sent: string[] = [];
  const release: (() => void)[] = [];
  m.actions.provide({
    id: "session.send",
    title: "Send",
    run: async () => {
      sent.push(selectDraft(m.client.get(), "s1") || "(taken)");
      await new Promise<void>((done) => release.push(done));
      return answer;
    },
  });
  m.client.switchSession("s1");
  await m.settle();
  return {
    ...m,
    sent,
    async answer() {
      release.shift()?.();
      await m.settle();
      await m.settle();
    },
  };
}

describe("messages typed while the last one is still going out", () => {
  it("each go out as their own message, in order", async () => {
    const m = await slowSend({ ok: true });
    const texts: string[] = [];
    const run = m.actions.run.bind(m.actions);
    m.actions.run = (id, argument) => {
      if (id === "session.send") texts.push(argument ?? "");
      return run(id, argument);
    };
    try {
      for (const text of ["one", "two", "three"]) {
        await m.view.user.keyboard(`${text}{Enter}`);
        expect(selectDraft(m.client.get(), "s1")).toBe("");
      }
      await m.answer();
      await m.answer();
      await m.answer();
      expect(texts).toEqual(["one", "two", "three"]);
      expect(selectDraft(m.client.get(), "s1")).toBe("");
    } finally {
      await m.view.unmount();
    }
  });

  it("all come back, oldest first, when the first is refused", async () => {
    const m = await slowSend({ ok: false, reason: "no model is chosen" });
    try {
      await m.view.user.keyboard("one{Enter}");
      await m.view.user.keyboard("two{Enter}");
      await m.view.user.keyboard("three");
      await m.answer();
      expect(selectDraft(m.client.get(), "s1")).toBe("one\ntwo\nthree");
      expect(m.sent).toHaveLength(1);
    } finally {
      await m.view.unmount();
    }
  });
});
