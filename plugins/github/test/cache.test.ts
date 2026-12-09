import { describe, expect, it } from "vitest";
import { ReadCache } from "../src/cache.ts";
import type { HttpRequest, HttpResponse } from "../src/http.ts";

const get = (path: string): HttpRequest => ({
  method: "GET",
  path,
  query: {},
  accept: "application/json",
  body: "",
});

function setup(softTtlSeconds = 300, hardTtlSeconds = 3600) {
  let clock = 0;
  let served = 0;
  const calls: string[] = [];
  const status = { code: 200 };
  const cache = new ReadCache(() => clock);
  const transport = cache.wrap(
    async (request): Promise<HttpResponse> => {
      calls.push(`${request.method} ${request.path}`);
      served += 1;
      return { status: status.code, body: `v${served}`, truncated: false };
    },
    { softTtlSeconds, hardTtlSeconds },
    "gh github.com",
  );
  return { transport, calls, status, at: (seconds: number) => (clock = seconds * 1000) };
}

describe("the read cache", () => {
  it("answers a fresh repeat from memory, then refreshes a stale one behind the answer", async () => {
    const { transport, calls, at } = setup();
    expect((await transport(get("/a"))).body).toBe("v1");
    at(299);
    expect((await transport(get("/a"))).body).toBe("v1");
    expect(calls).toHaveLength(1);
    at(301);
    expect((await transport(get("/a"))).body).toBe("v1");
    await Promise.resolve();
    expect(calls).toHaveLength(2);
    expect((await transport(get("/a"))).body).toBe("v2");
  });

  it("fetches again past the hard TTL, after a write, and never keeps a failed read", async () => {
    const { transport, calls, status, at } = setup();
    await transport(get("/a"));
    at(3600);
    expect((await transport(get("/a"))).body).toBe("v2");
    await transport({ ...get("/a/comments"), method: "POST", body: "{}" });
    expect((await transport(get("/a"))).body).toBe("v4");
    status.code = 404;
    await transport(get("/missing"));
    await transport(get("/missing"));
    expect(calls.filter((call) => call === "GET /missing")).toHaveLength(2);
  });
});
