import { expect, it } from "vitest";
import { changePreview } from "../../../../packages/runtime/src/service/approval-preview.ts";
import { useMetrics } from "../../../../apps/sypi/src/ui/metrics.ts";
import { installLiveClock } from "./live-client.tsx";
import { asked, COMMAND, drawn, LONG, lostParts } from "./long-card.ts";

installLiveClock();

it.each(LONG)(
  "keeps the answers, the message box and the status bar beside a long request of %s",
  async (_name, detail, request) => {
    expect(
      await lostParts(detail, request, [
        [40, 18],
        [40, 20],
        [40, 24],
        [40, 27],
        [40, 30],
        [60, 24],
        [60, 30],
      ]),
    ).toEqual([]);
  },
);

it("shows lines of an edit in a short narrow window, not its key hints", async () => {
  const before = Array.from({ length: 30 }, (_, at) => `line ${at}\n`).join("");
  const after = before.replace("line 2\n", "TWO\n").replace("line 14\n", "FOURTEEN\n");
  const diff = changePreview("src/app.ts", before, after);
  const t = await asked(40, 20, {
    tool: "edit",
    scope: "edits to src/app.ts",
    arguments: "",
    diff,
  });
  const frame = await drawn(t);
  expect(frame).toMatch(/│.*Deny.*Apply 2 of 2.*│/u);
  expect(frame.match(/│.*(?:line \d+|TWO)\s*│/gu)?.length).toBeGreaterThanOrEqual(3);
});

it("keeps every answer of a command inside the card", async () => {
  for (const columns of [100, 124]) {
    const wide = { ...COMMAND, arguments: "command: ls\ndirectory: /work" };
    const frame = await drawn(await asked(columns, 30, wide));
    // One card border to the other: nothing runs past it.
    for (const answer of ["Deny", "Always allow", "Allow for session", "Allow once"])
      expect(frame).toMatch(new RegExp(`│.*${answer}.*│`, "u"));
  }
});

it("lowers the message box's controls only while a card waits, and no others", async () => {
  const t = await asked(40, 20, COMMAND);
  const tall: Record<string, boolean> = {};
  const Probe = ({ at }: { readonly at: string }) => {
    tall[at] = useMetrics().touch;
    return null;
  };
  for (const at of ["session.pills", "composer"] as const)
    t.slots.register({
      slot: at,
      owner: "test",
      op: { kind: "add" },
      render: () => <Probe at={at} />,
    });
  await drawn(t);
  expect(tall).toEqual({ "session.pills": true, composer: false });
  t.client.push({
    type: "approval.resolved",
    sessionId: "fixture-session",
    seq: 1_000_001,
    approvalId: "approval-1",
    approved: false,
  } as never);
  t.client.flush();
  await drawn(t);
  expect(tall).toEqual({ "session.pills": true, composer: true });
});

it.each([
  [40, 20, { approvals: { once: "Allow this one time only" } }],
  [80, 24, { ui: { touch: true } }],
  [100, 30, { ui: { touch: true } }],
])(
  "keeps Deny a row away from an answer under it for a finger (%dx%d)",
  async (columns, rows, settings) => {
    const near: string[] = [];
    let wrapped = 0;
    for (const [name, detail] of LONG) {
      const t = await asked(columns, rows, detail, settings);
      const lines = (await drawn(t)).split("\n");
      const deny = lines.findIndex((line) => line.includes("Deny"));
      const allows = lines.flatMap((line, at) =>
        /Allow (?:once|for|this)|Always/u.test(line) ? [at] : [],
      );
      if (deny < 0 || allows.length === 0) near.push(`${name}: an answer is gone`);
      if (allows.some((at) => Math.abs(at - deny) === 1)) near.push(name);
      if (allows.some((at) => at !== deny)) wrapped++;
      await t.view.unmount();
    }
    expect(near).toEqual([]);
    expect(wrapped).toBeGreaterThan(0);
  },
);
