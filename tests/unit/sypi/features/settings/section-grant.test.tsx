import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  scanBundles,
  type Bundle,
} from "../../../../../packages/runtime/src/plugins/bundle-dirs.ts";
import type { BundleHost } from "../../../../../packages/runtime/src/plugins/bundle-host.ts";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { bundlesFeature } from "../../../../../apps/sypi/src/features/bundles/index.tsx";
import { pause, SMALL, tabTo, unseenWhenGranted, words } from "../../ui/reading.ts";
import { cellAt } from "../testing.tsx";
import { mountSettings } from "./harness.tsx";

const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const bundle = (over: Partial<Bundle> = {}): Bundle => ({
  id: "review-kit",
  name: "review-kit",
  version: "0.3.0",
  description: "",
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
  ...over,
});

async function mount(shown: Bundle, [columns, rows]: readonly [number, number]) {
  const root = mkdtempSync(join(tmpdir(), "sypi-section-"));
  roots.push(root);
  const enable = vi.fn<BundleHost["enable"]>(() => Promise.resolve({ ok: true }));
  const problems: { path: string; reason: string }[] = [];
  const host: BundleHost = {
    list: () => ({ bundles: [{ bundle: shown, state: "disabled", changed: false }], problems }),
    enable,
    disable: () => Promise.resolve({ ok: true }),
    reconcile: () => Promise.resolve(),
    skillRoots: () => [],
    promptDirectories: () => [],
    run: () => Promise.resolve([]),
  };
  const settings = new Settings({ registry: SETTINGS, home: root, workspace: root });
  const m = await mountSettings({}, [bundlesFeature({ host, settings })], { columns, rows });
  await m.open("pluginBundles.directories");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  return { ...m, enable, problems };
}

type Mounted = Awaited<ReturnType<typeof mount>>;

const all = words(200);
/** Each kind of thing a bundle brings, all of it unlike the rest. */
const LONG = bundle({
  skills: all.slice(0, 40).map((name) => ({ name, description: "" })),
  commands: all.slice(40, 80),
  rules: all.slice(80, 100),
  hooks: [{ event: "Stop", command: all.slice(100, 150).join(" "), timeoutSeconds: 5 }],
  mcpServers: [
    {
      name: "docs",
      kind: "stdio",
      command: "/opt/docs",
      argv: all.slice(150, 180),
      env: { MODE: all.slice(180).join(" ") },
    },
  ],
});
const ENABLE = /Show rest|Enable exactly this/u;

/** A button the list scrolled out of its box has no row. */
const inSight = (button: ReturnType<Mounted["view"]["queryByRole"]>): boolean =>
  typeof button?.row === "number";

/** From the settings to the section's first button, then to the review and its granting button. */
async function review(m: Mounted): Promise<void> {
  const button = () => m.view.queryByRole("button", { name: /Review and enable/u });
  for (let ups = 0; ups < 60 && !inSight(button()); ups++) {
    await m.view.user.keyboard("{ArrowUp}");
    await pause();
  }
  await m.view.user.press(m.view.getByRole("button", { name: /Review and enable/u }));
  await pause();
}

describe("enabling a bundle in a section taller than the settings list", () => {
  it.each(SMALL)("by keys, waits until all it adds was shown, at %i x %i", async (...size) => {
    const m = await mount(LONG, size);
    await review(m);
    const seen = new Set<string>();
    const look = (): void => {
      for (const word of all) if (m.frame().includes(word)) seen.add(word);
    };
    look();
    await tabTo(m, ENABLE);
    for (let press = 0; press < 90 && m.enable.mock.calls.length === 0; press++) {
      await pause();
      look();
      // Rows that come above the words while they are read move them, and nothing is jumped over.
      if (press === 3) m.problems.push({ path: "/bundles/broken", reason: "bad JSON" });
      await m.view.user.keyboard("{Enter}");
    }
    expect(m.enable).toHaveBeenCalledExactlyOnceWith("review-kit", "f");
    expect(all.filter((word) => !seen.has(word))).toEqual([]);
  });

  it.each(SMALL)("by wheel, waits until all it adds was shown, at %i x %i", async (...size) => {
    const m = await mount(LONG, size);
    await review(m);
    const seen = new Set<string>();
    const [columns, rows] = size;
    const list = cellAt(columns - 6, rows - 5);
    const button = () => m.view.queryByRole("button", { name: ENABLE });
    for (let turns = 0; turns < 200 && !inSight(button()); turns++) {
      for (const word of all) if (m.frame().includes(word)) seen.add(word);
      await m.view.user.scroll(list, 2);
      await pause();
    }
    for (const word of all) if (m.frame().includes(word)) seen.add(word);
    await m.view.user.press(m.view.getByRole("button", { name: /Enable exactly this/u }));
    expect(m.enable).toHaveBeenCalledTimes(1);
    expect(all.filter((word) => !seen.has(word))).toEqual([]);
  });

  it("goes back to the words that were jumped over", async () => {
    const m = await mount(LONG, [80, 24]);
    await review(m);
    await m.view.user.scroll(cellAt(70, 18), 60);
    await pause();
    await tabTo(m, ENABLE);
    await m.view.user.keyboard("{Enter}");
    await pause();
    expect(m.enable).not.toHaveBeenCalled();
    expect(m.view.queryByRole("button", { name: /Enable exactly this/u })).toBeNull();
  });

  it.each(SMALL)("can still be read after the list left it, at %i x %i", async (...size) => {
    const m = await mount(LONG, size);
    await review(m);
    const [columns, rows] = size;
    const list = cellAt(columns - 6, rows - 5);
    const scroll = async (by: number): Promise<void> => {
      await m.view.user.scroll(list, by);
      await pause();
    };
    for (let turns = 0; turns < 5; turns++) await scroll(600);
    expect(m.view.queryByRole("button", { name: ENABLE })).toBeNull();
    for (let turns = 0; turns < 5; turns++) await scroll(-600);
    // The button that had the focus went with the section: it is pressed again.
    const button = () => m.view.queryByRole("button", { name: /Review and enable/u });
    for (let turns = 0; turns < 20 && !inSight(button()); turns++) await scroll(2);
    await m.view.user.press(m.view.getByRole("button", { name: /Review and enable/u }));
    await tabTo(m, ENABLE);
    expect(await unseenWhenGranted(m, [], () => m.enable.mock.calls.length > 0)).toEqual([]);
  });

  it("takes one press where all of it fits", async () => {
    const m = await mount(bundle({ skills: [{ name: "tidy", description: "" }] }), [100, 30]);
    await review(m);
    await m.view.user.press(m.view.getByRole("button", { name: /Enable exactly this/u }));
    expect(m.enable).toHaveBeenCalledTimes(1);
  });
});

