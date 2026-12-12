import { describe, expect, it } from "vitest";
import { adoptSession, CONNECTING_SESSION } from "../../../../../apps/sypi/src/runtime/pending.ts";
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

/** A Send that holds each message until released, recording the session shown when it began. */
function holdSend(m: Mounted): { release: () => void; sentTo: [string, string | undefined][] } {
  let open: (() => void)[] = [];
  const sentTo: [string, string | undefined][] = [];
  m.actions.provide({
    id: COMPOSER_SEND,
    title: "Send",
    async run(text) {
      if (text === undefined) return { ok: true };
      sentTo.push([text, m.client.get().activeSessionId]);
      await new Promise<void>((r) => open.push(r));
      return { ok: true };
    },
  });
  return {
    release: () => {
      const waiting = open;
      open = [];
      for (const r of waiting) r();
    },
    sentTo,
  };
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

  it("an Enter typed in the session that attached meanwhile is sent from the new one", async () => {
    const m = await mount();
    try {
      m.client.switchSession(CONNECTING_SESSION);
      const { release, sentTo } = holdSwitch(m);
      await m.view.user.keyboard("/hop{Enter}");
      adoptSession(m.client, "a", []);
      await m.settle();
      await m.view.user.keyboard("now elsewhere{Enter}");
      release();
      await m.settle();
      await m.settle();
      expect(sentTo).toEqual([["now elsewhere", "b"]]);
      expect(selectDraft(m.client.get(), "a")).toBe("");
      expect(selectDraft(m.client.get(), "b")).toBe("");
    } finally {
      await m.view.unmount();
    }
  });

  it("a message still sending when the session changes is not copied into the new composer", async () => {
    const m = await mount();
    try {
      m.client.switchSession("a");
      const { release, sentTo } = holdSend(m);
      await m.view.user.keyboard("hello{Enter}");
      m.client.switchSession("b");
      release();
      await m.settle();
      await m.settle();
      expect(sentTo).toEqual([["hello", "a"]]);
      expect(selectDraft(m.client.get(), "b")).toBe("");
    } finally {
      await m.view.unmount();
    }
  });

  it("a message sent before switching away is gone from its own composer on return", async () => {
    const m = await mount();
    try {
      m.client.switchSession("a");
      const { release, sentTo } = holdSend(m);
      await m.view.user.keyboard("hello{Enter}");
      m.client.switchSession("b");
      await m.settle();
      await m.view.user.keyboard("other");
      release();
      await m.settle();
      m.client.switchSession("a");
      await m.settle();
      expect(sentTo).toEqual([["hello", "a"]]);
      expect(selectDraft(m.client.get(), "a")).toBe("");
      expect(selectDraft(m.client.get(), "b")).toBe("other");
    } finally {
      await m.view.unmount();
    }
  });

  it("two Enters queued across two switches are each sent once, and nothing is carried twice", async () => {
    const m = await mount();
    try {
      m.client.switchSession("a");
      const { release, sentTo } = holdSend(m);
      await m.view.user.keyboard("hello{Enter}");
      m.client.switchSession("b");
      await m.settle();
      await m.view.user.keyboard("two{Enter}");
      release();
      await m.settle();
      m.client.switchSession("c");
      release();
      await m.settle();
      await m.settle();
      expect(sentTo).toEqual([
        ["hello", "a"],
        ["two", "b"],
      ]);
      expect(selectDraft(m.client.get(), "c")).toBe("");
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
