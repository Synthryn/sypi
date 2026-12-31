import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  node,
  type PublicClientNode,
} from "../../../../../packages/protocol/src/public-session-nodes.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { viewPage } from "../../../../../apps/sypi/src/client-extensions/view-page.tsx";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import {
  delivery,
  fakeViews,
  startConversation,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";
import { mountShell } from "../../shell/testing.tsx";
import { GUARDED, pause, SMALL, unseenWhenGranted, words } from "../../ui/reading.ts";

let stop: (() => Promise<void>) | undefined;
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(async () => {
  await stop?.();
  stop = undefined;
  vi.useRealTimers();
});

const text = (nodeId: string, body: string): PublicClientNode => ({
  kind: "text",
  nodeId,
  text: body,
});
const APPROVE = {
  kind: "button",
  nodeId: "approve",
  label: "Approve",
  approves: true,
} as const satisfies PublicClientNode;
const FIELD = { kind: "input", nodeId: "note", label: "Note", value: "", maxBytes: 200 } as const;

/** What a package asks approval for, as a plan or a staged change is drawn: words, then the answers. */
const asking = (...children: PublicClientNode[]): PublicClientNode => ({
  kind: "group",
  nodeId: "root",
  label: "Rework login",
  children: [...children, APPROVE, { kind: "button", nodeId: "revise", label: "Revise" }],
});

const ALL = words(140);
const steps = (from: number, to: number): string => ALL.slice(from, to).join(" ");
const LONG = asking(
  text("status", steps(0, 20)),
  {
    kind: "group",
    nodeId: "steps",
    label: "Steps",
    children: [text("s0", steps(20, 50)), text("s1", `\`\`\`sh\n${steps(50, 70)}\n\`\`\``)],
  },
  { kind: "code", nodeId: "code", language: "sh", text: steps(70, 90) },
  {
    kind: "table",
    nodeId: "table",
    columns: [
      { label: "File", align: "left" },
      { label: "Why", align: "left" },
    ],
    rows: [["a.ts", steps(90, 105)]],
  },
  {
    kind: "diff",
    nodeId: "diff",
    label: "b.ts",
    text: `-old\n+${steps(105, 120)}`,
  },
  {
    kind: "badges",
    nodeId: "badges",
    items: ALL.slice(120, 130).map((label) => ({ label, tone: "info" as const })),
  },
  text("payload:x", steps(130, 140)),
  FIELD,
);
const SHORT = asking(text("s0", "Change the check"));

/** The feature in the whole app, its one panel asking for approval of `root`. */
async function mount(
  root: PublicClientNode,
  columns: number,
  rows: number,
  settings: Record<string, Record<string, unknown>> = {},
) {
  const fake = fakeViews();
  const t = await mountShell(
    [pluginViewsFeature({ views: fake.views })],
    { ...GUARDED, ...settings },
    { columns, rows },
  );
  stop = t.stop;
  startConversation({
    client: t.client,
    emit: (...events) => {
      t.client.push(...events);
      t.client.flush();
    },
  });
  let revision = 0;
  const publish = async (next: PublicClientNode): Promise<void> => {
    revision++;
    const id = String(revision);
    fake.set({
      deliveries: [
        delivery({ root: next, packageId: "files", deliveryId: `d${id}`, revision: id }),
      ],
    });
    await t.settle();
  };
  await publish(root);
  await pause();
  const sent = (): string[] => fake.actions.map(({ nodeId, value }) => `${nodeId} ${value.kind}`);
  return { ...t, fake, publish, sent };
}
type Mounted = Pick<Awaited<ReturnType<typeof mount>>, "view" | "fake">;

/** Tabs to where the panel's button shows and presses it there, then reads on with Enter; the words never on screen. */
async function unseen(t: Mounted, all: readonly string[]): Promise<string[]> {
  let frames = t.view.frame();
  const rest = { name: /^Show rest$/u };
  for (let tabs = 0; tabs < 20 && t.view.getByRole("button", rest).row === null; tabs++) {
    await t.view.user.keyboard("{Tab}");
    frames += t.view.frame();
  }
  await t.view.user.press(t.view.getByRole("button", rest));
  const left = await unseenWhenGranted(t, all, () => t.fake.actions.length > 0);
  return left.filter((word) => !frames.includes(word));
}

describe.each(["full", "minimal", "zen"])(
  "a panel's button that approves what it says, in %s",
  (mode) => {
    it.each(SMALL)("is sent only once all of it was shown, at %i x %i", async (columns, rows) => {
      const t = await mount(LONG, columns, rows, { ui: { mode } });
      expect(await unseen(t, ALL)).toEqual([]);
      expect(t.sent()).toEqual(["approve press"]);
    });

    it("takes one press where all of it fits", async () => {
      const t = await mount(SHORT, 100, 30, { ui: { mode } });
      await t.view.user.press(t.view.getByRole("button", { name: /^Approve$/u }));
      expect(t.sent()).toEqual(["approve press"]);
    });
  },
);

