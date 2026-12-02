import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withSessionTools } from "../../../../../packages/runtime/src/agent/session-tool-definitions.ts";
import { resolveAttachments } from "../../../../../packages/runtime/src/sessions/attachments.ts";
import {
  HarSources,
  parseHarArguments,
  type HarArguments,
  type HarToolResult,
} from "../../../../../packages/runtime/src/tools/har/tool.ts";

const SECRET = "sk-live-abcdefghijklmnop1234";
const jsonBody = JSON.stringify({ ok: true, access_token: "tok_1234567890abcdef" });

const capture = JSON.stringify({
  log: {
    version: "1.2",
    entries: [
      {
        startedDateTime: "2026-11-22T10:00:00.000Z",
        time: 120,
        request: {
          method: "get",
          url: `https://api.example.com/v1/users?api_key=${SECRET}`,
          headers: [
            { name: "Authorization", value: `Bearer ${SECRET}` },
            { name: "Accept", value: "application/json" },
          ],
          cookies: [{ name: "sid", value: "cookie-secret-value" }],
        },
        response: {
          status: 200,
          headers: [
            { name: "Set-Cookie", value: "sid=cookie-secret-value; HttpOnly" },
            { name: "Content-Type", value: "application/json" },
          ],
          cookies: [{ name: "sid", value: "cookie-secret-value" }],
          content: {
            size: 42,
            mimeType: "application/json",
            encoding: "base64",
            text: Buffer.from(jsonBody).toString("base64"),
          },
        },
        timings: { blocked: 5, dns: -1, connect: 10, ssl: 20, send: 1, wait: 70, receive: 14 },
      },
      {
        startedDateTime: "2026-11-22T10:00:01.000Z",
        time: 900,
        request: {
          method: "POST",
          url: "https://api.example.com/v1/login",
          headers: [],
          cookies: [],
          postData: { mimeType: "application/json", text: '{"password":"hunter2hunter2"}' },
        },
        response: {
          status: 404,
          headers: [],
          cookies: [],
          content: { size: 5, mimeType: "text/html", text: "x".repeat(100) },
        },
        timings: { wait: 800, receive: 100 },
      },
      {
        startedDateTime: "2026-11-22T10:00:02.000Z",
        time: 30,
        request: {
          method: "GET",
          url: "https://cdn.example.com/logo.png",
          headers: [],
          cookies: [],
        },
        response: {
          status: 200,
          headers: [],
          cookies: [],
          content: { size: 4, mimeType: "image/png", encoding: "base64", text: "iVBORw==" },
        },
        timings: {},
      },
    ],
  },
});

const base: HarArguments = { op: "list", filter: {}, part: "both" };
function run(args: Partial<HarArguments>): HarToolResult {
  const sources = new HarSources();
  sources.attach("s", "net/trace.har", capture);
  return sources.execute("s", { ...base, ...args });
}
/** The fields the tests read; each test only touches the ones its operation returns. */
interface Output {
  matched: number;
  shown: number;
  totalMs: number;
  maxMs: number;
  entries: { index: number; status: number; url: string }[];
  response: { body: { text: string; truncated: boolean; omitted: string; size: number | null } };
  phaseTotalsMs: Record<string, number>;
  slowest: { index: number; ms: number }[];
}
const value = (result: HarToolResult): Output => {
  if (result.status !== "completed") throw new Error(result.reason);
  return result.value as unknown as Output;
};

