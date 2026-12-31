import type * as Sytui from "@synthryn/sytui";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GraphicsProvider, useGraphics } from "../../../../apps/sypi/src/shell/graphics.tsx";
import { useBarRule } from "../../../../apps/sypi/src/ui/bar-rule.tsx";
import { newerSyTUI } from "../../../../apps/sypi/src/ui/control-size.ts";
import { mountShell } from "./testing.tsx";

// What the library reports about the terminal, set by each test and changed as a probe would.
const terminal = vi.hoisted(() => {
  let state = { renderer: "inferred", route: "direct" };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (next: { renderer: string; route: string }) => {
      state = next;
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
      const now = useSyncExternalStore(terminal.subscribe, terminal.get);
      return {
        ...real,
        graphics: {
          renderer: { value: "kitty", confidence: now.renderer },
          route: { value: now.route },
        },
      };
    },
  };
});

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
beforeEach(() => terminal.set({ renderer: "inferred", route: "direct" }));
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
  const t = await mountShell([], {}, { columns: 100, rows: 30 }, undefined, (app) => (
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

it("lays out for pixels over SSH, where the proof is never recorded", async () => {
  terminal.set({ renderer: "inferred", route: "ssh" });
  const t = await mount();
  expect(t.view.frame()).toContain("PIXELS overlay");
  expectWholeHeader(t.view.frame());
});

// The newer SyTUI draws what it names from the first frame; the published one starts on cells.
const first = newerSyTUI ? "PIXELS overlay" : "CELLS border";

it("lays out for what is drawn before a local probe answers, and changes at most once", async () => {
  const t = await mount();
  expect(t.view.frame()).toContain(first);
  expectWholeHeader(t.view.frame());
  terminal.set({ renderer: "observed", route: "direct" });
  await t.settle();
  expect(t.view.frame()).toContain("PIXELS overlay");
  expectWholeHeader(t.view.frame());
  expect(layouts).toEqual(newerSyTUI ? [true] : [false, true]);
});
