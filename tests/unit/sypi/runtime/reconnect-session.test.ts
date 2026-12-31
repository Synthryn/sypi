import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  historyScope,
  sessionIdentity,
} from "../../../../packages/runtime/src/service/application/session-state.ts";
import { eventually } from "../../../helpers/eventually.ts";
import { saved, scene } from "./reconnect-fixture.ts";

const GONE = "The session this window was in no longer exists";

describe("a window whose connection is cut", () => {
  it("goes on in its own session, not the one another window used since", async () => {
    const runtime = await scene();
    const a = await runtime.window();
    await a.ask("first of A");
    const b = await runtime.window();
    await b.ask("first of B");
    const shownByB = b.texts();
    a.line.cut();
    await a.reconnected();
    expect(a.session.sessionId).toBe(a.id);
    await a.ask("second of A");
    expect(runtime.requests.at(-1)).toContain("first of A");
    expect(runtime.requests.at(-1)).not.toContain("first of B");
    expect(await saved(b.control)).toEqual({ [a.id]: "4", [b.id]: "2" });
    // The other window neither moves nor shows any of it.
    expect(b.session.sessionId).toBe(b.id);
    expect(b.client.get().activeSessionId).toBe(b.id);
    expect(b.texts()).toBe(shownByB);
    await b.ask("second of B");
    expect(runtime.requests.at(-1)).not.toContain("of A");
  });

  it("keeps private text in the private session, which it still erases", async () => {
    const runtime = await scene();
    const hidden = await runtime.window({ private: true });
    await hidden.ask("a secret");
    const b = await runtime.window();
    await b.ask("ordinary");
    hidden.line.cut();
    await hidden.reconnected();
    await hidden.ask("another secret");
    expect(await saved(b.control)).toEqual({ [hidden.id]: "4 private", [b.id]: "2" });
    expect(await hidden.erase()).toMatchObject({ kept: false });
    expect(await saved(b.control)).toEqual({ [b.id]: "2" });
  });

  it("finds its session again before any message was sent in it", async () => {
    const runtime = await scene();
    const hidden = await runtime.window({ private: true });
    const b = await runtime.window();
    await b.ask("ordinary");
    hidden.line.cut();
    await hidden.reconnected();
    await hidden.ask("a secret");
    expect(await saved(b.control)).toEqual({ [hidden.id]: "2 private", [b.id]: "2" });
  });

  it("gets its session back from a runtime that was restarted", async () => {
    const runtime = await scene();
    const hidden = await runtime.window({ private: true });
    await hidden.ask("a secret");
    const a = await runtime.window();
    await a.ask("first of A");
    const b = await runtime.window();
    await b.ask("first of B");
    await runtime.restart();
    for (const window of [hidden, a, b]) {
      await window.reconnected();
      await window.ask("again");
    }
    expect(await saved(b.control)).toEqual({
      [hidden.id]: "4 private",
      [a.id]: "4",
      [b.id]: "4",
    });
  });

  it("is not moved to a helper agent's session that is the newest", async () => {
    const runtime = await scene();
    const a = await runtime.window();
    await a.ask("first of A");
    const helper = await runtime.window();
    await helper.ask("work of a helper");
    await runtime.restart(async () => {
      // A helper's session records no folder.
      const journal = await openJournal(join(runtime.stateDirectory, "journal.sqlite"));
      const { runtimeId } = historyScope(runtime.stateDirectory);
      const identity = sessionIdentity(runtime.stateDirectory, helper.id);
      expect(identity.runtimeId).toBe(runtimeId);
      const home = await journal.readSessionHome(identity);
      await journal.writeSessionState(identity, home ?? "", JSON.stringify({ version: 1 }));
      await journal.close();
    });
    await a.reconnected();
    await a.ask("second of A");
    expect(await saved(a.control)).toMatchObject({ [a.id]: "4", [helper.id]: "2" });
  });

  it("shows the rest of a reply that was cut in the middle, while another window works", async () => {
    const runtime = await scene();
    const a = await runtime.window();
    const release = runtime.hold();
    expect(await a.control.send("a long one")).toMatchObject({ ok: true });
    await eventually(() => expect(a.texts()).toContain("first half"));
    const b = await runtime.window();
    expect(await b.control.send("first of B")).toMatchObject({ ok: true });
    a.line.cut();
    await a.reconnected();
    expect(a.session.sessionId).toBe(a.id);
    release();
    await eventually(() => expect(a.texts()).toContain("answer 1"));
    await eventually(() => expect(b.texts()).toContain("answer 2"));
    expect(runtime.requests).toHaveLength(2);
    await eventually(async () =>
      expect(await saved(a.control)).toEqual({ [a.id]: "2", [b.id]: "2" }),
    );
  });

  it.each([
    { what: "replies", taken: "the runtime took", asked: 2, answer: 2 },
    { what: "requests", taken: "never reached the runtime", asked: 1, answer: 3 },
  ] as const)(
    "sends a message $taken when the line broke exactly once",
    async ({ what, asked, answer }) => {
      const runtime = await scene();
      const a = await runtime.window();
      await a.ask("first of A");
      a.line.lose(what);
      const sending = a.control.send("in flight");
      await eventually(() => expect(runtime.requests).toHaveLength(asked));
      const b = await runtime.window();
      await b.ask("first of B");
      a.line.cut();
      // It is handed back, so the composer keeps the text.
      expect(await sending).toMatchObject({ ok: false });
      await a.reconnected();
      expect(await a.control.send("in flight")).toMatchObject({ ok: true });
      await eventually(() => expect(a.texts()).toContain(`answer ${answer}`));
      await eventually(async () =>
        expect(await saved(b.control)).toEqual({ [a.id]: "4", [b.id]: "2" }),
      );
      expect(runtime.requests).toHaveLength(3);
    },
  );

  it.each([
    { private: false, count: "2", erases: undefined },
    { private: true, count: "2 private", erases: false },
  ])("starts a new session when its own is gone (private: $private)", async (options) => {
    const runtime = await scene();
    const a = await runtime.window(options);
    await a.ask("first of A");
    const b = await runtime.window();
    await b.ask("first of B");
    a.client.setDraft(a.id, "not sent yet");
    let admit!: () => void;
    a.line.cut(new Promise<void>((resolve) => (admit = resolve)));
    await eventually(async () =>
      expect(await b.control.library?.remove?.({ id: a.id })).toMatchObject({ ok: true }),
    );
    admit();
    await a.reconnected();
    const now = a.client.get().activeSessionId ?? "";
    expect(a.session.sessionId).toBe(now);
    expect([a.id, b.id]).not.toContain(now);
    expect(a.texts(now)).toContain(GONE);
    expect(a.texts()).toContain("The text above is not part of the new session");
    expect(a.client.get().ui[now]?.draft).toBe("not sent yet");
    await a.ask("after the loss");
    expect(runtime.requests.at(-1)).not.toContain("first of");
    expect(await saved(b.control)).toEqual({ [now]: options.count, [b.id]: "2" });
    expect((await a.erase())?.kept).toBe(options.erases);
    expect(Object.keys(await saved(b.control)).toSorted()).toEqual(
      options.private ? [b.id] : [b.id, now].toSorted(),
    );
  });
});
