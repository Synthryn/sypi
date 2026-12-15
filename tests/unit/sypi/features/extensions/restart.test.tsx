import { afterEach, expect, it } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionDetails,
  type ExtensionsSource,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { mountFeature } from "../testing.tsx";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";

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

it("a stopped extension keeps its reason and offers Restart until it runs again", async () => {
  const inner = inMemoryExtensions({ "/ext/clock": CLOCK });
  let stopped = true;
  let attempts = 0;
  const halting: ExtensionsSource = {
    ...inner,
    async list() {
      const listing = await inner.list();
      if (!listing.ok || !stopped) return listing;
      return {
        ...listing,
        installed: listing.installed.map((item) => ({
          ...item,
          failed: true,
          problem: "the runtime could not keep it running: stopped 4 times within a minute",
        })),
      };
    },
    async restart() {
      attempts++;
      if (attempts === 1) return { ok: false, reason: "could not start" };
      stopped = false;
      return { ok: true };
    },
  };
  const m = await mountFeature(extensionsFeature({ source: halting }), ["palette"], {
    columns: 110,
    rows: 40,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  const press = async (name: RegExp) => {
    await m.view.user.press(m.view.getByRole("button", { name }));
    await m.settle();
  };
  await press(/^Install from path…$/u);
  await m.view.user.keyboard("/ext/clock");
  await m.settle();
  await press(/^Review$/u);
  await press(/^Install and enable$/u);
  await press(/^Restart$/u);
  expect(m.view.frame()).toContain("stopped 4 times within a minute");
  expect(m.view.frame()).toContain("could not start");
  await press(/^Restart$/u);
  expect(attempts).toBe(2);
  expect(m.view.frame()).not.toContain("stopped 4 times");
  expect(m.view.frame()).not.toContain("Restart");
});
