import { describe, expect, it } from "vitest";
import {
  extensionSourceList,
  extensionSourcesConfig,
} from "../../../../../apps/sypi/src/config/domains/extension-sources.ts";
import {
  createSources,
  resolveSource,
  saveSourceList,
} from "../../../../../apps/sypi/src/features/extensions/sources.ts";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import type { HostedIndex } from "../../../../../packages/runtime/src/plugins/index/schema.ts";

const SHORTHAND = "https://raw.githubusercontent.com/{owner}/{repo}/HEAD/index.json";

describe("resolveSource", () => {
  it("reads owner/repo as the shorthand address and keeps an https address", () => {
    expect(resolveSource(" acme/tools ", SHORTHAND)).toEqual({
      ok: true,
      url: "https://raw.githubusercontent.com/acme/tools/HEAD/index.json",
    });
    expect(resolveSource("https://example.com/index.json", SHORTHAND)).toEqual({
      ok: true,
      url: "https://example.com/index.json",
    });
  });

  it("refuses plain http, credentials, IP literals and private names", () => {
    for (const bad of [
      "http://example.com/index.json",
      "https://user:pw@example.com/index.json",
      "https://127.0.0.1/index.json",
      "https://localhost/index.json",
      "just words",
      "a/b/c",
      "acme/..",
      "acme/.",
    ])
      expect(resolveSource(bad, SHORTHAND).ok).toBe(false);
    expect(resolveSource("acme/repo.name", SHORTHAND).ok).toBe(true);
  });
});

const index = (): HostedIndex => ({
  schemaVersion: 1,
  revision: 3,
  generatedAt: "2026-01-01T00:00:00Z",
  packages: [],
});

function harness(fetchIndex = () => Promise.resolve(index()), offline = false) {
  const saved: string[][] = [];
  let kept: readonly string[] = [];
  const config = () => ({
    ...extensionSourcesConfig(<T>(definition: { default: T }) => definition.default),
    list: kept,
  });
  const sources = createSources({
    text: config,
    fetchIndex,
    offline: () => offline,
    save(urls) {
      saved.push([...urls]);
      kept = urls;
      return true;
    },
  });
  return { sources, saved };
}

describe("saveSourceList", () => {
  it("writes to the layer that provides the list, so Remove is not hidden by a profile list", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-sources-"));
    try {
      const profileDir = join(root, "config", "profiles", "work");
      mkdirSync(profileDir, { recursive: true });
      const settings = new Settings({ registry: SETTINGS, home: root, profile: "work" });
      const url = "https://example.com/index.json";
      expect(settings.set(extensionSourceList, [url], "profile").ok).toBe(true);
      expect(settings.get(extensionSourceList)).toEqual([url]);
      expect(saveSourceList(settings, [])).toBe(true);
      expect(settings.get(extensionSourceList)).toEqual([]);
      // With no layer providing a list the global layer takes it.
      const fresh = new Settings({ registry: SETTINGS, home: join(root, "other") });
      expect(saveSourceList(fresh, [url])).toBe(true);
      expect(fresh.get(extensionSourceList, "global")).toEqual([url]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("offline mode", () => {
  it("refuses to fetch a source, while online the same fetch works", async () => {
    let fetched = 0;
    const fetchIndex = () => {
      fetched++;
      return Promise.resolve(index());
    };
    const off = harness(fetchIndex, true);
    off.sources.setDraft("acme/tools");
    await off.sources.review();
    await off.sources.browse("https://example.com/index.json");
    expect(fetched).toBe(0);
    expect(off.sources.state.get().error).toContain("offline mode is on");
    const on = harness(fetchIndex);
    on.sources.setDraft("acme/tools");
    await on.sources.review();
    expect(fetched).toBe(1);
    expect(on.sources.state.get().pending).toMatchObject({ status: "ready" });
  });
});

describe("the sources review gate", () => {
  it("keeps nothing until the fetched source is added", async () => {
    const { sources, saved } = harness();
    sources.setDraft("acme/tools");
    await sources.review();
    expect(saved).toEqual([]);
    expect(sources.state.get().pending).toMatchObject({ status: "ready", keep: true });
    sources.add();
    expect(saved).toEqual([["https://raw.githubusercontent.com/acme/tools/HEAD/index.json"]]);
    expect(sources.state.get().pending).toBeUndefined();
  });

  it("cannot add a source whose fetch failed, and says why", async () => {
    const { sources, saved } = harness(() => Promise.reject(new Error("address-refused")));
    sources.setDraft("https://example.com/index.json");
    await sources.review();
    sources.add();
    expect(saved).toEqual([]);
    expect(sources.state.get().error).toBe("address-refused");
  });

  it("does not fetch an unusable address, and browsing a kept source never offers Add", async () => {
    let fetched = 0;
    const { sources, saved } = harness(() => {
      fetched++;
      return Promise.resolve(index());
    });
    sources.setDraft("http://example.com/x.json");
    await sources.review();
    expect(fetched).toBe(0);
    await sources.browse("https://example.com/index.json");
    sources.add();
    expect(saved).toEqual([]);
    expect(sources.state.get().pending).toMatchObject({ keep: false, status: "ready" });
  });

  it("removes a kept source", async () => {
    const { sources, saved } = harness();
    sources.setDraft("https://example.com/index.json");
    await sources.review();
    sources.add();
    sources.remove("https://example.com/index.json");
    expect(saved.at(-1)).toEqual([]);
  });
});
