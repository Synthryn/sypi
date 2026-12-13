import { describe, expect, it } from "vitest";
import {
  adoptSession,
  CONNECTING_SESSION,
  holdMessage,
} from "../../../../../apps/sypi/src/runtime/pending.ts";
import type { ClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { selectDraft, selectMessageIds } from "../../../../../apps/sypi/src/state/selectors.ts";
import { mount } from "./harness.tsx";

/** A session's transcript (the stand-in's by default): each message's role and text. */
const heldMessages = (client: ClientStore, sessionId = CONNECTING_SESSION): string[] => {
  client.flush();
  const state = client.get();
  return selectMessageIds(state, sessionId).map((id) => {
    const message = state.entities.messages[id];
    const text = (message?.blockIds ?? []).map((block) => state.entities.blocks[block]?.text);
    return `${message?.role ?? "?"}: ${text.join("")}`;
  });
};

describe("composer send while the runtime is connecting", () => {
  it("empties the composer at Enter while connecting, before the runtime has the message", async () => {
    const m = await mount();
    try {
      let release!: () => void;
      const gate = new Promise<void>((done) => {
        release = done;
      });
      m.actions.provide({
        id: "session.send",
        title: "Send",
        run: async () => {
          await gate;
          return { ok: true };
        },
      });
      m.client.switchSession(CONNECTING_SESSION);
      await m.settle();
      await m.view.user.keyboard("hello");
      await m.view.user.keyboard("{Enter}");
      expect(selectDraft(m.client.get(), CONNECTING_SESSION)).toBe("");
      // Already applied, not queued for a later frame than the empty composer.
      expect(selectMessageIds(m.client.get(), CONNECTING_SESSION)).toHaveLength(1);
      expect(heldMessages(m.client)).toEqual(["user: hello"]);
      await m.view.user.keyboard(" more");
      adoptSession(m.client, "real", []);
      expect(selectDraft(m.client.get(), "real")).toBe(" more");
      release();
      await m.settle();
      await m.settle();
      // What was typed after the Enter is a new draft, not the sent message.
      expect(selectDraft(m.client.get(), "real")).toBe(" more");
      expect(heldMessages(m.client, "real")).toEqual(["user: hello"]);
    } finally {
      await m.view.unmount();
    }
  });

  it("keeps a message sent while connecting on screen until the adopted session replays it", async () => {
    const m = await mount();
    try {
      m.actions.provide({
        id: "session.send",
        title: "Send",
        run: () => new Promise(() => undefined),
      });
      m.client.switchSession(CONNECTING_SESSION);
      await m.settle();
      await m.view.user.keyboard("hello prepaint{Enter}");
      // Attached: the runtime opened "real" and has not replayed the message into it yet.
      adoptSession(m.client, "real", []);
      await m.settle();
      expect(heldMessages(m.client, "real")).toEqual(["user: hello prepaint"]);
      expect(m.client.get().activeSessionId).toBe("real");
      m.client.push(
        { type: "message.started", sessionId: "real", seq: 1, messageId: "m1", role: "user" },
        {
          type: "block.delta",
          sessionId: "real",
          seq: 2,
          messageId: "m1",
          blockId: "b1",
          text: "hello prepaint",
        },
      );
      await m.settle();
      // The runtime's copy replaces the held one: shown once, under the runtime's id.
      expect(heldMessages(m.client, "real")).toEqual(["user: hello prepaint"]);
      expect(selectMessageIds(m.client.get(), "real")).toEqual(["m1"]);
    } finally {
      await m.view.unmount();
    }
  });

  it("drops a held message as soon as the adopted session already has the runtime's copy", async () => {
    const m = await mount();
    try {
      m.actions.provide({
        id: "session.send",
        title: "Send",
        run: () => new Promise(() => undefined),
      });
      m.client.switchSession(CONNECTING_SESSION);
      await m.settle();
      await m.view.user.keyboard("hello{Enter}");
      // The runtime took the message before launch moved the screen to its session.
      m.client.push(
        { type: "message.started", sessionId: "real", seq: 1, messageId: "m1", role: "user" },
        {
          type: "block.delta",
          sessionId: "real",
          seq: 2,
          messageId: "m1",
          blockId: "b1",
          text: "hello",
        },
      );
      adoptSession(m.client, "real", []);
      await m.settle();
      expect(selectMessageIds(m.client.get(), "real")).toEqual(["m1"]);
      expect(heldMessages(m.client)).toEqual([]);
    } finally {
      await m.view.unmount();
    }
  });

  it("keeps the second of two held messages on screen until its own replay arrives", async () => {
    const m = await mount();
    try {
      m.client.switchSession(CONNECTING_SESSION);
      await m.settle();
      holdMessage(m.client, "first");
      holdMessage(m.client, "second");
      adoptSession(m.client, "real", []);
      m.client.push(
        { type: "message.started", sessionId: "real", seq: 1, messageId: "m1", role: "user" },
        {
          type: "block.delta",
          sessionId: "real",
          seq: 2,
          messageId: "m1",
          blockId: "b1",
          text: "first",
        },
      );
      await m.settle();
      // Only the first was replayed: it alone gives up its held copy.
      expect(heldMessages(m.client, "real")).toEqual(["user: first", "user: second"]);
      // The runtime's copy took the first held message's place, ahead of the second.
      expect(selectMessageIds(m.client.get(), "real")[0]).toBe("m1");
      m.client.push(
        { type: "message.started", sessionId: "real", seq: 3, messageId: "m2", role: "user" },
        {
          type: "block.delta",
          sessionId: "real",
          seq: 4,
          messageId: "m2",
          blockId: "b2",
          text: "second",
        },
      );
      await m.settle();
      expect(heldMessages(m.client, "real")).toEqual(["user: first", "user: second"]);
      expect(selectMessageIds(m.client.get(), "real")).toEqual(["m1", "m2"]);
    } finally {
      await m.view.unmount();
    }
  });

  it("keeps a held message over the adopted session's saved history", async () => {
    const m = await mount();
    try {
      m.actions.provide({
        id: "session.send",
        title: "Send",
        run: () => new Promise(() => undefined),
      });
      m.client.switchSession(CONNECTING_SESSION);
      await m.settle();
      await m.view.user.keyboard("hello{Enter}");
      // A resumed session: its saved messages are not the runtime's copy of the one just sent.
      m.client.push({ type: "session.opened", sessionId: "real", seq: 1, title: "Earlier" });
      m.client.flush();
      m.client.setHistory("real", [{ id: "old", role: "user", text: "earlier question" }]);
      adoptSession(m.client, "real", []);
      await m.settle();
      expect(heldMessages(m.client, "real")).toEqual(["user: earlier question", "user: hello"]);
    } finally {
      await m.view.unmount();
    }
  });

  it("keeps a held message over user messages the adopted session had before the send", async () => {
    const m = await mount();
    try {
      m.actions.provide({
        id: "session.send",
        title: "Send",
        run: () => new Promise(() => undefined),
      });
      m.client.push(
        { type: "message.started", sessionId: "real", seq: 1, messageId: "m0", role: "user" },
        {
          type: "block.delta",
          sessionId: "real",
          seq: 2,
          messageId: "m0",
          blockId: "b0",
          text: "earlier",
        },
      );
      m.client.switchSession(CONNECTING_SESSION);
      await m.settle();
      await m.view.user.keyboard("hello{Enter}");
      adoptSession(m.client, "real", []);
      await m.settle();
      expect(heldMessages(m.client, "real")).toEqual(["user: earlier", "user: hello"]);
    } finally {
      await m.view.unmount();
    }
  });

  it("gives a message refused while connecting back to the composer with the reason", async () => {
    const m = await mount();
    try {
      let refuse!: () => void;
      const gate = new Promise<void>((done) => {
        refuse = done;
      });
      m.actions.provide({
        id: "session.send",
        title: "Send",
        run: async () => {
          await gate;
          return { ok: false, reason: "the runtime did not start" };
        },
      });
      m.client.switchSession(CONNECTING_SESSION);
      await m.settle();
      await m.view.user.keyboard("hello");
      await m.view.user.keyboard("{Enter}");
      expect(selectDraft(m.client.get(), CONNECTING_SESSION)).toBe("");
      refuse();
      await m.settle();
      await m.settle();
      expect(selectDraft(m.client.get(), CONNECTING_SESSION)).toBe("hello");
      expect(heldMessages(m.client)).toEqual([]);
      expect(m.view.frame()).toContain("the runtime did not start");
    } finally {
      await m.view.unmount();
    }
  });

  it("keeps what was typed after Enter when a message refused while connecting comes back", async () => {
    const m = await mount();
    try {
      let refuse!: () => void;
      const gate = new Promise<void>((done) => {
        refuse = done;
      });
      m.actions.provide({
        id: "session.send",
        title: "Send",
        run: async () => {
          await gate;
          return { ok: false, reason: "no model is chosen" };
        },
      });
      m.client.switchSession(CONNECTING_SESSION);
      await m.settle();
      await m.view.user.keyboard("hello");
      await m.view.user.keyboard("{Enter}");
      await m.view.user.keyboard("next");
      refuse();
      await m.settle();
      await m.settle();
      expect(selectDraft(m.client.get(), CONNECTING_SESSION)).toBe("next");
    } finally {
      await m.view.unmount();
    }
  });
});
