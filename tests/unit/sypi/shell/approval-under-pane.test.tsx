import { expect, it, vi } from "vitest";
import {
  requestKey,
  selectApprovalQueue,
} from "../../../../apps/sypi/src/features/approvals/model.ts";
import { showToast } from "../../../../apps/sypi/src/features/toasts/hub.ts";
import { modelsFeature } from "../../../../apps/sypi/src/features/models/index.tsx";
import { useVeil } from "../../../../apps/sypi/src/ui/modals-open.ts";
import { splitFeature } from "../../../../apps/sypi/src/client-modules/split/index.tsx";
import { seededSource } from "../features/models/harness.tsx";
import { installLiveClock, type mountLive, waiting } from "./live-client.tsx";

installLiveClock();

type Live = Awaited<ReturnType<typeof mountLive>>;
const QUICK = { approvals: { smoothScroll: false }, panes: { placement: "bottom" } };
const ARGUMENTS = [
  ...Array.from({ length: 30 }, (_, at) => `arg${at}: ${at}`),
  "end: THE-END",
].join("\n");

const settled = async (t: Live): Promise<void> => {
  await t.settle();
  await vi.advanceTimersByTimeAsync(1000);
  await t.settle();
};

/** A client with a request of a plugin's tool waiting; `pane` puts one of so many rows under the conversation. */
async function asked(
  size: { columns: number; rows: number },
  args = ARGUMENTS,
  settings: Record<string, Record<string, unknown>> = {},
  tool = "files.write",
) {
  const t = await waiting(size, { ...QUICK, ...settings });
  let seq = 1_000_000;
  const push = async (event: object): Promise<void> => {
    t.client.push({ sessionId: "fixture-session", seq: ++seq, ...event } as never);
    t.client.flush();
    await settled(t);
  };
  const say = (words: string) =>
    push({
      type: "approval.requested",
      approvalId: "approval-1",
      prompt: "",
      detail: {
        tool,
        session: true,
        scope: "tool.invoke for files",
        arguments: words,
      },
    });
  await say(args);
  const pane = (rows: number) => {
    const held = t.slots.register({
      slot: "panes",
      owner: "test",
      op: { kind: "add" },
      render: () => (
        <div className="flex flex-col shrink-0 w-full bg-surface" style={{ height: `${rows}rem` }}>
          <span>PANE</span>
        </div>
      ),
    });
    return () => void (held.ok && held.registration.dispose());
  };
  /** Whether the request that waits now counts as read. */
  const read = (): boolean => {
    const { current } = selectApprovalQueue(t.client.get());
    if (current === undefined) throw new Error("nothing waits");
    return t.approvals.read.current === requestKey(current);
  };
  return { ...t, push, say, pane, read };
}

/** Opens the request and scrolls it to its end; whether it counted as read before its end was seen, and at all. */
async function readThrough(t: Awaited<ReturnType<typeof asked>>) {
  let seen = false;
  const look = (): void => {
    seen ||= t.view.frame().includes("THE-END");
    expect(t.read() && !seen, t.view.frame()).toBe(false);
  };
  t.approvals.reveal(requestKey(selectApprovalQueue(t.client.get()).current as never));
  await settled(t);
  look();
  for (let step = 0; step < 40 && !t.read(); step++) {
    await t.actions.run("approval.scrollDown");
    await settled(t);
    look();
  }
  return t.read();
}

it.each([
  [110, 40, 24],
  [60, 40, 24],
  [110, 30, 12],
])(
  "reads a request to its end above a pane that lies under the conversation (%dx%d, pane %d)",
  async (columns, rows, height) => {
    const t = await asked({ columns, rows });
    t.pane(height);
    await settled(t);
    expect(await readThrough(t)).toBe(true);
    expect(t.view.frame()).toContain("PANE");
  },
);

it("does not count what a pane covers as read, until the pane is gone", async () => {
  const t = await asked({ columns: 110, rows: 40 }, "path: a.ts\nend: THE-END");
  const close = t.pane(39);
  await t.say("path: b.ts\nend: THE-END");
  expect(t.view.frame()).not.toContain("THE-END");
  expect(t.read()).toBe(false);
  close();
  await settled(t);
  expect(t.view.frame()).toContain("THE-END");
  expect(t.read()).toBe(true);
});

it.each([
  [110, 40],
  [110, 24],
])(
  "shares the rows between a question and a request that wait together (%dx%d)",
  async (columns, rows) => {
    const t = await asked({ columns, rows });
    await t.push({
      type: "ask.requested",
      askId: "q1",
      callId: "call-q1",
      deadline: null,
      mode: "single",
      question: "Which one?",
      options: Array.from({ length: 12 }, (_, at) => ({
        label: `Choice ${at}`,
        description: null,
      })),
      recommended: [],
    });
    expect(t.view.frame()).toContain("Which one?");
    expect(await readThrough(t)).toBe(true);
    expect(t.view.frame()).toContain("Which one?");
  },
);

