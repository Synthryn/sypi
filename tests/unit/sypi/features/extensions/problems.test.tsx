import { afterEach, describe, expect, it } from "vitest";
import { eventually } from "../../../../helpers/eventually.ts";
import {
  inMemoryExtensions,
  type ExtensionDetails,
  type ExtensionsSource,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { toastsFeature } from "../../../../../apps/sypi/src/features/toasts/index.tsx";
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

const noop = (): void => undefined;

/** A runtime whose one package starts clean, then reports a refused view when `refuse` is called. */
function runtime() {
  let problem: string | undefined;
  let changed = noop;
  const base = inMemoryExtensions({}, []);
  const source: ExtensionsSource = {
    ...base,
    list: () =>
      Promise.resolve({
        ok: true,
        installed: [{ ...CLOCK, enabled: true, ...(problem === undefined ? {} : { problem }) }],
        offers: [],
      }),
    onChanged: (listener) => {
      changed = listener;
      return () => undefined;
    },
  };
  return {
    source,
    refuse(text: string) {
      problem = text;
      changed();
    },
  };
}

const both = (source: ExtensionsSource): Feature => {
  const manager = extensionsFeature({ source });
  return {
    id: "both",
    install: (context) => {
      const stops = [toastsFeature.install(context), manager.install(context)];
      return () => stops.forEach((stop) => stop());
    },
  };
};

async function mount(
  source: ExtensionsSource,
  settings: Record<string, Record<string, unknown>>,
  open = false,
) {
  const m = await mountFeature(both(source), ["toasts", "palette"], {
    settings,
    columns: 110,
    rows: 40,
  });
  unmount = () => m.view.unmount();
  if (open) await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  return m;
}

describe("a problem the runtime reports with a package", () => {
  it("appears as a toast in the settings' words when it is new", async () => {
    const r = runtime();
    const m = await mount(r.source, {
      extensionOps: { problemToast: "Heads up, {name}: {problem}" },
    });
    expect(m.view.frame()).not.toContain("Heads up");
    r.refuse('node id "same" is used twice (at root.children[1])');
    // The toast slides in from the edge, so wait for it to land before reading its text.
    await eventually(async () => {
      await m.settle();
      expect(m.view.frame()).toContain('Heads up, Clock: node id "same"');
    });
  });

  it("says nothing in a toast when the wording is emptied", async () => {
    const r = runtime();
    const m = await mount(r.source, { extensionOps: { problemToast: "" } });
    r.refuse("view refused");
    await m.settle();
    expect(m.view.frame()).not.toContain("view refused");
  });

  it("shows on the package's card in the manager", async () => {
    const r = runtime();
    const m = await mount(r.source, { extensionOps: { problemToast: "" } }, true);
    r.refuse("view refused");
    await m.settle();
    expect(m.view.frame()).toContain("view refused");
  });
});
