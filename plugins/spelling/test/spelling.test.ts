import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { PluginObserverInput } from "@synthryn/sypi/sdk/hooks";
import { expect, it } from "vitest";
import type { Checker } from "../src/checker.ts";
import { Host, type Request } from "../src/host.ts";
import { Spelling } from "../src/spelling.ts";
import { proseWords, typoLine } from "../src/words.ts";

const instance = {
  instanceId: "i",
  generation: "g",
  package: { id: "spelling" },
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
const said = (text: string, role = "user") =>
  ({
    phase: "message.committed",
    context: { kind: "operation", scope },
    message: { role, text },
  }) as unknown as PluginObserverInput;

/** A checker that knows a few typos. */
const fake: Checker = {
  name: "fake",
  check: async (words) =>
    new Map(
      words.flatMap((w): [string, string[]][] =>
        w === "recieve" ? [[w, ["receive", "relieve"]]] : w === "zzq" ? [[w, []]] : [],
      ),
    ),
};

function app(settings: unknown, find: () => Promise<Checker | undefined> = async () => fake) {
  const shown: Record<string, string> = {};
  let viewId = "";
  let n = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.effect.admit") {
      const d = (
        params["effect"] as {
          delivery: { view: { scope: { viewId: string }; root: { text: string } } };
        }
      ).delivery.view;
      viewId = d.scope.viewId;
      shown[viewId] = d.root.text;
      return { actionId: "a", actionRevision: "r", remainingMs: 1 };
    }
    return { status: "completed", value: { revision: `v${++n}` } };
  }) as Request;
  const spelling = new Spelling(
    new Host(instance, request),
    { registrationId: "w", revision: "w0" },
    { registrationId: "t", revision: "t0" },
    async () => settings,
    find,
  );
  return { spelling, shown };
}

it("names a typo with its best fix and offers the corrected word when autocorrect is on", async () => {
  const { spelling, shown } = app({ autocorrect: true });
  await spelling.observe("o", said("I will recieve the hello package"));
  expect(shown["spelling-status"]).toBe("Typo: recieve → receive");
  expect(shown["spelling-words"]).toBe("3 receive will hello package");
});

it("autocorrect is off by default: the typo's fix is not offered, only words spelt right", async () => {
  const { spelling, shown } = app({});
  await spelling.observe("o", said("I will recieve the hello package"));
  expect(shown["spelling-words"]).toBe("3 will hello package");
  expect(shown["spelling-words"]).not.toContain("receive");
});

it("typoDetection off keeps the status line empty; everything off withdraws the vocabulary", async () => {
  const { spelling, shown } = app({ typoDetection: false });
  await spelling.observe("o", said("recieve things"));
  expect(shown["spelling-status"] ?? "").toBe("");
  const off = app({ autocomplete: false, typoDetection: false });
  await off.spelling.observe("o", said("recieve things"));
  expect(off.shown["spelling-words"] ?? "").toBe("");
});

it("stays quiet without a checker, says so once, and survives a checker that fails", async () => {
  const none = app({}, async () => undefined);
  await none.spelling.observe("o", said("recieve things"));
  expect(none.shown["spelling-status"]).toBe("Spelling: no checker (install aspell)");
  expect(none.shown["spelling-words"] ?? "").toBe("");

  const broken = app({}, async () => ({
    name: "broken",
    check: async () => {
      throw new Error("boom");
    },
  }));
  await expect(broken.spelling.observe("o", said("recieve things"))).resolves.toBeUndefined();
  expect(broken.shown["spelling-status"] ?? "").toBe("");
});

it("ignores assistant messages", async () => {
  const { spelling, shown } = app({});
  await spelling.observe("o", said("recieve", "assistant"));
  expect(shown).toEqual({});
});

it("checks prose only: code, links, paths and CamelCase are not typos", () => {
  expect(
    proseWords(
      "Fix teh bug in `fooo()` see https://exampl.com/xyz and src/fooo.ts, FooBar HTTP\n```\nbaar\n```\nthen Hello",
    ),
  ).toEqual(["Fix", "teh", "bug", "in", "see", "and", "then", "Hello"]);
});

it("the status line shows three typos and counts the rest", () => {
  const typos = new Map([
    ["a1x", "a"],
    ["b1x", "b"],
    ["c1x", ""],
    ["d1x", "d"],
  ]);
  expect(typoLine(typos)).toBe("Typo: a1x → a, b1x → b, c1x +1");
  expect(typoLine(new Map())).toBe("");
});
