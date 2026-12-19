import { afterEach, describe, expect, it } from "vitest";
import { keyBindings } from "../../../../../apps/sypi/src/actions/defaults.ts";
import type { UiEvent } from "../../../../../apps/sypi/src/state/events.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { configWith, mountFeature } from "../testing.tsx";
import {
  createTranscriptFeature,
  NEXT_TURN_ACTION,
  PREVIOUS_TURN_ACTION,
} from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { outline, OUTLINE_OPEN } from "../../../../../apps/sypi/src/features/outline/index.tsx";

const S = "s1";
let seq = 0;
const turn = (n: number): UiEvent[] => [
  { sessionId: S, seq: ++seq, type: "message.started", messageId: `u${n}`, role: "user" },
  {
    sessionId: S,
    seq: ++seq,
    type: "block.delta",
    messageId: `u${n}`,
    blockId: `ub${n}`,
    text: `question ${n}\nsecond line`,
  },
  { sessionId: S, seq: ++seq, type: "message.started", messageId: `a${n}`, role: "assistant" },
  {
    sessionId: S,
    seq: ++seq,
    type: "block.delta",
    messageId: `a${n}`,
    blockId: `ab${n}`,
    text: `answer ${n}`,
  },
  ...(n % 2 === 0
    ? ([
        {
          sessionId: S,
          seq: ++seq,
          type: "toolcall.started",
          messageId: `a${n}`,
          toolCallId: `t${n}`,
          name: "read",
          input: "{}",
        },
      ] as const)
    : []),
];

const both: Feature = {
  id: "transcript-and-outline",
  install(context) {
    const undo = [createTranscriptFeature().install(context), outline.install(context)];
    return () => {
      for (const step of undo.toReversed()) step();
    };
  },
};

