import { describe, expect, it } from "vitest";

import {
  createSceneRenderCache,
  type SceneRenderCache,
  type SceneRenderCacheOptions,
  type SceneRenderCacheStats,
} from "../src/index.ts";

describe("@sytui/core public render cache types", () => {
  it("exposes the cache lifecycle and diagnostic contracts through the facade", () => {
    const options = { maxEntries: 2 } satisfies SceneRenderCacheOptions;
    const cache: SceneRenderCache = createSceneRenderCache(options);
    const stats: SceneRenderCacheStats = cache.stats;

    expect(cache.maxEntries).toBe(options.maxEntries);
    expect(cache.size).toBe(0);
    expect(stats).toEqual({ bypasses: 0, evictions: 0, hits: 0, misses: 0 });
    expect(Object.isFrozen(stats)).toBe(true);
    cache.clear();
    expect(cache.size).toBe(0);
  });
});
