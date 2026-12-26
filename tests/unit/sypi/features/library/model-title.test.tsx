import { afterEach, describe, expect, it, vi } from "vitest";
import { watchTitles } from "../../../../../apps/sypi/src/features/library/model-title.ts";
import type { RuntimeControl, SideOutcome } from "../../../../../apps/sypi/src/runtime/control.ts";
import { mountFeature } from "../testing.tsx";
import { FakeLibrary, fixture } from "./harness.tsx";

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const undo of unmounts.splice(0)) await undo();
});

const fresh = () => fixture(1).map((s) => ({ ...s, id: "live", title: null, revision: "0" }));

/** A model that answers `answer` (or never, until cancelled) and records each request. */
function fakeModel(answers: string | string[]) {
  const asks: { askId: string; material: string; role: string; instructions: string }[] = [];
  const cancelled: string[] = [];
  let release: ((outcome: SideOutcome) => void) | undefined;
  return {
    asks,
    cancelled,
    handoff: {
      summarize: (
        askId: string,
        request: { material: string; role: string; instructions: string },
      ) => {
        asks.push({ askId, ...request });
        const list = [answers].flat();
        const answer = list[Math.min(asks.length, list.length) - 1] as string;
        if (answer === "fail") return Promise.reject(new Error("offline"));
        if (answer !== "hang")
          return Promise.resolve<SideOutcome>({ status: "answered", text: answer });
        return new Promise<SideOutcome>((resolve) => (release = resolve));
      },
    },
    side: {
      cancel: (askId: string) => {
        cancelled.push(askId);
        release?.({ status: "cancelled" });
        return Promise.resolve({ ok: true as const });
      },
    },
  };
}

async function mount(
  model: ReturnType<typeof fakeModel>,
  titles: string,
  library: FakeLibrary,
  titleRefreshAfterPrompts = 0,
) {
  const control = {
    library,
    handoff: model.handoff,
    side: model.side,
  } as unknown as RuntimeControl;
  const m = await mountFeature({ id: "none", install: () => () => undefined }, [], {
    settings: { library: { titles, titleRefreshAfterPrompts } },
  });
  unmounts.push(() => m.view.unmount());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const stop = watchTitles({
    client: m.client,
    control: () => control,
    config: () => m.config.get().library,
    timeoutMs: 30,
  });
  m.emit(
    { type: "session.opened", sessionId: "live", seq: 1, title: "" },
    { type: "message.started", sessionId: "live", seq: 2, messageId: "u1", role: "user" },
    {
      type: "block.delta",
      sessionId: "live",
      seq: 3,
      messageId: "u1",
      blockId: "u1:t",
      text: "How do I\nrebase this branch onto main?",
    },
    { type: "message.started", sessionId: "live", seq: 4, messageId: "a1", role: "assistant" },
    {
      type: "block.delta",
      sessionId: "live",
      seq: 5,
      messageId: "a1",
      blockId: "a1:t",
      text: "Run git rebase main.",
    },
  );
  m.client.switchSession("live");
  /** Finishes the first run without letting any time pass. */
  const finishRun = () => {
    m.emit(
      { type: "run.started", sessionId: "live", seq: 6, runId: "r1" },
      { type: "run.finished", sessionId: "live", seq: 7, runId: "r1", status: "done" },
    );
    m.client.flush();
  };
  const finish = () => {
    finishRun();
    return vi.advanceTimersByTimeAsync(120);
  };
  let runs = 1;
  /** Finishes `count` further prompts, one run each, then waits for any request to settle. */
  const prompts = async (count: number) => {
    for (let i = 0; i < count; i++) {
      runs += 1;
      const runId = `r${runs}`;
      m.emit(
        { type: "run.started", sessionId: "live", seq: 100 + 2 * runs, runId },
        { type: "run.finished", sessionId: "live", seq: 101 + 2 * runs, runId, status: "done" },
      );
      m.client.flush();
    }
    await vi.advanceTimersByTimeAsync(120);
  };
  return { m, finishRun, finish, stop, prompts };
}