const chords = (config: ReturnType<typeof configWith>): string[] =>
  keyBindings(config)
    .filter((binding) => binding.id.endsWith("Turn"))
    .flatMap((binding) => [...binding.keys]);

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  seq = 0;
  mounted = await mountFeature(both, ["transcript", "palette", "sidebar.right"], {
    settings,
    columns: 100,
    rows: 24,
  });
  mounted.client.switchSession(S);
  mounted.emit(
    { sessionId: S, seq: ++seq, type: "session.opened", title: "t" },
    ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap(turn),
  );
  await mounted.settle();
  return mounted;
}
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("outline", () => {
  it("lists each request's first line with its tool count; Down and Enter scroll to one", async () => {
    const { view, actions, settle } = await mount();
    expect(view.frame()).not.toContain("question 2");
    await actions.run(OUTLINE_OPEN);
    await settle();
    expect(view.frame()).toContain("2. question 2");
    expect(view.frame()).toContain("1 tool");
    await view.user.keyboard("{ArrowDown}{Enter}");
    await settle();
    expect(view.frame()).toContain("answer 2");
    expect(view.frame()).not.toContain("2. question 2");
  });

  it("lists the reply's headings under their request, outside code, and jumps to the reply", async () => {
    const { view, actions, emit, settle } = await mount();
    emit(
      { sessionId: S, seq: ++seq, type: "message.started", messageId: "u9", role: "user" },
      {
        sessionId: S,
        seq: ++seq,
        type: "block.delta",
        messageId: "u9",
        blockId: "ub9",
        text: "plan it",
      },
      { sessionId: S, seq: ++seq, type: "message.started", messageId: "a9", role: "assistant" },
      {
        sessionId: S,
        seq: ++seq,
        type: "block.delta",
        messageId: "a9",
        blockId: "ab9",
        text: "## Plan\nfirst\n```sh\n# not a heading\n```\n### Tests ###\nlast",
      },
    );
    await settle();
    await actions.run(OUTLINE_OPEN);
    await settle();
    // The card is narrower than the transcript, so read only the columns between its top corners.
    const lines = view.frame().split("\n");
    const top = lines.findIndex((line) => line.includes("Outline"));
    const from = lines[top]?.indexOf("\u2597") ?? -1;
    const to = lines[top]?.lastIndexOf("\u2596") ?? -1;
    const card = lines
      .slice(top, top + 14)
      .map((line) => line.slice(from, to + 1))
      .join("\n");
    expect(card).toMatch(/9\. plan it[^]*Plan[^]*Tests/u);
    expect(card).not.toContain("not a heading");
    expect(card).not.toContain("Tests ###");
    await view.user.keyboard("{ArrowUp}{Enter}");
    await settle();
    expect(view.frame()).not.toContain("9. plan it");
    expect(view.frame()).toContain("last");
  });

  it("Escape closes it without moving the transcript", async () => {
    const { view, actions, settle } = await mount();
    await actions.run(OUTLINE_OPEN);
    await settle();
    await view.user.keyboard("{Escape}");
    await settle();
    expect(view.frame()).not.toContain("2. question 2");
    expect(view.frame()).toContain("answer 8");
  });

  it("shows the sidebar module only when asked, from the configured number of turns", async () => {
    const { view, config, settle } = await mount();
    expect(view.frame()).not.toContain("1. question 1");
    config.set(configWith({ outline: { sidebar: true } }));
    await settle();
    expect(view.frame()).toContain("1. question 1");
    config.set(configWith({ outline: { sidebar: true, minTurns: 9 } }));
    await settle();
    expect(view.frame()).not.toContain("1. question 1");
  });

  it("lists only the newest turns in the sidebar and says how many it left out", async () => {
    const { view } = await mount({ outline: { sidebar: true, sidebarMax: 5 } });
    expect(view.frame()).toContain("… 3 earlier");
    expect(view.frame()).toContain("8. question 8");
    expect(view.frame()).not.toContain("3. question 3");
  });

  it("pressing a sidebar entry scrolls the transcript to that turn", async () => {
    const { view, settle } = await mount({ outline: { sidebar: true } });
    expect(view.frame()).not.toContain("answer 3");
    await view.user.press(view.getByText("3. question 3"));
    await settle();
    expect(view.frame()).toContain("answer 3");
  });

  it("the preview length and labels are settings", async () => {
    const { view, config, actions, settle } = await mount({ outline: { sidebar: true } });
    config.set(
      configWith({
        outline: { sidebar: true, previewChars: 8, title: "Turns", toolLabel: "1 call" },
      }),
    );
    await settle();
    expect(view.frame()).toContain("1. questio…");
    expect(view.frame()).toContain("Turns");
    await actions.run(OUTLINE_OPEN);
    await settle();
    expect(view.frame()).toContain("1 call");
  });

  it("turning it off removes the command", async () => {
    const { actions, config, settle } = await mount();
    expect(actions.get(OUTLINE_OPEN)).toBeDefined();
    config.set(configWith({ outline: { enabled: false } }));
    await settle();
    expect(actions.get(OUTLINE_OPEN)).toBeUndefined();
  });
});

describe("turn keys", () => {
  it("move to the previous and next request and past the last one back to the live end", async () => {
    const { view, actions, settle } = await mount();
    expect(view.frame()).toContain("answer 8");
    await actions.run(PREVIOUS_TURN_ACTION);
    await settle();
    const before = view.frame();
    await actions.run(PREVIOUS_TURN_ACTION);
    await settle();
    expect(view.frame()).not.toBe(before);
    await actions.run(NEXT_TURN_ACTION);
    await settle();
    expect(view.frame()).toBe(before);
    for (let i = 0; i < 12; i++) await actions.run(NEXT_TURN_ACTION);
    await settle();
    expect(view.frame()).toContain("answer 8");
  });

  it("are keyed in the shipped keymap, so the key settings can rebind them", () => {
    expect(chords(configWith({}))).toEqual(["ctrl+pageup", "ctrl+pagedown"]);
    const moved = configWith({
      actions: { keymap: { "transcript.nextTurn": { keys: ["alt+j"] } } },
    });
    expect(chords(moved)).toEqual(["ctrl+pageup", "alt+j"]);
  });
});
