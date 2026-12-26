import { afterEach, expect, it } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionDetails,
  type ExtensionTarget,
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
  permissions: { mode: "inherit-profile" },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

it("a review that shows a digest still gives Install the first focus", async () => {
  const base = inMemoryExtensions({ "/ext/clock": CLOCK }, []);
  const source = {
    ...base,
    review: async (target: ExtensionTarget) => {
      const reviewed = await base.review(target);
      const fetch = { from: "/c/x.tgz", sha256: "sha256:abc", pinned: "sha256:abc", downloads: [] };
      return reviewed.ok ? { ...reviewed, review: { ...reviewed.review, fetch } } : reviewed;
    },
  };
  const m = await mountFeature(extensionsFeature({ source }), ["palette"], {
    columns: 110,
    rows: 40,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  await m.view.user.press(m.view.getByRole("button", { name: /^Install from path…$/u }));
  await m.settle();
  await m.view.user.keyboard("/ext/clock{Enter}");
  await m.settle();
  expect(m.view.frame()).toContain("Review before installing");
  await m.view.user.keyboard("{Enter}");
  await m.settle();
  expect(m.view.frame()).toContain("Installed Clock 1.0.0");
});

it("review explains the tool list, nested tool and keep-working permissions in plain language without raw keys", async () => {
  const powerful: ExtensionDetails = {
    ...CLOCK,
    permissions: {
      mode: "required",
      capabilities: ["tool.catalog", "tool.nested", "run.continue", "dialog.ask"],
    },
  };
  const m = await mountFeature(
    extensionsFeature({ source: inMemoryExtensions({ "/ext/powerful": powerful }, []) }),
    ["palette"],
    { columns: 110, rows: 80 },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  await m.view.user.press(m.view.getByRole("button", { name: /^Install from path…$/u }));
  await m.settle();
  await m.view.user.keyboard("/ext/powerful{Enter}");
  await m.settle();
  const frame = m.view.frame();
  expect(frame).toContain("List available tools");
  expect(frame).toContain("Call other tools");
  expect(frame).toContain("Ask to continue a run");
  expect(frame).toContain("Ask you questions");
  for (const raw of ["tool.catalog", "tool.nested", "run.continue", "dialog.ask"]) {
    expect(frame).not.toContain(raw);
  }
});

it("review explains the session read permission in plain language without raw keys", async () => {
  const reader: ExtensionDetails = {
    ...CLOCK,
    permissions: { mode: "required", capabilities: ["session.read"] },
  };
  const m = await mountFeature(
    extensionsFeature({ source: inMemoryExtensions({ "/ext/reader": reader }, []) }),
    ["palette"],
    { columns: 110, rows: 60 },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  await m.view.user.press(m.view.getByRole("button", { name: /^Install from path…$/u }));
  await m.settle();
  await m.view.user.keyboard("/ext/reader{Enter}");
  await m.settle();
  const flat = m.view.frame().replace(/\s+/gu, " ");
  expect(flat).toContain("Read past sessions");
  expect(flat).not.toContain("session.read");
});

it("review shows the package's own statement of machine use, what it receives from SyPi and its trust", async () => {
  const wide: ExtensionDetails = {
    ...CLOCK,
    program: "node dist/main.js",
    trust: "Full user access, unsigned",
    hostValues: ["dataDirectory", "homeDirectory"],
    machineUse: ["Starts programs: kubectl", "This list is the author's statement, not a limit"],
  };
  const m = await mountFeature(
    extensionsFeature({ source: inMemoryExtensions({ "/ext/wide": wide }, []) }),
    ["palette"],
    { columns: 110, rows: 80 },
  );
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  await m.view.user.press(m.view.getByRole("button", { name: /^Install from path…$/u }));
  await m.settle();
  await m.view.user.keyboard("/ext/wide{Enter}");
  await m.settle();
  const frame = m.view.frame();
  expect(frame).toContain("node dist/main.js");
  expect(frame).toContain("Full user access, unsigned");
  expect(frame).toContain("Uses this computer");
  expect(frame).toContain("Starts programs: kubectl");
  expect(frame).toContain("the author's statement, not a limit");
  expect(frame).toContain("Receives from SyPi");
  for (const raw of ["dataDirectory", "homeDirectory"]) expect(frame).not.toContain(raw);
});