it("names what a bundle adds, quotes arguments and masks only what looks secret", async () => {
  const m = await mount(
    bundle({
      skills: [{ name: "tidy", description: "" }],
      commands: ["ship"],
      rules: ["style"],
      mcpServers: [
        {
          name: "docs",
          kind: "stdio",
          command: "/opt/docs",
          argv: ["a b"],
          env: { MODE: "fast", API_TOKEN: "hunter2hunter2" },
        },
      ],
    }),
    [100, 30],
  );
  await review(m);
  const frame = m.frame();
  for (const text of [
    "Skills: tidy",
    "Commands: ship",
    "Rules: style",
    "/opt/docs 'a b'",
    "Sets MODE for docs: fast",
    "Sets API_TOKEN for docs:",
    ", hidden because it",
  ])
    expect(frame).toContain(text);
  expect(frame).not.toContain("hunter2");
});

it.each([
  ["DB_PASS", "hunter2hunter2"],
  ["PGPASS", "hunter2"],
  ["SMTP_PWD", "hunter2"],
  ["PASSPHRASE", "hunter2 and more"],
  ["PRIVATE_KEY", "hunter2"],
  ["ENCRYPTION_KEY", "hunter2"],
  ["AWS_ACCESS_KEY_ID", "hunter2"],
  ["LICENSE_KEY", "hunter2"],
  // Known by its form alone.
  ["BILLING", `sk_live_hunter2${"a1".repeat(10)}`],
])("masks what a bundle sets as %s", async (name, value) => {
  const env = { MODE: "fast", [name]: value };
  const server = { name: "docs", kind: "stdio", command: "/opt/docs", argv: [], env } as const;
  const m = await mount(bundle({ mcpServers: [server] }), [100, 30]);
  await review(m);
  expect(m.frame()).toContain("Sets MODE for docs: fast");
  expect(m.frame()).toContain(`Sets ${name} for docs: [redacted](${value.length}-chars)`);
  expect(m.frame()).not.toContain("hunter2");
});

it.each(SMALL)(
  "shows all of a bundle's version before it is enabled, at %i x %i",
  async (...size) => {
    const version = all.slice(0, 60);
    const m = await mount(bundle({ version: version.join(" ") }), size);
    await review(m);
    await tabTo(m, ENABLE);
    expect(await unseenWhenGranted(m, version, () => m.enable.mock.calls.length > 0)).toEqual([]);
  },
);

it("names the headers a bundle's remote server is reached without", async () => {
  const folder = mkdtempSync(join(tmpdir(), "sypi-section-"));
  roots.push(folder);
  mkdirSync(join(folder, ".claude-plugin"));
  writeFileSync(join(folder, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "kit" }));
  const docs = {
    url: "https://docs.test/mcp",
    headers: { Authorization: "Bearer x", "X-Org": "o" },
  };
  writeFileSync(join(folder, ".mcp.json"), JSON.stringify({ mcpServers: { docs } }));
  const [read] = scanBundles([folder]).bundles;
  if (read === undefined) throw new Error("the bundle was not read");
  const m = await mount(read, [100, 30]);
  await review(m);
  expect(m.frame()).toContain("https://docs.test/mcp");
  expect(m.frame()).toContain('without its headers: "Authorization",');
  expect(m.frame()).toContain('"X-Org"');
});
