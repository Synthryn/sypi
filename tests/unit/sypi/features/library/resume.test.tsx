import { afterEach, describe, expect, it } from "vitest";
import type {
  LibraryControl,
  LibrarySession,
  RuntimeControl,
  SessionSwitch,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import { choose } from "../../../../../apps/sypi/src/features/palette/choose.ts";
import { paletteSources } from "../../../../../apps/sypi/src/features/palette/index.tsx";
import { mountFeature } from "../testing.tsx";
import { FakeLibrary, fixture } from "./harness.tsx";
import { LIBRARY_OPEN } from "../../../../../apps/sypi/src/features/library/ids.ts";
import {
  SESSION_NEW,
  libraryFeature,
} from "../../../../../apps/sypi/src/features/library/index.tsx";

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

/** A runtime that serves one session at a time and refuses to leave a busy one. */
class FakeServing {
  served = "s-live";
  busy = false;
  created = 0;
  resume = (session: Pick<LibrarySession, "id">): Promise<SessionSwitch> => {
    if (this.busy) return Promise.resolve({ ok: false, reason: "a run is active; stop it first" });
    this.served = session.id;
    return Promise.resolve({ ok: true, sessionId: session.id });
  };
  newSession = (): Promise<SessionSwitch> => {
    this.created++;
    this.served = `new-${this.created}`;
    return Promise.resolve({ ok: true, sessionId: this.served });
  };
}

async function mount(
  serving: FakeServing,
  settings: Record<string, Record<string, unknown>> = {},
  sessions: LibrarySession[] = fixture(3),
) {
  const library = Object.assign(new FakeLibrary(sessions), {
    resume: serving.resume,
  }) as LibraryControl;
  const control = { library, newSession: serving.newSession } as unknown as RuntimeControl;
  const m = await mountFeature(libraryFeature({ control }), ["transcript"], {
    settings,
    before: ({ slots }) => slots.declare("transcript", () => <span>TRANSCRIPT</span>),
  });
  unmounts.push(() => m.view.unmount());
  return m;
}

describe("switching sessions", () => {
  it("opening a session from the library makes the runtime serve it and the view follow", async () => {
    const serving = new FakeServing();
    const m = await mount(serving);
    await m.actions.run(LIBRARY_OPEN);
    await m.settle();
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(serving.served).toBe("s003");
    expect(m.client.get().activeSessionId).toBe("s003");
  });

  it("keeps an Enter typed while the list is still loading", async () => {
    const serving = new FakeServing();
    const sessions = fixture(3);
    const library = Object.assign(new FakeLibrary(sessions), { resume: serving.resume });
    let release: (() => void) | undefined;
    library.listGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const control = { library: library as LibraryControl, newSession: serving.newSession };
    const m = await mountFeature(
      libraryFeature({ control: control as unknown as RuntimeControl }),
      ["transcript"],
      {
        before: ({ slots }) => slots.declare("transcript", () => <span>TRANSCRIPT</span>),
      },
    );
    unmounts.push(() => m.view.unmount());
    void m.actions.run(LIBRARY_OPEN);
    await m.settle();
    await m.view.user.keyboard("{Enter}");
    release?.();
    await m.settle();
    expect(serving.served).toBe("s003");
  });

  it("stays in the library, saying why, while a run is active", async () => {
    const serving = new FakeServing();
    serving.busy = true;
    const m = await mount(serving);
    await m.actions.run(LIBRARY_OPEN);
    await m.settle();
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(serving.served).toBe("s-live");
    expect(m.view.frame()).toContain("a run is active; stop it first");
  });

  it("a private session is listed with a mark", async () => {
    const [first, second] = fixture(2) as [LibrarySession, LibrarySession];
    const m = await mount(new FakeServing(), {}, [first, { ...second, private: true }]);
    await m.actions.run(LIBRARY_OPEN);
    await m.settle();
    expect(m.view.frame().match(/private/gu)).toHaveLength(1);
  });

  it("a session whose profile was deleted is listed with a mark and is not opened", async () => {
    const serving = new FakeServing();
    const [first, second, third] = fixture(3) as [LibrarySession, LibrarySession, LibrarySession];
    const m = await mount(serving, {}, [first, second, { ...third, profileDeleted: true }]);
    await m.actions.run(LIBRARY_OPEN);
    await m.settle();
    expect(m.view.frame()).toContain("profile deleted");
    await m.view.user.keyboard("{Enter}"); // the newest session is the one whose profile is gone
    await m.settle();
    expect(serving.served).toBe("s-live");
    expect(m.view.frame()).toContain("ran under a profile that was deleted");
    await m.view.user.keyboard("{ArrowDown}{Enter}"); // control: another session still opens
    await m.settle();
    expect(serving.served).toBe("s002");
  });

  it("/new starts a session and shows it", async () => {
    const serving = new FakeServing();
    const m = await mount(serving);
    expect(await m.actions.run(SESSION_NEW)).toEqual({ ok: true });
    expect(serving.created).toBe(1);
    expect(m.client.get().activeSessionId).toBe("new-1");
  });

  it("a palette session entry resumes it, and a refusal lands in the transcript", async () => {
    const serving = new FakeServing();
    const m = await mount(serving, { switching: { resumeFailed: "STUCK {reason}" } });
    m.emit({ type: "session.opened", sessionId: "s001", seq: 1, title: "One" });
    m.client.switchSession("s001");
    const source = paletteSources(m.config.get(), m.actions, m.client).find(
      (candidate) => candidate.id === "sessions",
    );
    if (source === undefined) throw new Error("sessions source expected");
    const item = { id: "s001", label: "One" };
    choose(item, source, m.actions, m.client, m.app);
    await m.settle();
    expect(serving.served).toBe("s001");
    serving.busy = true;
    choose({ id: "s002", label: "Two" }, source, m.actions, m.client, m.app);
    await new Promise((resolve) => setTimeout(resolve, 0));
    m.client.flush();
    const texts = Object.values(m.client.get().entities.blocks).map((block) => block.text);
    expect(texts).toEqual(["STUCK a run is active; stop it first"]);
  });
});
