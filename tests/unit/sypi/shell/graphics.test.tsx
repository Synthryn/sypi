import type * as Sytui from "@synthryn/sytui";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GraphicsProvider, useGraphics } from "../../../../apps/sypi/src/shell/graphics.tsx";
import { useBarRule } from "../../../../apps/sypi/src/ui/bar-rule.tsx";
import { mountShell } from "./testing.tsx";

// What the library reports about the terminal, set by each test and changed as it would be.
const terminal = vi.hoisted(() => {
  let renderer = "kitty";
  const listeners = new Set<() => void>();
  return {
    get: () => renderer,
    set: (next: string) => {
      renderer = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock("@synthryn/sytui", async (original) => {
  const actual = await original<typeof Sytui>();
  return {
    ...actual,
    useEnvironment: () => {
      const real = actual.useEnvironment();
      const renderer = useSyncExternalStore(terminal.subscribe, terminal.get);
      return {
        ...real,
        // Not yet proven by a probe: the route laid out for is all that counts.
        graphics: { renderer: { value: renderer, confidence: "inferred" } },
      };
    },
  };
});

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
beforeEach(() => terminal.set("kitty"));
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

const layouts: boolean[] = [];
function Probe() {
  const graphics = useGraphics();
  const { rule } = useBarRule();
  if (layouts.at(-1) !== graphics) layouts.push(graphics);
  return <span>{`${graphics ? "PIXELS" : "CELLS"} ${rule === null ? "border" : "overlay"}`}</span>;
}

async function mount() {
  layouts.length = 0;
  const size = { columns: 100, rows: 30, renderer: "kitty" } as const;
  const t = await mountShell([], {}, size, undefined, (app) => (
    <GraphicsProvider>{app}</GraphicsProvider>
  ));
  t.slots.register({ slot: "transcript", owner: "probe", op: { kind: "replace" }, render: Probe });
  await t.settle();
  mounted = t;
  return t;
}

/** The header is whole: its controls on one of the first rows, and the page starts below them. */
function expectWholeHeader(frame: string): void {
  const lines = frame.split("\n");
  const bar = lines.findIndex((line) => line.includes("Settings") && line.includes("Commands"));
  expect(bar).toBeGreaterThanOrEqual(0);
  expect(bar).toBeLessThan(3);
  expect(lines.findIndex((line) => /CELLS|PIXELS/u.test(line))).toBeGreaterThan(bar);
}

it("lays out by what SyTUI draws, proven or not, and follows when that changes", async () => {
  const t = await mount();
  expect(t.view.frame()).toContain("PIXELS overlay");
  expectWholeHeader(t.view.frame());
  terminal.set("cell");
  await t.settle();
  expect(t.view.frame()).toContain("CELLS border");
  expectWholeHeader(t.view.frame());
  expect(layouts).toEqual([true, false]);
});
