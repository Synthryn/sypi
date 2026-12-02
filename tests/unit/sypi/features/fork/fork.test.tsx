import { afterEach, describe, expect, it } from "vitest";
import {
  createRuntimeAdapter,
  type RuntimeEntry,
} from "../../../../../apps/sypi/src/runtime/adapter.ts";
import type {
  LibraryControl,
  LibrarySession,
  RuntimeControl,
  SessionSwitch,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import type {
  ForkRequest,
  ForkSwitch,
  SessionForkLink,
} from "../../../../../apps/sypi/src/runtime/fork-control.ts";
import { FakeLibrary, fixture } from "../library/harness.tsx";
import { mountFeature } from "../testing.tsx";
import {
  SESSION_FORK,
  SESSION_FORK_PICK,
  SESSION_TREE,
  forkFeature,
} from "../../../../../apps/sypi/src/features/fork/index.tsx";

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

/** A runtime that forks on request and serves one session at a time. */
class FakeForks {
  readonly requests: ForkRequest[] = [];
  answer: ForkSwitch = { ok: true, sessionId: "forked", excerpt: "the reply" };
  links: SessionForkLink[] = [];
  served = "s002";
  fork = (request: ForkRequest): Promise<ForkSwitch> => {
    this.requests.push(request);
    return Promise.resolve(this.answer);
  };
  list = (): Promise<readonly SessionForkLink[]> => Promise.resolve(this.links);
  resume = (session: Pick<LibrarySession, "id">): Promise<SessionSwitch> => {
    this.served = session.id;
    return Promise.resolve({ ok: true, sessionId: session.id });
  };
}

const entry = (
  id: string,
  kind: RuntimeEntry["kind"],
  content: string,
  extra = {},
): RuntimeEntry => ({
  id,
  kind,
  status: "completed",
  content,
  ...extra,
});

async function mount(runtime: FakeForks, settings: Record<string, Record<string, unknown>> = {}) {
  const library = Object.assign(new FakeLibrary(fixture(4)), {
    resume: runtime.resume,
  }) as LibraryControl;
  const control = {
    library,
    fork: { fork: runtime.fork, links: runtime.list },
  } as unknown as RuntimeControl;
  const m = await mountFeature(forkFeature({ control }), ["palette"], { settings });
  unmounts.push(() => m.view.unmount());
  m.client.switchSession("s002");
  createRuntimeAdapter(m.client).ingest({
    profile: { id: "p", label: "Old work" },
    projection: {
      identity: { sessionId: "s002" },
      submissions: [],
      waitingApprovals: [],
      recent: [],
    },
    transcript: [
      entry("user-1", "user", "build the thing"),
      entry("assistant-1", "assistant", "done building it"),
      entry("user-2", "user", "now test it\nand report"),
      entry("assistant-2", "assistant", "all tests pass"),
      entry("assistant-3", "assistant", "Provider request failed", { status: "failed" }),
    ],
  } as never);
  m.client.flush();
  await m.settle();
  const keys = async (text: string): Promise<void> => {
    await m.view.user.keyboard(text);
    await m.settle();
  };
  /** The text of every message the client holds for a session, in order. */
  const texts = (sessionId: string): string[] => {
    m.client.flush();
    return (m.client.get().entities.sessions[sessionId]?.messageIds ?? []).map((id) =>
      (m.client.get().entities.messages[id]?.blockIds ?? [])
        .map((blockId) => m.client.get().entities.blocks[blockId]?.text ?? "")
        .join(""),
    );
  };
  return { ...m, keys, texts, frame: () => m.view.frame() };
}

describe("/fork", () => {
  it("forks from the last finished reply, names the session after the one it leaves and switches to it", async () => {
    const runtime = new FakeForks();
    const m = await mount(runtime);
    expect(await m.actions.run(SESSION_FORK)).toEqual({ ok: true });
    expect(runtime.requests).toEqual([{ name: "Fork of Old work", excerptChars: 80 }]);
    expect(m.client.get().activeSessionId).toBe("forked");
    expect(m.texts("forked")).toEqual([
      "Forked from “the reply”. The original session is unchanged.",
    ]);
    expect(m.texts("s002")).toContain("all tests pass");
  });

  it("follows the settings for the name and the excerpt length", async () => {
    const runtime = new FakeForks();
    const m = await mount(runtime, {
      fork: { nameTemplate: "Branch ({title})", excerptChars: 25 },
    });
    await m.actions.run(SESSION_FORK);
    expect(runtime.requests).toEqual([{ name: "Branch (Old work)", excerptChars: 25 }]);
  });

  it("says why when the runtime refuses and stays where it is", async () => {
    const runtime = new FakeForks();
    runtime.answer = { ok: false, reason: "a run is active; stop it before forking a session" };
    const m = await mount(runtime);
    expect(await m.actions.run(SESSION_FORK)).toEqual({
      ok: false,
      reason: "a run is active; stop it before forking a session",
    });
    expect(m.client.get().activeSessionId).toBe("s002");
    expect(m.texts("s002").at(-1)).toBe(
      "Could not fork: a run is active; stop it before forking a session",
    );
  });

  it("refuses plainly when the runtime has no fork support", async () => {
    const m = await mountFeature(forkFeature({ control: {} as RuntimeControl }), ["palette"]);
    unmounts.push(() => m.view.unmount());
    expect(await m.actions.run(SESSION_FORK)).toEqual({
      ok: false,
      reason: "This runtime cannot fork sessions",
    });
  });

  it("forks once however many times it is asked while the first is on its way", async () => {
    const runtime = new FakeForks();
    const m = await mount(runtime);
    await Promise.all([m.actions.run(SESSION_FORK), m.actions.run(SESSION_FORK)]);
    expect(runtime.requests).toHaveLength(1);
  });
});

describe("picking the message to fork from", () => {
  it("lists what was said, newest first, and leaves out the failed turn", async () => {
    const m = await mount(new FakeForks());
    await m.actions.run(SESSION_FORK, "pick");
    await m.settle();
    const frame = m.frame();
    expect(frame).toContain("Fork from a message");
    const order = [
      "all tests pass",
      "now test it and report",
      "done building it",
      "build the thing",
    ];
    expect(order.map((text) => frame.indexOf(text))).toEqual(
      order.map((text) => frame.indexOf(text)).toSorted((a, b) => a - b),
    );
    expect(order.every((text) => frame.includes(text))).toBe(true);
    expect(frame).not.toContain("Provider request failed");
  });

  it("forks from the message chosen, found by what it said", async () => {
    const runtime = new FakeForks();
    const m = await mount(runtime);
    await m.actions.run(SESSION_FORK_PICK);
    await m.settle();
    await m.keys("building{Enter}");
    expect(runtime.requests).toEqual([
      { messageId: "assistant-1", name: "Fork of Old work", excerptChars: 80 },
    ]);
    expect(m.client.get().activeSessionId).toBe("forked");
  });

  it("shows only as much of each message as the setting allows", async () => {
    const m = await mount(new FakeForks(), { fork: { excerptChars: 10 } });
    await m.actions.run(SESSION_FORK_PICK);
    await m.settle();
    expect(m.frame()).toContain("now test i");
    expect(m.frame()).not.toContain("now test it");
  });
});

const forks = (): SessionForkLink[] => [
  {
    sessionId: "s002",
    parentSessionId: "s001",
    messageId: "assistant-9",
    excerpt: "first answer",
  },
  {
    sessionId: "s003",
    parentSessionId: "s002",
    messageId: "assistant-2",
    excerpt: "all tests pass",
  },
];

describe("/tree", () => {
  it("draws the family of the current session under its root, with where each fork came from", async () => {
    const runtime = new FakeForks();
    runtime.links = forks();
    const m = await mount(runtime);
    await m.actions.run(SESSION_TREE);
    await m.settle();
    const lines = m.frame().split("\n");
    const row = (title: string): string => lines.find((line) => line.includes(title)) ?? "";
    expect(row("Session 001")).not.toContain("└");
    expect(row("Session 002")).toContain("└ Session 002");
    expect(row("Session 002")).toContain("current");
    expect(row("Session 002")).toContain("forked from “first answer”");
    expect(row("Session 003")).toContain("  └ Session 003");
    expect(m.frame()).not.toContain("Session 004");
  });

  it("opens the session chosen", async () => {
    const runtime = new FakeForks();
    runtime.links = forks();
    const m = await mount(runtime);
    await m.actions.run(SESSION_TREE);
    await m.settle();
    await m.keys("Session 003{Enter}");
    expect(runtime.served).toBe("s003");
    expect(m.client.get().activeSessionId).toBe("s003");
  });
});