describe("har tool", () => {
  it("lists entries and filters by url, method, status class and mime", () => {
    expect(value(run({})).matched).toBe(3);
    expect(value(run({ filter: { url: "LOGIN" } })).entries.map((e) => e.index)).toEqual([1]);
    expect(value(run({ filter: { method: "post" } })).matched).toBe(1);
    expect(value(run({ filter: { status: "4xx" } })).entries[0]?.status).toBe(404);
    expect(value(run({ filter: { status: "200" } })).matched).toBe(2);
    expect(value(run({ filter: { mime: "image" } })).entries[0]?.url).toContain("logo.png");
    expect(value(run({ limit: 1 }))).toMatchObject({ matched: 3, shown: 1 });
  });

  it("decodes a base64 textual body and describes a binary one", () => {
    const json = value(run({ op: "entry", index: 0, part: "response" }));
    expect(json.response.body.text).toContain('"ok":true');
    const image = value(run({ op: "entry", index: 2, part: "response" }));
    expect(image.response.body).toMatchObject({ omitted: "not a text type", size: 4 });
  });

  it("cuts bodies at maxBytes and says so", () => {
    const html = value(run({ op: "entry", index: 1, part: "response", maxBytes: 10 }));
    expect(html.response.body).toMatchObject({ text: "xxxxxxxxxx", truncated: true });
  });

  it("never shows credentials from headers, cookies, URLs or bodies", () => {
    const first = JSON.stringify(value(run({ op: "entry", index: 0 })));
    const list = JSON.stringify(value(run({})));
    const login = JSON.stringify(value(run({ op: "entry", index: 1 })));
    for (const text of [first, list, login]) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain("cookie-secret-value");
      expect(text).not.toContain("tok_1234567890abcdef");
      expect(text).not.toContain("hunter2hunter2");
    }
    expect(first).toContain("Authorization");
    expect(first).toContain("[redacted]");
  });

  it("summarises timings for the matching entries", () => {
    const all = value(run({ op: "timings" }));
    expect(all).toMatchObject({ matched: 3, totalMs: 1050, maxMs: 900 });
    expect(all.phaseTotalsMs).toMatchObject({ dns: 0, wait: 870, receive: 114 });
    expect(all.slowest[0]).toMatchObject({ index: 1, ms: 900 });
    expect(value(run({ op: "timings", filter: { status: "200" } })).matched).toBe(2);
  });

  it("explains each way a call can fail", () => {
    expect(new HarSources().execute("s", base)).toMatchObject({ status: "failed" });
    expect(run({ op: "entry" })).toMatchObject({
      status: "failed",
      reason: expect.stringContaining("index"),
    });
    expect(run({ op: "entry", index: 9 })).toMatchObject({
      reason: expect.stringContaining("no entry 9"),
    });
    expect(run({ source: "other.har" })).toMatchObject({
      reason: expect.stringContaining("net/trace.har"),
    });
    expect(new HarSources().attach("s", "a.har", "{}")).toBe(
      "not a HAR capture: log.entries is missing",
    );
    expect(new HarSources().attach("s", "a.har", "<html>")).toBe("not valid JSON");
  });

  it("needs a source name once several captures are attached", () => {
    const sources = new HarSources();
    sources.attach("s", "a.har", capture);
    sources.attach("s", "b.har", capture);
    expect(sources.execute("s", base)).toMatchObject({ status: "failed" });
    expect(sources.execute("s", { ...base, source: "b.har" })).toMatchObject({
      status: "completed",
    });
    expect(sources.execute("other-session", base)).toMatchObject({ status: "failed" });
  });

  it("validates a model call", () => {
    expect(parseHarArguments({ op: "list", url: "x", status: null, limit: 5 })).toMatchObject({
      op: "list",
      filter: { url: "x" },
      limit: 5,
      part: "both",
    });
    expect(parseHarArguments({ op: "delete" })).toBeUndefined();
    expect(parseHarArguments({ op: "list", limit: -1 })).toBeUndefined();
    expect(parseHarArguments({ op: "list", extra: 1 })).toBeUndefined();
  });

  it("is offered to the model beside the todo tool", () => {
    const names = withSessionTools("messages", []).map((tool) => (tool as { name: string }).name);
    expect(names).toEqual(["todo", "har", "ask", "wait"]);
  });
});

describe("attaching a .har file", () => {
  it("keeps it as a queryable source instead of raw text", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-har-")));
    try {
      mkdirSync(join(root, "net"));
      writeFileSync(join(root, "net", "trace.har"), capture);
      const sources = new HarSources();
      const result = await resolveAttachments(root, [{ path: "net/trace.har" }], (path, text) =>
        sources.attach("s", path, text),
      );
      if (!result.ok) throw new Error(result.reason);
      expect(result.blocks[0]).toContain('kind="har"');
      expect(result.blocks[0]).toContain('entries="3"');
      expect(result.blocks[0]).not.toContain("api.example.com");
      expect(sources.paths("s")).toEqual(["net/trace.har"]);

      writeFileSync(join(root, "bad.har"), "nope");
      const bad = await resolveAttachments(root, [{ path: "bad.har" }], (path, text) =>
        sources.attach("s", path, text),
      );
      expect(bad).toEqual({ ok: false, reason: "bad.har: not valid JSON" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
