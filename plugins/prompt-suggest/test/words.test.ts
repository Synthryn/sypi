import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { PluginObserverInput } from "@synthryn/sypi/sdk/hooks";
import { expect, it } from "vitest";
import { Host, type Request } from "../src/host.ts";
import { Suggest } from "../src/suggest.ts";
import { Words } from "../src/words.ts";

const instance = {
  instanceId: "i",
  generation: "g",
  package: { id: "prompt-suggest" },
} as unknown as PluginHostInstance;
const scope = {
  runtimeId: "r",
  historyId: "h",
  sessionId: "s",
  profileId: "p",
  runId: "run",
  operationId: "o",
  generation: "g",
  configRevision: "c",
} as PluginHostScope;
const submitted = (text: string) =>
  ({
    phase: "message.committed",
    outcome: "completed",
    context: { kind: "operation", scope },
    message: { role: "user", text },
  }) as unknown as PluginObserverInput;
const started = {
  phase: "run.started",
  outcome: "pending",
  context: { kind: "operation", scope },
} as unknown as PluginObserverInput;

/** A host with saved state and a record of every model call and every published vocabulary. */
function app(initial: unknown) {
  let settings = initial;
  let pending: Record<string, unknown> = {};
  let saved: { revision: string; value: unknown } | undefined;
  const published: string[] = [];
  const models: unknown[] = [];
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.effect.admit") {
      pending = params["effect"] as Record<string, unknown>;
      return { actionId: "a", actionRevision: "r", remainingMs: 1 };
    }
    switch (pending["kind"]) {
      case "state.read":
        return {
          status: "completed",
          value: { revision: saved?.revision ?? null, value: saved?.value ?? null },
        };
      case "state.compare-exchange": {
        if ((saved?.revision ?? null) !== pending["expectedRevision"])
          return { status: "refused", reason: "conflict", value: null };
        saved = {
          revision: `r${Number(saved?.revision?.slice(1) ?? 0) + 1}`,
          value: pending["value"],
        };
        return { status: "completed", value: { revision: saved.revision } };
      }
      case "presentation.publish": {
        const d = pending["delivery"] as { view: { root: { text: string } } };
        published.push(d.view.root.text);
        return { status: "completed", value: { revision: `v${published.length}` } };
      }
      default:
        models.push(pending);
        return { status: "completed", value: { text: "x" } };
    }
  }) as Request;
  const make = () =>
    new Suggest(
      new Host(instance, request),
      { registrationId: "v", revision: "v0" },
      { registrationId: "w", revision: "w0" },
      async () => settings,
    );
  return {
    suggest: make(),
    restart: make,
    set: (value: unknown) => (settings = value),
    published,
    models,
    saved: () => saved,
  };
}
const on = { wordCompletion: true };
/** What the client does with the published vocabulary: the best word that extends the typed prefix. */
const completeWord = (typed: string, vocabulary: string): string | undefined => {
  const [shortest, ...words] = vocabulary.split(" ");
  const prefix = typed.split(" ").at(-1) ?? "";
  return prefix.length < Number(shortest)
    ? undefined
    : words.find((word) => word.length > prefix.length && word.startsWith(prefix));
};

it("learns words from submitted prompts and completes the typed prefix with Tab's word, asking no model", async () => {
  const t = app(on);
  await t.suggest.observe("o", submitted("please refactor the parser"));
  await t.suggest.observe("o", submitted("refactor again, then review"));
  const vocabulary = t.published.at(-1) ?? "";
  expect(vocabulary.startsWith("3 refactor")).toBe(true);
  expect(completeWord("ref", vocabulary)).toBe("refactor");
  expect(completeWord("please ref", vocabulary)).toBe("refactor");
  expect(completeWord("re", vocabulary)).toBeUndefined(); // shorter than the shortest prefix
  expect(completeWord("refactor", vocabulary)).toBeUndefined(); // nothing left to add
  expect(completeWord("ref ", vocabulary)).toBeUndefined(); // the word is finished
  expect(t.models).toHaveLength(0);
});

it("offers nothing while off, and withdraws the vocabulary when turned off", async () => {
  const off = app({ wordCompletion: false });
  await off.suggest.observe("o", submitted("refactor the parser"));
  expect(off.published).toHaveLength(0);
  expect(off.saved()).toBeUndefined();

  const t = app(on);
  await t.suggest.observe("o", submitted("refactor the parser"));
  expect(completeWord("ref", t.published.at(-1) ?? "")).toBe("refactor");
  t.set({ wordCompletion: false });
  await t.suggest.observe("o", started);
  expect(t.published.at(-1)).toBe("");
  expect(completeWord("ref", t.published.at(-1) ?? "")).toBeUndefined();
});

it("does not learn from a prompt holding a secret, but learns an ordinary one beside it", async () => {
  const t = app(on);
  await t.suggest.observe(
    "o",
    submitted("deploy with key sk-abcdefghijklmnopqrstuvwxyz0123456789 please"),
  );
  expect(t.saved()).toBeUndefined();
  await t.suggest.observe("o", submitted("deploy the staging environment"));
  const vocabulary = t.published.at(-1) ?? "";
  expect(completeWord("stag", vocabulary)).toBe("staging");
  expect(vocabulary).not.toContain("abcdefghijkl");
  expect(completeWord("plea", vocabulary)).toBeUndefined();
});

it("remembers words across restarts and republishes them when a run starts", async () => {
  const t = app(on);
  await t.suggest.observe("o", submitted("migrate the database"));
  const next = t.restart();
  await next.observe("o", started);
  expect(completeWord("migr", t.published.at(-1) ?? "")).toBe("migrate");
});

it("keeps at most the configured number of words, forgetting the rarest and oldest", () => {
  const words = new Words(200);
  words.learn("keeper keeper keeper");
  for (let i = 0; i < 400; i++)
    words.learn(
      `${"abcdefghij"[i % 10]}word${"klmnopqrst"[Math.floor(i / 10) % 10]}${"uvwxyzabcd"[Math.floor(i / 100)]}ab`,
    );
  expect(words.size).toBeLessThanOrEqual(200);
  expect(words.ranked()[0]).toBe("keeper");
  const smaller = new Words(200);
  smaller.learn("alpha bravo charlie delta");
  expect(smaller.limit(200)).toBe(false);
});

it("ranks by use then recency, and restores a saved index", () => {
  const words = new Words(1000);
  words.learn("render review");
  words.learn("review");
  words.learn("rename");
  expect(words.ranked()).toEqual(["review", "rename", "render"]);
  const again = Words.from(JSON.parse(JSON.stringify(words)), 1000);
  expect(again.ranked()).toEqual(words.ranked());
  expect(Words.from({ words: [["ok", 1, 1], [5], "x"] }, 10).size).toBe(0);
});
