import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { extensionSourceList } from "../../../../../apps/sypi/src/config/domains/extension-sources.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { inMemoryExtensions } from "../../../../../apps/sypi/src/runtime/extensions.ts";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";
import type { HostedIndexEntry } from "../../../../../packages/runtime/src/plugins/index/schema.ts";
import { mountFeature } from "../testing.tsx";
import { GUARDED, SMALL, tabTo, unseenWhenGranted, words } from "../../ui/reading.ts";

const cleanups: (() => Promise<void> | void)[] = [];
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(async () => {
  vi.useRealTimers();
  for (const undo of cleanups.splice(0).toReversed()) await undo();
});

const ORIGIN = "https://example.com/tools";
const entry = (word: string): HostedIndexEntry => ({
  id: "tool",
  origin: ORIGIN,
  version: "1.0.0",
  provenance: "community",
  description: `Does ${word}`,
  source: `${ORIGIN}/${word}.json`,
  manifestSha256: "a",
  artifactSha256: "b",
  tag: "v1",
  manifestUrl: `${ORIGIN}/${word}.json`,
  artifactUrl: `${ORIGIN}/${word}.tgz`,
  evidence: {
    kind: "origin-hosted",
    manifestFinalUrl: `${ORIGIN}/${word}.json`,
    artifactFinalHost: "example.com",
  },
});

/** The plugin manager with the review of a source that lists one package per word on top. */
async function review(listed: readonly string[], columns = 100, rows = 30) {
  const home = mkdtempSync(join(tmpdir(), "sypi-sources-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const settings = new Settings({ registry: SETTINGS, home });
  cleanups.push(() => settings.close());
  const m = await mountFeature(
    extensionsFeature({
      source: inMemoryExtensions({}),
      settings,
      fetchIndex: async () => ({
        schemaVersion: 1,
        revision: 3,
        generatedAt: "2026-01-01T00:00:00Z",
        packages: listed.map(entry),
      }),
    }),
    ["palette"],
    { columns, rows, settings: GUARDED },
  );
  cleanups.push(() => m.view.unmount());
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  await tabTo(m, /^Review source$/u);
  await m.view.user.keyboard("{Shift>}{Tab}{/Shift}acme/tools{Enter}");
  await m.settle();
  return { m, kept: () => settings.get(extensionSourceList) };
}

const SAVED = ["https://raw.githubusercontent.com/acme/tools/HEAD/index.json"];

describe("Add source", () => {
  it.each(SMALL)(
    "keeps it only once every package was shown, at %i x %i",
    async (columns, rows) => {
      const all = words(40);
      const { m, kept } = await review(all, columns, rows);
      expect(await unseenWhenGranted(m, all, () => kept().length > 0)).toEqual([]);
      expect(kept()).toEqual(SAVED);
    },
  );

  it("keeps it at one press where the whole list fits", async () => {
    const { m, kept } = await review(["search"]);
    expect(m.view.frame()).toContain("Does search");
    expect(kept()).toEqual([]);
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(kept()).toEqual(SAVED);
  });

  it("can be cancelled unread, which keeps nothing", async () => {
    const { m, kept } = await review(words(40));
    await m.view.user.press(m.view.getByRole("button", { name: /^Cancel$/u }));
    await m.settle();
    expect(m.view.frame()).not.toContain("Does word001");
    expect(kept()).toEqual([]);
  });
});
