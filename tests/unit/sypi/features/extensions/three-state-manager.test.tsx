import { afterEach, describe, expect, it } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionDetails,
  type ExtensionTarget,
  type ExtensionsSource,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";
import { mountFeature } from "../testing.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const SUBAGENTS: ExtensionDetails = {
  id: "subagents",
  name: "Subagents",
  version: "1.2.0",
  description: "Delegate subtasks to child agents",
  permissions: {
    mode: "required",
    capabilities: ["child.delegate", "child.roles", "child.start", "child.await"],
  },
  program: "node dist/subagents.js",
  trust: "Runs locally with your account permissions",
  hostValues: ["packageSettings"],
  files: ["dist/subagents.js", "sypi-plugin.json"],
  commands: [{ name: "delegate", description: "Spawn a child agent" }],
  tools: [{ name: "spawn_child", description: "Run a subtask", everyCall: true }],
  surfaces: { statusSegments: [], actions: [] },
};

const NOTES: ExtensionDetails = {
  id: "notes",
  name: "Notes",
  version: "1.0.0",
  description: "Keep workspace notes",
  permissions: { mode: "required", capabilities: ["state.read", "state.write"] },
  program: undefined,
  files: ["sypi-plugin.json"],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

const WEATHER: ExtensionDetails = {
  id: "weather",
  name: "Weather",
  version: "2.0.0",
  description: "Forecasts in the status line",
  permissions: { mode: "required", capabilities: ["network.request"] },
  program: undefined,
  files: ["sypi-plugin.json"],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

async function mount(source: ExtensionsSource) {
  const m = await mountFeature(extensionsFeature({ source }), ["palette"], {
    settings: { progress: { reduceMotion: true }, extensionOps: { pollMs: 0 } },
    columns: 110,
    rows: 60,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  const press = async (name: RegExp) => {
    await m.view.user.press(m.view.getByRole("button", { name }));
    await m.settle();
  };
  return { ...m, press };
}

describe("3-state plugins manager, review, detail, and uninstall dialogs", () => {
  it("groups plugins into Enabled, Installed (off), and Available with live counts and live search", async () => {
    const base = inMemoryExtensions(
      { "catalog:subagents": SUBAGENTS, "catalog:notes": NOTES, "catalog:weather": WEATHER },
      [
        { id: "subagents", version: "1.2.0", description: "Delegate subtasks to child agents" },
        { id: "notes", version: "1.0.0", description: "Keep workspace notes" },
        { id: "weather", version: "2.0.0", description: "Forecasts in the status line" },
      ],
      [],
      [NOTES, WEATHER],
    );
    await base.setEnabled("weather", false);

    const m = await mount(base);
    const frame = m.view.frame();
    expect(frame).toContain("Enabled (1)");
    expect(frame).toContain("Installed, off (1)");
    expect(frame).toContain("Available (1)");
    expect(frame).toContain("Search 3 plugins");

    // Live search filters across all 3 state groups by description/capability/id.
    await m.view.user.keyboard("Forecasts");
    await m.settle();
    const filtered = m.view.frame();
    expect(filtered).toContain("Installed, off (1)");
    expect(filtered).not.toContain("Enabled (1)");
    expect(filtered).not.toContain("Available (1)");

    // Zero matches show unified EmptyState with Clear search.
    await m.view.user.keyboard("zzz-nomatch");
    await m.settle();
    expect(m.view.frame()).toContain("No plugins match");
    await m.press(/^Clear search$/u);
    expect(m.view.frame()).toContain("Enabled (1)");
    expect(m.view.frame()).toContain("Available (1)");
  });

  it("install review uses plain-language capabilities with full disclosures and offers Install (off) vs Install and enable", async () => {
    const base = inMemoryExtensions({ "catalog:subagents": SUBAGENTS }, [
      { id: "subagents", version: "1.2.0", description: "Delegate subtasks to child agents" },
    ]);
    const withFetch: ExtensionsSource = {
      ...base,
      async review(target: ExtensionTarget) {
        const res = await base.review(target);
        if (!res.ok) return res;
        return {
          ok: true,
          review: {
            ...res.review,
            fetch: {
              from: "https://catalog.example/subagents-1.2.0.tgz",
              sha256: "sha256:abcdef1234567890",
              pinned: "sha256:abcdef1234567890",
              downloads: [],
            },
          },
        };
      },
    };
    const m = await mount(withFetch);
    await m.press(/^Install$/u);
    const reviewFrame = m.view.frame();
    // Plain-language capability labels, zero raw dot-notation keys!
    expect(reviewFrame).toContain("Delegate work to subagents");
    expect(reviewFrame).toContain("Read subagent roles");
    expect(reviewFrame).toContain("Start subagents");
    expect(reviewFrame).toContain("Wait for subagents");
    expect(reviewFrame).toContain("Needs care");
    for (const raw of ["child.delegate", "child.roles", "child.start", "child.await"]) {
      expect(reviewFrame).not.toContain(raw);
    }
    // Complete L08/L09 disclosures intact.
    expect(reviewFrame).toContain("Runs node dist/subagents.js with full access");
    expect(reviewFrame).toContain("Runs locally with your account permissions");
    // Offers Cancel, Install (disabled/off), and Install and enable.
    expect(m.view.getByRole("button", { name: /^Cancel$/u })).toBeTruthy();
    expect(m.view.getByRole("button", { name: /^Install and enable$/u })).toBeTruthy();
    expect(reviewFrame).toContain("Install");

    // Shift+Tab from autoFocused "Install and enable" moves to secondary "Install" (installs disabled/off).
    await m.view.user.keyboard("{Shift>}{Tab}{/Shift}{Enter}");
    await m.settle();
    const afterInstallOff = m.view.frame();
    expect(afterInstallOff).toContain("Installed, off (1)");
    expect(afterInstallOff).not.toContain("Enabled (1)");

    // Clicking the plugin row opens PluginDetailDialog; Enable turns it on live.
    await m.view.user.press(m.view.getByText(/Delegate subtasks to child agents/u));
    await m.settle();
    const detail = m.view.frame();
    expect(detail).toContain("Provenance");
    expect(detail).toContain("Delegate work to subagents");
    expect(detail).not.toContain("child.delegate");
    // Enable is the autoFocused primary button in PluginDetailDialog.
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    expect(m.view.frame()).toContain("Enabled (1)");
  });

  it("uninstall opens unified ConfirmDialog supporting standard removal and data purge disclosure", async () => {
    const base = inMemoryExtensions({ "catalog:notes": NOTES }, [], [], [NOTES]);
    const withData: ExtensionsSource = {
      ...base,
      async list() {
        const listing = await base.list();
        if (!listing.ok) return listing;
        return {
          ...listing,
          installed: listing.installed.map((item) => ({
            ...item,
            data: { namespaces: [{ profile: "work", namespace: "notes" }], unattributed: false },
          })),
        };
      },
    };
    const m = await mount(withData);
    await m.press(/^Uninstall$/u);
    const confirmFrame = m.view.frame();
    expect(confirmFrame).toContain("Remove Notes for good?");
    expect(m.view.getByRole("button", { name: /^Remove and delete package data$/u })).toBeTruthy();

    // Switching to delete data shows DataDisclosure inside ConfirmDialog.
    await m.press(/^Remove and delete package data$/u);
    expect(m.view.frame()).toContain("Profile work: namespace notes");
    await m.press(/^Confirm remove and delete data/u);
    expect(m.view.frame()).toContain("No plugins installed.");
  });
});
