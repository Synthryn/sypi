/**
 * `fetchLiveChangelog`/`loadChangelog` are exercised against a stubbed global
 * `fetch` — no real network, per L20. `readVendoredChangelog` reads this
 * checkout's actual vendored copy, which the repo always carries.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchLiveChangelog,
  loadChangelog,
  readVendoredChangelog,
  vendoredChangelogPath,
} from "./fetch.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readVendoredChangelog", () => {
  it("reads this checkout's vendored CHANGELOG.md", () => {
    const text = readVendoredChangelog();
    expect(text).toBeDefined();
    expect(text).toContain("##");
  });

  it("points at packages/coding-agent/CHANGELOG.md", () => {
    expect(vendoredChangelogPath()).toMatch(/packages\/coding-agent\/CHANGELOG\.md$/);
  });
});

describe("fetchLiveChangelog", () => {
  it("returns the body on a 200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, text: () => Promise.resolve("## [1.0.0]") }),
    );
    expect(await fetchLiveChangelog("earendil-works/pi")).toBe("## [1.0.0]");
  });

  it("returns undefined on a non-200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, text: () => Promise.resolve("") }),
    );
    expect(await fetchLiveChangelog("earendil-works/pi")).toBeUndefined();
  });

  it("returns undefined rather than throwing when fetch rejects (offline)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("getaddrinfo ENOTFOUND")));
    expect(await fetchLiveChangelog("earendil-works/pi")).toBeUndefined();
  });
});

describe("loadChangelog", () => {
  it("prefers a live fetch when it succeeds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, text: () => Promise.resolve("live text") }),
    );
    const loaded = await loadChangelog("earendil-works/pi");
    expect(loaded).toEqual({ text: "live text", source: "live" });
  });

  it("falls back to the vendored copy when the live fetch fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const loaded = await loadChangelog("earendil-works/pi");
    expect(loaded?.source).toBe("vendored");
    expect(loaded?.text).toBe(readVendoredChangelog());
  });
});