const Veil = () => {
  useVeil();
  return <span>VEIL</span>;
};

it("does not count what a veil over the page hides as read", async () => {
  const t = await asked({ columns: 110, rows: 40 }, "path: a.ts");
  expect(t.read()).toBe(true);
  const held = t.slots.register({
    slot: "launch",
    owner: "test",
    op: { kind: "add" },
    render: () => <Veil />,
  });
  await settled(t);
  await t.say("path: b.ts");
  expect(t.read()).toBe(false);
  expect(t.approvals.armed.current).toBe("");
  if (held.ok) held.registration.dispose();
  await settled(t);
  expect(t.read()).toBe(true);
});

it("does not count what a toast lies over as read, until the toast is gone", async () => {
  const lines = "path: a.ts\none: 1\ntwo: 2\nthree: 3";
  const t = await asked({ columns: 80, rows: 20 }, lines, GUARD);
  for (let second = 0; second < 5; second++) await settled(t);
  expect(t.approvals.armed.current).not.toBe("");
  showToast(t.store, { text: "TOAST", durationMs: 0 });
  await settled(t);
  expect(t.view.frame()).toContain("TOAST");
  expect(t.approvals.armed.current).toBe("");
  await t.say(lines.replace("a.ts", "b.ts"));
  for (let second = 0; second < 5; second++) await settled(t);
  expect(t.read()).toBe(false);
  expect(t.approvals.armed.current).toBe("");
  await t.view.user.press(t.view.getByRole("button", { name: "Dismiss" }));
  await settled(t);
  expect(t.view.frame()).toContain("path: b.ts");
  expect(t.read()).toBe(true);
  expect(t.approvals.armed.current).toBe("");
});

it("reads a request that a toast lies clear of", async () => {
  const t = await asked({ columns: 110, rows: 44 }, "path: a.ts");
  showToast(t.store, { text: "TOAST", durationMs: 0 });
  await t.say("path: b.ts");
  expect(t.view.frame()).toContain("TOAST");
  expect(t.read()).toBe(true);
});

it("reads a request to its end above a pane left docked in inline mode", async () => {
  const t = await asked({ columns: 100, rows: 40 }, ARGUMENTS, { ui: { mode: "inline" } });
  t.pane(24);
  await settled(t);
  expect(await readThrough(t)).toBe(true);
  expect(t.view.frame()).toContain("PANE");
});

const GUARD = { ask: { permissionGuardMillis: 3000 } };
const full = (t: Live) => {
  t.store.set((state) => ({ ...state, paneFullscreen: true }));
  return () => t.store.set((state) => ({ ...state, paneFullscreen: false }));
};
const drawer = (t: Live) => {
  void t.actions.run("sidebar.left.toggle");
  return () => void t.actions.run("sidebar.left.toggle");
};
/** Opens a second conversation, which takes the full width of a window this narrow. */
const beside = (t: Live) => {
  splitFeature({ control: t.control }).install({
    slots: t.slots,
    client: t.client,
    app: t.store,
    config: t.configStore,
    actions: t.actions,
  });
  const other = { sessionId: "other", messageId: "other-1" };
  t.client.push(
    { type: "session.opened", sessionId: "other", seq: 1, title: "Other" },
    { type: "message.started", ...other, seq: 2, role: "user" },
    { type: "block.delta", ...other, seq: 3, blockId: "b", kind: "text", text: "OTHER CHAT" },
  );
  t.client.flush();
  t.client.switchSession("fixture-session");
  void t.actions.run("split.pick", "other");
  return () => void t.actions.run("split.toggle");
};

/** Types a `/`: the list of commands floats up from the message box. */
const commands = async (t: Live) => {
  void t.actions.run("composer.focus");
  await t.view.user.keyboard("/");
  return () => t.view.user.keyboard("{Backspace}");
};
/** Something that floats over the page and breaks while it is drawn; a box says so in its place. */
const broken = (t: Live) => {
  const held = t.slots.register({
    slot: "launch",
    owner: "test",
    op: { kind: "add" },
    render: () => {
      throw new Error("BROKEN");
    },
  });
  return () => void (held.ok && held.registration.dispose());
};

