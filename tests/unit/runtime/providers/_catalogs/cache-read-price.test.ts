import { describe, expect, it } from "vitest";
import { cleanModel } from "../../../../../packages/runtime/src/providers/_catalogs/entry.ts";
import { parseModelsDev } from "../../../../../packages/runtime/src/providers/_catalogs/parse.ts";

describe("cache-read price", () => {
  it("is read from models.dev cost.cache_read and kept only when valid", () => {
    const data = parseModelsDev({
      acme: {
        models: {
          a: { cost: { input: 1, output: 2, cache_read: 0.1 } },
          b: { cost: { input: 1, output: 2 } },
          c: { cost: { input: 1, output: 2, cache_read: -1 } },
        },
      },
    });
    expect(data["acme"]?.["a"]?.pricing).toEqual({ input: 1, output: 2, cacheRead: 0.1 });
    expect(data["acme"]?.["b"]?.pricing).toEqual({ input: 1, output: 2 });
    expect(data["acme"]?.["c"]?.pricing).toEqual({ input: 1, output: 2 });
  });

  it("survives the cache round trip", () => {
    expect(cleanModel({ pricing: { input: 1, output: 2, cacheRead: 0.5 } }).pricing).toEqual({
      input: 1,
      output: 2,
      cacheRead: 0.5,
    });
  });
});
