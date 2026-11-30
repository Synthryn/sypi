import { afterEach, expect, it } from "vitest";
import type { Feature } from "../features/feature.ts";
import { mountShell } from "./testing.tsx";

const lines = (name: string, count: number) => (): React.ReactElement => (
  <div className="flex flex-col">
    {Array.from({ length: count }, (_, i) => (
      <span key={i}>{`${name}${i}`}</span>
    ))}
  </div>
);

/** The landing's heaviest content: artwork rows, a tall composer, a dashboard under it and an open panel. */
const crowd = (composerRows: number): Feature => ({
  id: "status-row",
  install: ({ slots, app }) => {
    const owned = [
      slots.register({
        slot: "composer",
        owner: "status-row",
        op: { kind: "replace" },
        render: lines("COMPOSER", composerRows) as never,
      }),
      slots.register({
        slot: "hero.below",
        owner: "status-row",
        op: { kind: "add" },
        render: lines("BELOW", 30) as never,
      }),
      slots.register({
        slot: "plugin.views",
        owner: "status-row",
        op: { kind: "add" },
        render: lines("PANEL", 30) as never,
      }),
    ];
    app.set((state) => ({
      ...state,
      stage: { progress: 0, composerWidth: 60, belowShare: 30, below: true, artRows: 12 },
    }));
    return () => {
      for (const item of owned) if (item.ok) item.registration.dispose();
    };
  },
});

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

it.each([
  [150, 44, 1],
  [150, 44, 8],
  [45, 60, 1],
  [45, 60, 12],
  [80, 24, 6],
  [100, 38, 3],
])(
  "the status row is the window's last row at %sx%s with a %s-row composer",
  async (columns, rows, composerRows) => {
    mounted = await mountShell([crowd(composerRows)], {}, { columns, rows });
    await mounted.settle();
    const frame = mounted.view.frame().split("\n");
    expect(frame.length).toBe(rows);
    expect(frame.at(-1)).toContain("STATUS");
  },
);
