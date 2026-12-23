import type {
  PluginSelector,
  PluginSlotSelection,
} from "../../../../../packages/protocol/src/plugin-customization-contract.ts";
import type {
  PluginOrderEntry,
  PluginProfileSource,
  ResolvedOrder,
} from "../../../../../apps/sypi/src/runtime/plugin-profile.ts";
import type { Screen, TestHandle } from "@synthryn/sytui/testing";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";

const key = (entry: PluginOrderEntry): string => `${entry.origin}/${entry.packageId}`;

export function inMemoryPluginProfile(
  initial: {
    readonly order?: readonly PluginOrderEntry[];
    /** The packages that take part in the order; others requested are reported as conflicts. */
    readonly available?: readonly PluginOrderEntry[];
    readonly layout?: readonly PluginSlotSelection[];
    readonly tools?: readonly PluginSelector[];
  } = {},
): PluginProfileSource & { readonly saved: () => { order: readonly PluginOrderEntry[] } } {
  let order = [...(initial.order ?? [])];
  let savedOrder = order;
  let layout = [...(initial.layout ?? [])];
  let savedLayout = layout;
  let tools = [...(initial.tools ?? [])];
  let savedTools = tools;
  const resolve = (): ResolvedOrder => {
    const available = initial.available ?? [];
    const conflicts: string[] = [];
    const seen = new Set<string>();
    const kept: PluginOrderEntry[] = [];
    for (const entry of order) {
      if (seen.has(key(entry))) conflicts.push(`Duplicate order entry: ${key(entry)}`);
      else if (!available.some((item) => key(item) === key(entry))) {
        conflicts.push(`Unavailable plugin: ${key(entry)}`);
      } else kept.push(entry);
      seen.add(key(entry));
    }
    const rest = available
      .filter((item) => !seen.has(key(item)))
      .toSorted((a, b) => key(a).localeCompare(key(b)));
    return { order: [...kept, ...rest], conflicts };
  };
  return {
    order: () => Promise.resolve({ ok: true, ...resolve() }),
    setOrder(next) {
      order = [...next];
      return Promise.resolve({ ok: true, ...resolve() });
    },
    layout: () => Promise.resolve({ ok: true, layout }),
    setLayout(next) {
      layout = [...next];
      return Promise.resolve({ ok: true, layout });
    },
    tools: () => Promise.resolve({ ok: true, tools }),
    setTools(next) {
      tools = [...next];
      return Promise.resolve({ ok: true, tools });
    },
    dirty: () => order !== savedOrder || layout !== savedLayout || tools !== savedTools,
    save() {
      savedOrder = order;
      savedLayout = layout;
      savedTools = tools;
      return Promise.resolve({ ok: true });
    },
    saved: () => ({ order: savedOrder }),
  };
}

interface Scrollable {
  frame(): string;
  getByText: Screen["getByText"];
  user: { scroll(target: TestHandle, rows: number): Promise<void> };
}

/**
 * Every frame of the open sheet scrolled from its top to its bottom, joined, for text below the
 * fold. `anchor` is text in the sheet's scrolling body that is on screen at the start.
 */
export async function framesWhileScrolling(
  view: Scrollable,
  settle: () => Promise<void>,
  anchor: Parameters<Screen["getByText"]>[0],
  steps = 6,
): Promise<string> {
  const frames = [view.frame()];
  const target = view.getByText(anchor);
  for (let step = 0; step < steps; step += 1) {
    await view.user.scroll(target, 6);
    await settle();
    frames.push(view.frame());
  }
  return frames.join("\n");
}

export const CLOCK: ExtensionDetails = {
  id: "clock",
  name: "Clock",
  version: "1.0.0",
  description: "Shows the time",
  permissions: { mode: "required", capabilities: ["network.fetch", "files.read"] },
  program: "node dist/main.js",
  files: ["dist/main.js", "plugin-manifest.json"],
  commands: [{ name: "time", description: "Print the time" }],
  tools: [{ name: "clock-now", description: "Read the clock" }],
  surfaces: {
    statusSegments: [{ id: "time", text: "12:34 tick" }],
    actions: [{ id: "show", title: "Show the time", command: "time" }],
  },
};
export const CLOCK_2: ExtensionDetails = { ...CLOCK, version: "1.1.0" };

/** A package to install from a path or the catalog, and a second version of it. */
export const clockSource = () =>
  inMemoryExtensions({ "/ext/clock": CLOCK, "/ext/clock2": CLOCK_2, "catalog:clock": CLOCK }, [
    { id: "clock", version: "1.0.0", description: "Shows the time" },
    { id: "weather", version: "2.0.0", description: "Shows the weather" },
  ]);
