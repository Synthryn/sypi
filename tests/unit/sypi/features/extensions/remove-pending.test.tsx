import { afterEach, expect, it } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionDetails,
  type ExtensionsSource,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";
import { createExtensions } from "../../../../../apps/sypi/src/features/extensions/model.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { mountFeature } from "../testing.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const CLOCK: ExtensionDetails = {
  id: "clock",
  name: "Clock",
  version: "1.0.0",
  description: "Shows the time",
  permissions: { mode: "required", capabilities: [] },
  program: "node dist/main.js",
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

/** Yes lets the in-memory runtime remove it; a refusal answers with the runtime's reason. */
type Reply = { readonly ok: true } | { readonly ok: false; readonly reason: string };

const TIMER: ExtensionDetails = {
  ...CLOCK,
  id: "timer",
  name: "Timer",
  description: "Counts down",
};

/** A runtime whose removal waits until the test answers it. */
function heldRemoval(preinstalled: readonly ExtensionDetails[] = []) {
  const base = inMemoryExtensions({ "/ext/clock": CLOCK }, [], [], preinstalled);
  const held: Array<(reply: Reply) => void> = [];
  const source: ExtensionsSource = {
    ...base,
    remove(id, options) {
      return new Promise((resolve) => {
        held.push((reply) => {
          if (reply.ok) void base.remove(id, options).then(resolve);
          else resolve(reply);
        });
      });
    },
  };
  return { source, held };
}

async function mount(source: ExtensionsSource, install = true, confirmRemove = true) {
  const m = await mountFeature(extensionsFeature({ source }), ["palette"], {
    settings: {
      progress: { reduceMotion: true },
      extensionOps: { pollMs: 0 },
      extensions: { confirmRemove },
    },
    columns: 110,
    rows: 50,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  const press = async (name: RegExp) => {
    await m.view.user.press(m.view.getByRole("button", { name }));
    await m.settle();
  };
  if (install) {
    await m.view.user.keyboard("/ext/clock");
    await m.settle();
    await press(/^Review$/u);
    await press(/^Install$/u);
  }
  return { m, press };
}

const flat = (frame: string) => frame.replace(/\s+/gu, " ");

it("a removal in progress says Removing… and ignores presses until it is answered", async () => {
  const { source, held } = heldRemoval();
  const { m, press } = await mount(source);
  await press(/^Remove$/u);
  await press(/^Yes, remove$/u);
  expect(flat(m.view.frame())).toContain("Removing…");
  expect(m.view.queryByRole("button", { name: /^Yes, remove$/u })).toBeNull();
  // The pending button and Cancel read as unavailable, not just silently ignored.
  expect(m.view.getByRole("button", { name: /^Removing…$/u, disabled: true })).toBeTruthy();
  expect(m.view.getByRole("button", { name: /^Cancel$/u, disabled: true })).toBeTruthy();
  // Every button of the card waits: neither another removal nor Cancel starts while it runs.
  await press(/^Removing…$/u);
  await press(/^Remove and delete package data$/u);
  await press(/^Cancel$/u);
  expect(held).toHaveLength(1);
  // The question stays on screen until the runtime answers it; Cancel cannot hide a removal that runs.
  expect(
    m.view.queryByRole("button", { name: /^Remove and delete package data$/u }),
  ).not.toBeNull();
  expect(flat(m.view.frame())).toContain("Removing…");
  held[0]?.({ ok: true });
  await m.settle();
  const after = flat(m.view.frame());
  expect(after).toContain("Package removed");
  expect(after).not.toContain("Removing…");
  expect(after).not.toContain("Shows the time");
});

it("a refused removal with data ends its pending state and shows the runtime's reason", async () => {
  const { source, held } = heldRemoval();
  const { m, press } = await mount(source);
  await press(/^Remove$/u);
  await press(/^Remove and delete package data$/u);
  await press(/^Confirm remove and delete data/u);
  expect(flat(m.view.frame())).toContain("Removing…");
  held[0]?.({ ok: false, reason: "clock still has queued work; finish or cancel it first" });
  await m.settle();
  const after = flat(m.view.frame());
  expect(after).toContain("clock still has queued work; finish or cancel it first");
  expect(after).not.toContain("Removing…");
  expect(after).toContain("Shows the time");
  // The question stays answerable: confirming again asks the runtime again.
  await press(/^Confirm remove and delete data/u);
  expect(held).toHaveLength(2);
});

it("while one removal runs, removing another plugin waits instead of starting a second", async () => {
  const { source, held } = heldRemoval([CLOCK, TIMER]);
  const { m } = await mount(source, false, false);
  /** Clicks the first Remove drawn below the card that says `description`. */
  const removeBelow = async (description: string) => {
    const lines = m.view.frame().split("\n");
    const start = lines.findIndex((line) => line.includes(description));
    const row = lines.findIndex((line, at) => at > start && /Remov/u.test(line));
    const column = lines[row]?.search(/Remov/u) ?? -1;
    expect(column).toBeGreaterThanOrEqual(0);
    await m.view.user.pointer({ row, column, action: "click" });
    await m.settle();
  };
  await removeBelow("Shows the time");
  expect(m.view.getByRole("button", { name: /^Removing…$/u, disabled: true })).toBeTruthy();
  // The runtime takes one change at a time, so Timer's controls read as unavailable too:
  // its Remove is the only one left, and no card offers an enabled Disable.
  expect(m.view.getByRole("button", { name: /^Remove$/u, disabled: true })).toBeTruthy();
  expect(m.view.queryByRole("button", { name: /^Disable$/u, disabled: false })).toBeNull();
  await removeBelow("Counts down");
  expect(held).toHaveLength(1);
  held[0]?.({ ok: true });
  await m.settle();
  expect(flat(m.view.frame())).toContain("Counts down");
  expect(flat(m.view.frame())).not.toContain("Shows the time");
});

it("a removal asked for while another runs, by any caller, is not sent to the runtime", async () => {
  const { source, held } = heldRemoval([CLOCK, TIMER]);
  const config = testConfig({ extensions: { confirmRemove: false } });
  const extensions = createExtensions(
    source,
    () => config.extensions,
    () => config.extensionOps,
  );
  await extensions.refresh();
  const first = extensions.remove("clock");
  const second = extensions.remove("timer");
  await new Promise((resolve) => setImmediate(resolve));
  expect(held).toHaveLength(1);
  for (const answer of held) answer({ ok: true });
  await Promise.all([first, second]);
  expect(extensions.state.get().installed.map((item) => item.id)).toEqual(["timer"]);
  expect(extensions.state.get().switching).toBeUndefined();
});
