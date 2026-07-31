/**
 * `fetchLiveChangelog`/`loadChangelog` are exercised against a stubbed global
 * `fetch` — no real network.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchLiveChangelog, loadChangelog } from "./fetch.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchLiveChangelog", () => {
  it("returns the body on a 200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, text: () => Promise.resolve("## [1.0.0]") }),
    );
    expect(await fetchLiveChangelog("earendil-works/pi")).toBe("## [1.0.0]");
  });

  it("throws on a non-200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 404, text: () => Promise.resolve("") }),
    );
    await expect(fetchLiveChangelog("earendil-works/pi")).rejects.toThrow("HTTP 404");
  });

  it("throws when fetch rejects", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("getaddrinfo ENOTFOUND")));
    await expect(fetchLiveChangelog("earendil-works/pi")).rejects.toThrow("getaddrinfo ENOTFOUND");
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

  it("throws rather than falling back to the vendored copy", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    await expect(loadChangelog("earendil-works/pi")).rejects.toThrow("offline");
  });
});