const hide = (said: string): string => `${said}\u200B\u{E0041}`;

it("writes out characters that would not show, wherever the view says them", async () => {
  const all = ["heading", "words", "code", "cell", "badge", "file", "line"];
  const t = await mount(
    asking(
      { kind: "group", nodeId: "g", label: hide("heading"), children: [text("s", hide("words"))] },
      { kind: "code", nodeId: "code", language: "sh", text: hide("code") },
      {
        kind: "table",
        nodeId: "table",
        columns: [{ label: "File", align: "left" }],
        rows: [[hide("cell")]],
      },
      { kind: "badges", nodeId: "badges", items: [{ label: hide("badge"), tone: "info" }] },
      { kind: "diff", nodeId: "diff", label: hide("file"), text: `-old\n+${hide("line")}` },
    ),
    100,
    60,
  );
  for (const said of all) expect(t.view.frame()).toContain(`${said}⟨U+200B⟩⟨U+E0041⟩`);
});

it("asks above the message box when its package is docked in a sidebar, where all of it can be shown", async () => {
  const t = await mount(LONG, 160, 30, { pluginViews: { dockedPanels: "files" } });
  expect(await unseen(t, ALL)).toEqual([]);
  expect(t.sent()).toEqual(["approve press"]);
  await t.publish(text("done", "Approved"));
  expect(t.slots.resolve("sidebar.left").map(({ owner }) => owner)).toContain("plugin-views");
});

it("starts unread again when other words are drawn under the finger", async () => {
  const t = await mount(SHORT, 80, 24);
  await t.publish(LONG);
  await t.view.user.keyboard("{Tab}");
  await pause();
  expect(t.view.queryByRole("button", { name: /^Approve$/u })).toBeNull();
  await unseen(t, ALL);
  expect(t.sent()).toEqual(["approve press"]);
});

it("does not approve a view that was replaced after the press", async () => {
  const t = await mount(asking(text("s0", "Change the check"), FIELD), 100, 40);
  // The typed note goes first, and the package answers it with a view that says something else.
  const { views } = t.fake;
  const send = views.action.bind(views);
  vi.spyOn(views, "action").mockImplementation(async (request) => {
    const done = await send(request);
    if (request.nodeId === "note") await t.publish(asking(text("s0", "Delete everything"), FIELD));
    return done;
  });
  const field = t.view.getByRole("textbox");
  await t.view.user.type(field, "hi");
  await t.view.user.press(t.view.getByRole("button", { name: /^Approve$/u }));
  await pause();
  expect(t.sent()).toEqual(["note input"]);
  expect(t.view.frame()).toContain("Delete everything");
  expect(t.view.frame()).toContain("Action unavailable");
  await t.view.user.press(t.view.getByRole("button", { name: /^Approve$/u }));
  expect(t.sent()).toEqual(["note input", "approve press"]);
});

it.each(SMALL)(
  "is sent from a page only once all of it was shown, at %i x %i",
  async (columns, rows) => {
    const fake = fakeViews();
    fake.set({ deliveries: [delivery({ root: LONG, packageId: "files" })] });
    const page: Feature = {
      id: "page",
      install(context) {
        const body = viewPage({
          context,
          views: fake.views,
          dataRoot: undefined,
          pkg: "files",
          view: "view",
          title: "Files",
        });
        body.onOpen?.();
        const drawn = context.slots.register({
          slot: "transcript",
          owner: "page",
          op: { kind: "replace" },
          render: () => body.render({ close: () => undefined }),
        });
        if (!drawn.ok) throw new Error("no page");
        return () => {
          drawn.registration.dispose();
          body.onClose?.();
        };
      },
    };
    const t = await mountShell([page], GUARDED, { columns, rows });
    stop = t.stop;
    await pause();
    const left = await unseen({ ...t, fake }, ALL);
    expect(left).toEqual([]);
    expect(fake.actions.map(({ nodeId }) => nodeId)).toEqual(["approve"]);
  },
);

it("is accepted from a package as `true` alone, beside a button's other fields", () => {
  const full = { ...APPROVE, icon: "check", selected: false, emphasis: "danger" } as const;
  expect(node(APPROVE)).toEqual(APPROVE);
  expect(node(full)).toEqual(full);
  for (const approves of [false, "yes", undefined])
    expect(() => node({ ...APPROVE, approves })).toThrow("invalid public session contract");
});
