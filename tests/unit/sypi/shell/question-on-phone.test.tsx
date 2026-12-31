import { describe, expect, it, vi } from "vitest";
import { selectApprovalQueue } from "../../../../apps/sypi/src/features/approvals/model.ts";
import { configWith } from "../features/testing.tsx";
import { installLiveClock, mountLive, play } from "./live-client.tsx";

installLiveClock();

const plain = (...labels: string[]) => labels.map((label) => ({ label, description: null }));
const PACKAGES = ["pnpm", "npm", "yarn"];
const PLUGIN = { id: "sypi-goal", origin: "registry.example/goal" };

const QUESTION = {
  question: "Which package manager should the project use?",
  options: PACKAGES.map((label) => ({
    label,
    description: "Fast installs and a strict, shared store.",
  })),
  recommended: ["pnpm"],
};

const PERMISSION = {
  question: "Allow this package to keep working on the goal until its budget is spent?",
  options: plain("Deny", "Allow once", "Allow for this session"),
  recommended: ["Deny"],
  origin: PLUGIN,
};

const SETTING = {
  question: "Change the setting ask.timeoutSeconds to 300?",
  options: plain("Decline", "Until SyPi restarts", "Save to my settings"),
  recommended: ["Decline"],
  change: { key: "ask.timeoutSeconds", value: "300" },
};

const DIALOG = { ...QUESTION, callId: "dialog-1", origin: PLUGIN };

/** The client's screen once `asked` waits alone and the message box has made way for it. */
async function screenOf(columns: number, rows: number, asked: object) {
  const t = await mountLive({ columns, rows });
  const first = () => selectApprovalQueue(t.client.get()).current?.id;
  await play(() => first() !== undefined);
  let seq = 1_000_000;
  const push = async (event: object): Promise<void> => {
    t.client.push({ sessionId: "fixture-session", seq: ++seq, ...event } as never);
    t.client.flush();
    await t.settle();
    await vi.advanceTimersByTimeAsync(2500);
    await t.settle();
  };
  await push({ type: "approval.resolved", approvalId: first(), approved: false });
  await push({
    type: "ask.requested",
    askId: "q1",
    callId: "call-q1",
    mode: "single",
    deadline: null,
    ...asked,
  });
  return t;
}

const screen = async (columns: number, rows: number, asked: object): Promise<string> =>
  (await screenOf(columns, rows, asked)).view.frame();

/** Which of `words` are on no row between the two side borders of a card. */
const outside = (frame: string, words: readonly string[]): string[] => {
  const inside = frame.split("\n").filter((line) => /^\s*│.*│\s*$/u.test(line));
  return words.filter((word) => !inside.some((line) => line.includes(word)));
};

const SIZES = [
  { columns: 30, rows: 12 },
  { columns: 30, rows: 20 },
  ...[12, 14, 16, 20, 24, 30].flatMap((rows) => [
    { columns: 40, rows },
    { columns: 60, rows },
  ]),
];

describe.each(SIZES)("a card at $columns x $rows", ({ columns, rows }) => {
  it("holds a question, its answers and the time left, and says when choices are hidden", async () => {
    const frame = await screen(columns, rows, { ...QUESTION, deadline: Date.now() + 90_000 });
    expect(outside(frame, ["Which package manager", "Skip", "Submit"]), frame).toEqual([]);
    expect(frame).toMatch(/Answers.* \d:\d\d|Answers.*…\s*\d:\d\d/u);
    const all = PACKAGES.every((label) => new RegExp(`\\b${label}\\b`, "u").test(frame));
    expect(all || frame.includes(configWith({}).pluginViews.moreBelow), frame).toBe(true);
  });

  it("holds a plugin's question with who asks", async () => {
    const frame = await screen(columns, rows, DIALOG);
    const { showRest } = configWith({}).pluginViews;
    const answer = frame.includes(showRest) ? showRest : "Submit";
    const words = ["sypi-goal", "Which package manager", "Skip", answer];
    expect(outside(frame, words), frame).toEqual([]);
  });

  it.each([
    ["permission", PERMISSION],
    ["settings change", SETTING],
  ])("holds every answer of a %s", async (_, asked) => {
    const frame = await screen(columns, rows, asked);
    const rest = configWith({}).pluginViews.showRest;
    // Until all of it was read, the last button shows the rest instead.
    const answers = asked.options.map(({ label }) => label);
    if (frame.includes(rest)) answers.splice(-1, 1, rest);
    // The narrowest card cuts the longest label.
    const labels = answers.map((label) => label.slice(0, 14));
    expect(outside(frame, labels), frame).toEqual([]);
  });

  it("can be allowed once it was read, in the whole client", async () => {
    const t = await screenOf(columns, rows, PERMISSION);
    const { showRest } = configWith({}).pluginViews;
    // The fixture never asked this, so it refuses the answer it got.
    const answered = (): boolean => /Not sent|no longer/u.test(t.view.frame());
    for (let press = 0; press < 60 && !answered(); press++) {
      const name =
        t.view.queryByRole("button", { name: showRest }) === null ? /^Allow for this/u : showRest;
      await t.view.user.press(t.view.getByRole("button", { name }));
      await t.settle();
      if (answered()) break;
      await vi.advanceTimersByTimeAsync(1100);
      await t.settle();
    }
    expect(answered(), t.view.frame()).toBe(true);
  });
});