describe("model session titles", () => {
  it("asks the fast model role once after the first reply and stores a clean title", async () => {
    const model = fakeModel('"Rebase onto main."');
    const library = new FakeLibrary(fresh());
    const t = await mount(model, "model", library);
    await t.finish();
    expect(model.asks).toHaveLength(1);
    expect(model.asks[0]?.role).toBe("fast");
    expect(model.asks[0]?.material).toBe(
      "User: How do I\nrebase this branch onto main?\n\nAssistant: Run git rebase main.",
    );
    expect(library.updates).toEqual([{ id: "live", change: { title: "Rebase onto main" } }]);
    t.stop();
  });

  it("takes the first message when the model answers with a reply, not a title", async () => {
    const model = fakeModel(
      "so in diff return before return in and agent function you would first check the branch",
    );
    const library = new FakeLibrary(fresh());
    const t = await mount(model, "model", library);
    await t.finish();
    expect((await library.list())[0]?.title).toMatch(/^How do I rebase/u);
  });

  it("names a first run that stops to ask for approval, without waiting for it to finish", async () => {
    const model = fakeModel("Update dependencies");
    const library = new FakeLibrary(fresh());
    const t = await mount(model, "model", library);
    t.m.emit(
      { type: "run.started", sessionId: "live", seq: 6, runId: "r1" },
      { type: "approval.requested", sessionId: "live", seq: 7, approvalId: "p1", prompt: "run" },
    );
    t.m.client.flush();
    await vi.advanceTimersByTimeAsync(120);
    expect(model.asks).toHaveLength(1);
    expect(library.updates).toEqual([{ id: "live", change: { title: "Update dependencies" } }]);
    t.stop();
  });

  it("falls back to the first-message title when the model fails or times out", async () => {
    for (const answer of ["fail", "hang"]) {
      const model = fakeModel(answer);
      const library = new FakeLibrary(fresh());
      const t = await mount(model, "model", library);
      await t.finish();
      expect(library.updates).toEqual([
        { id: "live", change: { title: "How do I rebase this branch onto main?" } },
      ]);
      expect(model.cancelled).toEqual(answer === "hang" ? ["title-live"] : []);
      t.stop();
    }
  });

  it("lets a rename made while the model answers win", async () => {
    const model = fakeModel("hang");
    const library = new FakeLibrary(fresh());
    const t = await mount(model, "model", library);
    t.finishRun();
    await vi.advanceTimersByTimeAsync(0);
    expect(model.asks).toHaveLength(1);
    // The user renames while the request is out.
    library.sessions = library.sessions.map((s) => ({ ...s, title: "Mine", revision: "1" }));
    await vi.advanceTimersByTimeAsync(120);
    expect(model.cancelled).toEqual(["title-live"]);
    expect(library.updates).toEqual([]);
    expect(library.sessions[0]?.title).toBe("Mine");
    t.stop();
  });

  it("sends nothing with the setting on local or off, and never retitles a named session", async () => {
    for (const titles of ["local", "off"]) {
      const model = fakeModel("Never used");
      const library = new FakeLibrary(fresh());
      const t = await mount(model, titles, library);
      await t.finish();
      expect(model.asks).toEqual([]);
      expect(library.updates).toEqual([]);
      t.stop();
    }
    const model = fakeModel("Never used");
    const named = new FakeLibrary(fresh().map((s) => ({ ...s, title: "Mine", revision: "2" })));
    const t = await mount(model, "model", named);
    await t.finish();
    expect(model.asks).toEqual([]);
    expect(named.updates).toEqual([]);
    t.stop();
  });

  describe("refresh after prompts", () => {
    const titledSession = async (answers: string[], every: number) => {
      const model = fakeModel(answers);
      const library = new FakeLibrary(fresh());
      const t = await mount(model, "model", library, every);
      await t.finish();
      return { model, library, t };
    };

    it("asks nothing when the setting is 0", async () => {
      const { model, library, t } = await titledSession(["Rebase onto main"], 0);
      await t.prompts(5);
      expect(model.asks).toHaveLength(1);
      expect(library.sessions[0]?.title).toBe("Rebase onto main");
      t.stop();
    });

    it("replaces the title on drift, and keeps it when it still fits", async () => {
      const { model, library, t } = await titledSession(
        ["Rebase onto main", "Squash commits", "SAME"],
        2,
      );
      await t.prompts(1);
      expect(model.asks).toHaveLength(1);
      await t.prompts(1);
      expect(model.asks).toHaveLength(2);
      expect(model.asks[1]).toMatchObject({ role: "fast" });
      expect(model.asks[1]?.material).toContain("Title: Rebase onto main");
      expect(library.sessions[0]?.title).toBe("Squash commits");
      await t.prompts(2);
      expect(model.asks).toHaveLength(3);
      expect(library.sessions[0]?.title).toBe("Squash commits");
      t.stop();
    });

    it("never touches a title the user set or cleared after the model named it", async () => {
      for (const title of ["Mine", null]) {
        const { model, library, t } = await titledSession(["Rebase onto main", "Drifted"], 1);
        library.sessions = library.sessions.map((s) => ({ ...s, title, revision: "9" }));
        await t.prompts(3);
        expect(model.asks).toHaveLength(1);
        expect(library.sessions[0]?.title).toBe(title);
        t.stop();
      }
    });
  });
});
