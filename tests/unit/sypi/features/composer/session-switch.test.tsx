import { describe, expect, it } from "vitest";
import { selectDraft } from "../../../../../apps/sypi/src/state/selectors.ts";
import { COMPOSER_SEND } from "../../../../../apps/sypi/src/features/composer/index.ts";
import { mount, type Mounted } from "./harness.tsx";

/** A `/hop` command that switches session once released, like `/new` waiting on the runtime. */
function holdSwitch(m: Mounted): { release: () => void; sentTo: [string, string | undefined][] } {
  let release!: () => void;
  const held = new Promise<void>((r) => {
    release = r;
  });
  const sentTo: [string, string | undefined][] = [];
  m.actions.provide({
    id: COMPOSER_SEND,
    title: "Send",
    run: (text) => {
      if (text !== undefined) sentTo.push([text, m.client.get().activeSessionId]);
    },
  });
  m.actions.provide({
    id: "hop.command",
    title: "Hop",
    slash: ["hop"],
    async run() {
      await held;
      m.client.switchSession("b");
      return { ok: true };
    },
  });
  return { release, sentTo };
}

describe("typing while a session-switching command is pending", () => {
  it("an Enter typed meanwhile is sent once, to the new session, leaving its composer empty", async () => {
    const m = await mount();
    try {
      m.client.switchSession("a");
      const { release, sentTo } = holdSwitch(m);
      await m.view.user.keyboard("/hop{Enter}");
      await m.view.user.keyboard("call fetch{Enter}");
      expect(sentTo).toEqual([]);
      release();
      await m.settle();
      await m.settle();
      expect(sentTo).toEqual([["call fetch", "b"]]);
      expect(selectDraft(m.client.get(), "b")).toBe("");
      expect(selectDraft(m.client.get(), "a")).toBe("");
    } finally {
      await m.view.unmount();
    }
  });

  it("text typed meanwhile lands in the new session's composer, not the old one", async () => {
    const m = await mount();
    try {
      m.client.switchSession("a");
      const { release, sentTo } = holdSwitch(m);
      await m.view.user.keyboard("/hop{Enter}");
      await m.view.user.keyboard("call fetch");
      release();
      await m.settle();
      await m.settle();
      await m.view.user.keyboard(" now");
      expect(selectDraft(m.client.get(), "b")).toBe("call fetch now");
      expect(selectDraft(m.client.get(), "a")).toBe("");
      expect(sentTo).toEqual([]);
    } finally {
      await m.view.unmount();
    }
  });

  it("a second Enter on the held command's own text does not run it twice", async () => {
    const m = await mount();
    try {
      m.client.switchSession("a");
      const { release, sentTo } = holdSwitch(m);
      await m.view.user.keyboard("/hop{Enter}{Enter}");
      release();
      await m.settle();
      await m.settle();
      expect(sentTo).toEqual([]);
    } finally {
      await m.view.unmount();
    }
  });
});
