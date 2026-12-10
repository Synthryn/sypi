import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BundleHost } from "../../../../../packages/runtime/src/plugins/bundle-host.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { bundlesFeature } from "../../../../../apps/sypi/src/features/bundles/index.tsx";
import { extensionsFeature } from "../../../../../apps/sypi/src/features/extensions/index.tsx";
import { tabsOf } from "../../../../../apps/sypi/src/features/settings/model.ts";
import {
  inMemoryExtensions,
  type ExtensionDetails,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { mountSettings } from "./harness.tsx";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const CLOCK: ExtensionDetails = {
  id: "clock",
  name: "Clock",
  version: "1.0.0",
  description: "Shows the time",
  permissions: { mode: "required", capabilities: [] },
  program: "node dist/main.js",
  files: ["dist/main.js", "plugin-manifest.json"],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

const host: BundleHost = {
  list: () => ({
    bundles: [
      {
        bundle: {
          id: "review-kit",
          name: "review-kit",
          version: "0.3.0",
          description: "Review helpers",
          directory: "/bundles/review-kit",
          promptDirectories: [],
          commands: [],
          rules: [],
          skillDirectories: [],
          skills: [],
          hooks: [],
          mcpServers: [],
          fingerprint: "f",
          notes: [],
        },
        state: "disabled",
        changed: false,
      },
    ],
    problems: [],
  }),
  enable: () => Promise.resolve({ ok: true }),
  disable: () => Promise.resolve({ ok: true }),
  reconcile: () => Promise.resolve(),
  skillRoots: () => [],
  promptDirectories: () => [],
  run: () => Promise.resolve([]),
};

describe("Settings → Plugins", () => {
  it("lists the installed plugins and the plugin bundles on one Plugins tab", async () => {
    expect(tabsOf(SETTINGS.definitions)).not.toContain("Extensions");
    const root = mkdtempSync(join(tmpdir(), "sypi-plugins-tab-"));
    roots.push(root);
    const m = await mountSettings(
      {},
      [
        extensionsFeature({ source: inMemoryExtensions({}, [], [], [CLOCK]) }),
        bundlesFeature({
          host,
          settings: new Settings({ registry: SETTINGS, home: root, workspace: root }),
        }),
      ],
      { columns: 120, rows: 200, still: true },
    );
    await m.open();
    await m.view.user.press(m.view.getByText("Plugins"));
    await m.settle();
    await m.settle();
    const frame = m.frame();
    expect(frame).toContain("Shows the time");
    expect(frame).toContain("Plugin bundles");
    expect(frame).toContain("review-kit 0.3.0");
  });
});
