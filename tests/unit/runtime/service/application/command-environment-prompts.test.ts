import { expect, it } from "vitest";
import { parseAskRequest } from "../../../../../packages/protocol/src/event-decode.ts";
import { AskBroker } from "../../../../../packages/runtime/src/tools/ask.ts";
import { direnvPorts } from "../../../../../packages/runtime/src/service/application/command-environment-prompts.ts";

/** A person who answers every card a client can read with the button `press` picks. */
function person(press: (buttons: readonly string[]) => string | undefined) {
  const broker = new AskBroker();
  const questions: string[] = [];
  const ports = direnvPorts({
    broker,
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    sink: (event) => {
      if (event.kind !== "ask.requested") return;
      // A client that cannot read the question never shows it, and the wait would not end.
      if (parseAskRequest(JSON.parse(JSON.stringify(event))) === undefined)
        throw new Error("the client drops this question");
      questions.push(event.question);
      const label = press(event.options.map((option) => option.label));
      queueMicrotask(() =>
        broker.answer(event.askId, label ? { selected: [label], text: "" } : null),
      );
    },
  });
  return { ports, questions };
}

const deep = `/work/${Array.from({ length: 200 }, (_, at) => `folder-${at}`).join("/")}/.envrc`;

it("shows all of a long .envrc path before it can be loaded", async () => {
  const { ports, questions } = person(([yes]) => yes);
  expect(await ports.consent(deep)).toBe(true);
  expect(questions.length).toBeGreaterThan(1);
  const shown = questions.map((text) => text.replace(/\n\(part \d+ of \d+\)$/u, "")).join("");
  expect(shown).toContain(deep);
});

it("does not load it when an early card is refused", async () => {
  const { ports, questions } = person((buttons) => buttons.at(-1));
  expect(await ports.consent(deep)).toBe(false);
  expect(questions).toHaveLength(1);
});

it("writes out hidden characters in the path", async () => {
  const { ports, questions } = person(([yes]) => yes);
  await ports.consent("/work/a\u200Bb/.envrc");
  expect(questions).toEqual([expect.stringContaining("/work/a\u27E8U+200B\u27E9b/.envrc")]);
});

it("shows all of a long notice", async () => {
  const { ports, questions } = person(([yes]) => yes);
  await ports.inform(".envrc is blocked", `${deep} is blocked by direnv.`);
  await expect.poll(() => questions.at(-1)).toContain("is blocked by direnv.");
});
