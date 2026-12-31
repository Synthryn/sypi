import { expect, it } from "vitest";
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

it("keeps every answer of a command inside the card", async () => {
  for (const columns of [100, 124]) {
    const wide = { ...COMMAND, arguments: "command: ls\ndirectory: /work" };
    const frame = await drawn(await asked(columns, 30, wide));
    // One card border to the other: nothing runs past it.
    for (const answer of ["Deny", "Always allow", "Allow for session", "Allow once"])
      expect(frame).toMatch(new RegExp(`│.*${answer}.*│`, "u"));
  }
});
