import { expect, it, vi } from "vitest";
import { installLiveClock } from "./live-client.tsx";
import { LONG, lostParts } from "./long-card.ts";

// Lays the client out as a graphics terminal gets it, where half a row of air takes a whole one.
vi.mock("../../../../apps/sypi/src/shell/graphics.tsx", async (original) => ({
  ...(await original<object>()),
  useGraphics: () => true,
}));

installLiveClock();

it.each(LONG)(
  "keeps lines of a long request of %s, its answers and the status bar in sight on pixels",
  async (_name, detail, request) => {
    expect(
      await lostParts(detail, request, [
        [40, 20],
        [80, 24],
        [100, 30],
      ]),
    ).toEqual([]);
  },
);