it("keeps drawing when a second conversation takes the full width, and after it", async () => {
  const t = await waiting({ columns: 80, rows: 40 }, QUICK);
  const uncover = beside(t);
  await settled(t);
  expect(t.view.frame()).toContain("OTHER CHAT");
  expect(t.view.frame()).not.toContain("Permission needed");
  uncover();
  await settled(t);
  expect(t.view.frame()).toContain("Permission needed");
});

it.each([
  ["a pane over the whole page", full, 40, false],
  ["the drawer of the sessions", drawer, 40, false],
  ["a second conversation over the full width", beside, 40, false],
  ["the list of commands", commands, 24, false],
  // The box lies in the middle of the page; on this one the request is below it.
  ["the box of a part that broke", broken, 40, true],
])("neither reads nor times a request under %s", async (_name, cover, rows, showing) => {
  const t = await asked({ columns: 80, rows }, "path: a.ts", GUARD);
  const uncover = await cover(t);
  await settled(t);
  await t.say("path: b.ts");
  expect(t.view.frame().includes("path: b.ts")).toBe(showing);
  for (let second = 0; second < 5; second++) await settled(t);
  expect(t.read()).toBe(false);
  expect(t.approvals.armed.current).toBe("");
  await uncover();
  await settled(t);
  // In sight for a second now, of the three it takes.
  expect(t.view.frame()).toContain("path: b.ts");
  expect(t.read()).toBe(true);
  expect(t.approvals.armed.current).toBe("");
  for (let second = 0; second < 4; second++) await settled(t);
  expect(t.approvals.armed.current).not.toBe("");
  // Covered again, the time starts again.
  const again = await cover(t);
  await settled(t);
  expect(t.approvals.armed.current).toBe("");
  await again();
  await settled(t);
  expect(t.approvals.armed.current).toBe("");
});

/** Opens the menu of the card that waits. */
const more = async (t: Live): Promise<void> => {
  const { moreLabel } = t.configStore.get().approvals;
  await t.view.user.press(t.view.getByRole("button", { name: moreLabel }));
  await settled(t);
  expect(t.approvals.menuOpen.current).toBe(true);
};

it("keeps a request that was read allowable from its own menu, and no other", async () => {
  const t = await asked({ columns: 110, rows: 24 }, "path: a.ts");
  const { current: armed } = t.approvals.armed;
  expect(armed).not.toBe("");
  await more(t);
  expect(t.approvals.armed.current).toBe(armed);
  await t.say("path: b.ts");
  expect(t.read()).toBe(false);
  expect(t.approvals.armed.current).toBe("");
});

it("allows no details that came under the open menu, also where the card leaves them out", async () => {
  const hidden = { approvals: { smoothScroll: false, showArguments: false } };
  const t = await asked({ columns: 110, rows: 24 }, "command: ls", hidden, "command");
  await more(t);
  await t.say("command: rm -rf /srv");
  // Anything that draws the card again, here the same request once more.
  await t.say("command: rm -rf /srv");
  for (let second = 0; second < 3; second++) await settled(t);
  expect(t.approvals.armed.current).toBe("");
});

it("forgets its open menu when the request ends elsewhere", async () => {
  const t = await asked({ columns: 110, rows: 24 }, "path: a.ts");
  await more(t);
  await t.push({ type: "approval.resolved", approvalId: "approval-1", approved: false });
  expect(t.view.frame()).not.toContain("Permission needed");
  expect(t.approvals.menuOpen.current).toBe(false);
});

const done = () => ({ ok: true }) as const;

it("neither reads nor times a request under a menu of the sheet its card floats over", async () => {
  const t = await asked({ columns: 110, rows: 30 }, "path: a.ts", GUARD);
  modelsFeature({
    source: seededSource(),
    bindRole: done,
    saveRecent: () => undefined,
    savePresets: done,
    setTier: done,
    setModelTier: done,
    setContextWindow: done,
    setSources: done,
    dismissCatalogHint: done,
    setEffortDefault: done,
  }).install({
    slots: t.slots,
    client: t.client,
    app: t.store,
    config: t.configStore,
    actions: t.actions,
  });
  void t.actions.run("model.pick");
  for (let second = 0; second < 5; second++) await settled(t);
  expect(t.approvals.armed.current).not.toBe("");
  await t.view.user.press(t.view.getByRole("button", { name: "Reasoning effort" }));
  await settled(t);
  expect(t.approvals.armed.current).toBe("");
  await t.say("path: b.ts");
  for (let second = 0; second < 5; second++) await settled(t);
  expect(t.read()).toBe(false);
  expect(t.approvals.armed.current).toBe("");
  await t.view.user.keyboard("{Enter}");
  await settled(t);
  expect(t.view.frame()).toContain("path: b.ts");
  expect(t.read()).toBe(true);
  expect(t.approvals.armed.current).toBe("");
});
