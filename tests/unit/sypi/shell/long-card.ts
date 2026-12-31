import { vi } from "vitest";
import { waiting } from "./live-client.tsx";

const numbered = (count: number, line: (at: number) => string): string =>
  Array.from({ length: count }, (_, at) => line(at + 1)).join("\n");
export const COMMAND = {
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
export const drawn = async (t: Live): Promise<string> => {
  await t.settle();
  await vi.advanceTimersByTimeAsync(1000);
  await t.settle();
  return t.view.frame();
};
/** The client with a request of `detail` waiting. */
export async function asked(
  columns: number,
  rows: number,
  detail: object,
  settings: Record<string, Record<string, unknown>> = {},
): Promise<Live> {
  const t = await waiting(
    { columns, rows },
    {
      ...settings,
      approvals: { smoothScroll: false, ...settings["approvals"] },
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

/** Long requests, each with what shows that some of it is in sight. */
export const LONG = [
  ["a command", COMMAND, /echo step-/u],
  ["a plugin's tool", TOOL, /Scope: calls of|field_/u],
] as const;

/** Whether every answer is drawn above what follows the card, and not under the card's own edge. */
function answersInside(frame: string): boolean {
  const lines = frame.split("\n");
  const deny = lines.findIndex((line) => line.includes("Deny"));
  const once = lines.findIndex((line) => line.includes("Allow once"));
  const next = lines.findIndex((line) => /working|Message SyPi/u.test(line));
  return deny >= 0 && once >= deny && next > once && !/^\s*[└╰]/u.test(lines[once - 1] ?? "");
}

/** What a long request of `detail` pushes out of the window at each of `sizes`, before and after it is opened. */
export async function lostParts(
  detail: object,
  request: RegExp,
  sizes: readonly (readonly [columns: number, rows: number])[],
): Promise<string[]> {
  const lost: string[] = [];
  for (const [columns, rows] of sizes) {
    const t = await asked(columns, rows, detail);
    for (const state of ["cut", "open"]) {
      if (state === "open") t.approvals.reveal(t.approvals.held.current ?? "");
      const frame = await drawn(t);
      const parts = [/Message SyPi/u, /Stop/u, /● runtime/u, request];
      if (!answersInside(frame)) lost.push(`the answers at ${columns}x${rows}, ${state}`);
      for (const part of parts)
        if (!part.test(frame)) lost.push(`${part.source} at ${columns}x${rows}, ${state}`);
    }
    await t.view.unmount();
  }
  return lost;
}
