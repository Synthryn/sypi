import { expect, it } from "vitest";
import { nativeResponsesSummary } from "../../../../packages/runtime/src/agent/responses-native-compaction.ts";
import type { Journal, JournalScope } from "../../../../packages/runtime/src/storage/journal.ts";
import type { ResponsesSelection } from "../../../../packages/runtime/src/providers/_dialects/responses.ts";

const item = { type: "compaction", id: "cmp", encrypted_content: "blob" };
const reply = () => Response.json({ output: [item] });

function run(options: {
  fetcher: typeof fetch;
  signal?: AbortSignal;
  recordResult?: () => Promise<{ created: boolean; sequence: string }>;
  recordIntent?: () => Promise<{ created: boolean }>;
}) {
  const results: string[] = [];
  const journal = {
    recordIntent: options.recordIntent ?? (async () => ({ created: true })),
    recordResult:
      options.recordResult ??
      (async (_scope: unknown, _effect: string, outcome: string) => {
        results.push(outcome);
        return { created: true, sequence: "1" };
      }),
  } as unknown as Journal;
  const summary = nativeResponsesSummary({
    journal,
    scope: {} as JournalScope,
    effectId: "effect:native",
    selection: { apiKey: "key", model: "model" } as ResponsesSelection,
    body: {},
    intent: {},
    fits: () => true,
    fetcher: options.fetcher,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  return { summary, results };
}

it("returns the provider item with the summary instead of staging it elsewhere", async () => {
  const { summary, results } = run({ fetcher: async () => reply() });
  expect(await summary).toMatchObject({ effectId: "effect:native", opaque: [item] });
  expect(results).toEqual(["completed"]);
});

it("an abort stops the compaction instead of falling back to a local summary", async () => {
  const controller = new AbortController();
  const fetcher = (async (_url: unknown, init?: RequestInit) => {
    controller.abort();
    init?.signal?.throwIfAborted();
    return reply();
  }) as typeof fetch;
  const { summary, results } = run({ fetcher, signal: controller.signal });
  await expect(summary).rejects.toThrow(/abort/i);
  expect(results).toEqual(["cancelled"]);
});

it("an effect that cannot be settled blocks the fallback and names the effect", async () => {
  const { summary } = run({
    fetcher: async () => reply(),
    recordResult: async () => {
      throw new Error("disk full");
    },
  });
  await expect(summary).rejects.toThrow(/effect:native.*disk full/);
});

it("a journal that cannot record the intent propagates its error", async () => {
  let called = false;
  const { summary } = run({
    fetcher: async () => {
      called = true;
      return reply();
    },
    recordIntent: async () => {
      throw new Error("journal closed");
    },
  });
  await expect(summary).rejects.toThrow("journal closed");
  expect(called).toBe(false);
});
