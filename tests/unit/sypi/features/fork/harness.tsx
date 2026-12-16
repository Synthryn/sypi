import { afterEach } from "vitest";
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
import { Slot } from "../../../../../apps/sypi/src/slots/slot.tsx";
import { forkFeature } from "../../../../../apps/sypi/src/features/fork/index.tsx";

export const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

/** A runtime that forks on request and serves one session at a time. */
export class FakeForks {
  readonly requests: ForkRequest[] = [];
  answer: ForkSwitch = { ok: true, sessionId: "forked", excerpt: "the reply" };
  links: SessionForkLink[] = [];
  served = "s002";
  readonly summaries: { instructions: string; material: string; role?: string }[] = [];
  readonly sent: string[] = [];
  summarize = (_id: string, request: { instructions: string; material: string; role?: string }) => {
    this.summaries.push(request);
    return Promise.resolve({ status: "answered" as const, text: "tried X, it failed" });
  };
  send = (text: string) => {
    this.sent.push(text);
    return Promise.resolve({ ok: true as const });
  };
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

export const entry = (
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

export async function mount(
  runtime: FakeForks,
  settings: Record<string, Record<string, unknown>> = {},
  bubble: readonly string[] = [],
) {
  const library = Object.assign(new FakeLibrary(fixture(4)), {
    resume: runtime.resume,
  }) as LibraryControl;
  const control = {
    library,
    fork: { fork: runtime.fork, links: runtime.list },
    handoff: { summarize: runtime.summarize },
    send: runtime.send,
  } as unknown as RuntimeControl;
  const m = await mountFeature(forkFeature({ control }), ["palette"], {
    settings,
    before: ({ slots }) => {
      // The transcript draws this slot under each message; here one bubble stands in for it.
      slots.register({
        slot: "palette",
        owner: "bubble",
        op: { kind: "add" },
        render: () => <Slot id="message.branch" props={{ ids: bubble }} />,
      });
    },
  });
  unmounts.push(() => m.view.unmount());
  m.client.switchSession("s002");
  // The session's own title comes from the catalogue, never the profile's label.
  m.client.push({ type: "session.opened", sessionId: "s002", seq: 1, title: "Old work" });
  createRuntimeAdapter(m.client).ingest({
    profile: { id: "p", label: "Work profile" },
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
