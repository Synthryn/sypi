import { afterEach, describe, expect, it } from "vitest";
import { mount, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const open = { tools: { collapsedHar: false } };
const entries = Array.from({ length: 5 }, (_, i) => ({
  index: i,
  method: i === 1 ? "POST" : "GET",
  url: `https://api.example.com/v1/item/${i}`,
  status: i === 1 ? 500 : 200,
  mime: "application/json",
  ms: 100 + i,
  size: 10,
}));
const list = (extra: Record<string, unknown> = {}) => ({
  id: "h1",
  name: "har",
  input: JSON.stringify({ op: "list", url: "item", status: null }),
  output: JSON.stringify({
    source: "net/trace.har",
    total: 9,
    matched: 5,
    shown: 5,
    entries,
    ...extra,
  }),
  ok: true,
});

describe("HAR card", () => {
  it("summarises the call in the header and lists the matched requests", async () => {
    const m = await mount([list()], open);
    const frame = m.view.frame();
    expect(frame).toContain("har list url=item");
    expect(frame).toContain("5 of 9 requests");
    expect(frame).toContain("POST 500 https://api.example.com/v1/item/1 101ms");
    expect(frame).toContain("GET 200 https://api.example.com/v1/item/4 104ms");
  });

  it("starts collapsed to its header unless tools.collapsedHar is off", async () => {
    const closed = await mount([list()]);
    expect(closed.view.frame()).toContain("har list url=item");
    expect(closed.view.frame()).not.toContain("5 of 9 requests");
  });

  it("holds back entries beyond har.maxEntries and says how many", async () => {
    const m = await mount([list()], { ...open, har: { maxEntries: 2 } });
    const frame = m.view.frame();
    expect(frame).toContain("item/1");
    expect(frame).not.toContain("item/2");
    expect(frame).toContain("3 more requests");
  });

  it("draws each line from the user's entry template and the card from its titles", async () => {
    const m = await mount([list()], {
      ...open,
      har: { line: "#{index} {status} {method}" },
      tools: { collapsedHar: false, titleHar: "Network" },
    });
    const frame = m.view.frame();
    expect(frame).toContain("#1 500 POST");
    expect(frame).not.toContain("api.example.com/v1/item/1 101ms");
    expect(frame).toContain("Network");
  });

  it("says when nothing matched", async () => {
    const m = await mount([list({ matched: 0, shown: 0, entries: [] })], {
      ...open,
      har: { empty: "Nothing here." },
    });
    expect(m.view.frame()).toContain("Nothing here.");
  });

  it("draws one request with its redacted headers and body", async () => {
    const detail = {
      id: "h2",
      name: "har",
      input: JSON.stringify({ op: "entry", index: 0 }),
      output: JSON.stringify({
        source: "net/trace.har",
        index: 0,
        method: "GET",
        url: "https://api.example.com/v1/users",
        status: 200,
        request: {
          headers: [{ name: "Authorization", value: "[redacted]" }],
          cookies: [],
          body: null,
        },
        response: {
          headers: [{ name: "Content-Type", value: "application/json" }],
          cookies: [],
          body: { mime: "application/json", size: 12, text: '{"ok":true}', truncated: false },
        },
      }),
      ok: true,
    };
    const m = await mount([detail], open);
    const frame = m.view.frame();
    expect(frame).toContain("GET https://api.example.com/v1/users -> 200");
    expect(frame).toContain("Authorization: [redacted]");
    expect(frame).toContain('{"ok":true}');
  });

  it("summarises timings", async () => {
    const timings = {
      id: "h3",
      name: "har",
      input: JSON.stringify({ op: "timings" }),
      output: JSON.stringify({
        source: "net/trace.har",
        matched: 3,
        totalMs: 1050,
        p50Ms: 120,
        p95Ms: 900,
        maxMs: 900,
        phaseTotalsMs: {},
        slowest: [
          { index: 1, method: "POST", url: "https://api.example.com/login", status: 404, ms: 900 },
        ],
      }),
      ok: true,
    };
    const m = await mount([timings], open);
    const frame = m.view.frame();
    expect(frame).toContain(
      "3 requests, 1050 ms in all, median 120 ms, p95 900 ms, slowest 900 ms",
    );
    expect(frame).toContain("POST 404 https://api.example.com/login 900ms");
  });
});
