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

it("keeps every answer of a command inside the card", async () => {
  for (const columns of [100, 124]) {
    const wide = { ...COMMAND, arguments: "command: ls\ndirectory: /work" };
    const frame = await drawn(await asked(columns, 30, wide));
    // One card border to the other: nothing runs past it.
    for (const answer of ["Deny", "Always allow", "Allow for session", "Allow once"])
      expect(frame).toMatch(new RegExp(`│.*${answer}.*│`, "u"));
  }
});
