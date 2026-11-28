import { describe, expect, it } from "vitest";
import { createClientStore } from "../../state/client-store.ts";
import type { UiEvent } from "../../state/events.ts";
import { createCorpus } from "./corpus.ts";
import type { Query } from "./search.ts";
import { createSearcher, locate } from "./searcher.ts";

const S = "s1";
const query = (text: string, rest: Partial<Query> = {}): Query => ({
  text,
  caseSensitive: false,
  regex: false,
  wholeWord: false,
  ...rest,
});

let seq = 0;
const turn = (n: number, text: string, tool = false): UiEvent[] => [
  { sessionId: S, seq: ++seq, type: "message.started", messageId: `m${n}`, role: "assistant" },
  { sessionId: S, seq: ++seq, type: "block.delta", messageId: `m${n}`, blockId: `b${n}`, text },
  ...(tool
    ? ([
        {
          sessionId: S,
          seq: ++seq,
          type: "toolcall.started",
          messageId: `m${n}`,
          toolCallId: `t${n}`,
          name: "bash",
          input: `{"command":"grep needle"}`,
        },
        { sessionId: S, seq: ++seq, type: "toolcall.output", toolCallId: `t${n}`, text: "needle" },
      ] as const)
    : []),
];

function session(count: number, text: (n: number) => string, tools = (_n: number) => false) {
  const client = createClientStore({ schedule: () => () => undefined });
  client.switchSession(S);
  const events: UiEvent[] = [
    { sessionId: S, seq: ++seq, type: "session.opened", title: "t" },
    ...Array.from({ length: count }, (_, n) => turn(n, text(n), tools(n))).flat(),
  ];
  client.push(...events);
  client.flush();
  return client;
}

describe("corpus and searcher", () => {
  it("counts matches in message text and in tool call arguments and output, in order", () => {
    const client = session(
      4,
      (n) => `needle ${n} needle`,
      (n) => n === 2,
    );
    const segments = createCorpus().segments(client.get(), true);
    const found = createSearcher().run(segments, query("needle"), 1000);
    // 4 messages x 2, plus the tool call's input and output once each.
    expect(found?.total).toBe(10);
    expect(found?.hits.map((hit) => hit.segment.id)).toEqual([
      "b0",
      "b1",
      "b2",
      "t2:in",
      "t2:out",
      "b3",
    ]);
    const place = locate(found?.hits ?? [], 7);
    expect(place?.hit.segment.id).toBe("t2:out");
    expect(createCorpus().segments(client.get(), false)).toHaveLength(4);
  });

  it("an unchanged message keeps its segments when another one arrives", () => {
    const client = session(3, (n) => `text ${n}`);
    const corpus = createCorpus();
    const before = corpus.segments(client.get(), true);
    client.push(...turn(3, "text 3"));
    client.flush();
    const after = corpus.segments(client.get(), true);
    expect(after).toHaveLength(4);
    expect(after.slice(0, 3).every((segment, at) => segment === before[at])).toBe(true);
  });

  it("an invalid expression is reported, not thrown", () => {
    const client = session(1, () => "x");
    const segments = createCorpus().segments(client.get(), true);
    expect(createSearcher().run(segments, query("(", { regex: true }), 10)).toBeUndefined();
  });

  it("stops counting at the limit and says so", () => {
    const client = session(50, () => "a a a a");
    const segments = createCorpus().segments(client.get(), true);
    const found = createSearcher().run(segments, query("a"), 20);
    expect(found?.total).toBe(20);
    expect(found?.capped).toBe(true);
  });

  it("a 10,000-message session is searched, extended and re-searched within a generous budget", () => {
    const client = session(
      10_000,
      (n) => `message number ${n} about ${n % 7 === 0 ? "needles" : "hay"}`,
    );
    const corpus = createCorpus();
    const searcher = createSearcher();
    const first = performance.now();
    const segments = corpus.segments(client.get(), true);
    expect(segments).toHaveLength(10_000);
    const wide = searcher.run(segments, query("n"), 1_000_000);
    const typed: number[] = [];
    let narrow = wide;
    for (const text of ["ne", "nee", "need", "needl", "needle"]) {
      const at = performance.now();
      narrow = searcher.run(corpus.segments(client.get(), true), query(text), 1_000_000);
      typed.push(performance.now() - at);
    }
    const total = performance.now() - first;
    expect(wide?.total).toBeGreaterThan(narrow?.total ?? 0);
    expect(narrow?.total).toBe(Math.ceil(10_000 / 7));
    // The extensions only rescan the texts that matched the shorter query, so they cost far less
    // than the first scan; the absolute bound is loose enough for a loaded machine.
    expect(Math.max(...typed)).toBeLessThan(500);
    expect(total).toBeLessThan(5000);
  });
});
