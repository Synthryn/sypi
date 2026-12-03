import { describe, expect, it } from "vitest";
import { extensionSourcesConfig } from "../../../../../apps/sypi/src/config/domains/extension-sources.ts";
import {
  createSources,
  resolveSource,
} from "../../../../../apps/sypi/src/features/extensions/sources.ts";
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
    ])
      expect(resolveSource(bad, SHORTHAND).ok).toBe(false);
  });
});

const index = (): HostedIndex => ({
  schemaVersion: 1,
  revision: 3,
  generatedAt: "2026-01-01T00:00:00Z",
  packages: [],
});

function harness(fetchIndex = () => Promise.resolve(index())) {
  const saved: string[][] = [];
  let kept: readonly string[] = [];
  const config = () => ({
    ...extensionSourcesConfig(<T>(definition: { default: T }) => definition.default),
    list: kept,
  });
  const sources = createSources({
    text: config,
    fetchIndex,
    save(urls) {
      saved.push([...urls]);
      kept = urls;
      return true;
    },
  });
  return { sources, saved };
}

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
