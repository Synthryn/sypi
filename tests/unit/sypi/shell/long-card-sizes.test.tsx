import { expect, it, vi } from "vitest";
import { installLiveClock, waiting } from "./live-client.tsx";

installLiveClock();

const numbered = (count: number, line: (at: number) => string): string =>
  Array.from({ length: count }, (_, at) => line(at + 1)).join("\n");
const COMMAND = {
  tool: "command",
  session: true,
  scope: "this exact command",
  arguments: `command: ${numbered(60, (at) => `echo step-${at} && make target-${at}`)}\ndirectory: /work`,
};
const TOOL = {
  tool: "issue_tracker_create",
  session: true,
  runsTool: true,
  scope: "calls of issue_tracker_create with any argument in this workspace",
  arguments: numbered(40, (at) => `field_${at}: value number ${at} with some words`),
};

type Live = Awaited<ReturnType<typeof waiting>>;
const drawn = async (t: Live): Promise<string> => {
  await t.settle();
  await vi.advanceTimersByTimeAsync(1000);
  await t.settle();
  return t.view.frame();
};
/** The client with a request of `detail` waiting. */
async function asked(columns: number, rows: number, detail: object): Promise<Live> {
  const t = await waiting(
    { columns, rows },
    {
      approvals: { smoothScroll: false },
      layout: { leftSidebarMinColumns: 400, rightSidebarMinColumns: 400 },
    },
  );
  t.client.push({
    type: "approval.requested",
    sessionId: "fixture-session",
    seq: 1_000_000,
    approvalId: "approval-1",
    prompt: "",
    detail,
  } as never);
  t.client.flush();
  return t;
}

it.each([
  ["a command", COMMAND, /echo step-/u],
  ["a plugin's tool", TOOL, /Scope: calls of|field_/u],
] as const)(
  "keeps the answers, the message box and the status bar beside a long request of %s",
  async (_name, detail, request) => {
    const lost: string[] = [];
    for (const [columns, rows] of [
      [40, 18],
      [40, 20],
      [40, 24],
      [40, 27],
      [40, 30],
      [60, 24],
      [60, 30],
    ] as const) {
      const t = await asked(columns, rows, detail);
      for (const state of ["cut", "open"]) {
        if (state === "open") t.approvals.reveal(t.approvals.held.current ?? "");
        const frame = await drawn(t);
        const parts = [
          /│.*Deny.*│/u,
          /│.*Allow once.*│/u,
          /Message SyPi/u,
          /Stop/u,
          /● runtime/u,
          request,
        ];
        for (const part of parts)
          if (!part.test(frame)) lost.push(`${part.source} at ${columns}x${rows}, ${state}`);
      }
      await t.view.unmount();
    }
    expect(lost).toEqual([]);
  },
);

it("keeps every answer of a command inside the card", async () => {
  for (const columns of [100, 124]) {
    const wide = { ...COMMAND, arguments: "command: ls\ndirectory: /work" };
    const frame = await drawn(await asked(columns, 30, wide));
    // One card border to the other: nothing runs past it.
    for (const answer of ["Deny", "Always allow", "Allow for session", "Allow once"])
      expect(frame).toMatch(new RegExp(`│.*${answer}.*│`, "u"));
  }
});
