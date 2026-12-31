import { expect, it } from "vitest";
import type { ActivityEvent } from "../../../../packages/protocol/src/event-contract.ts";
import { parseAskRequest } from "../../../../packages/protocol/src/event-decode.ts";
import type { PluginHostDialogAsk } from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { AskBroker } from "../../../../packages/runtime/src/tools/ask.ts";
import { askInFull } from "../../../../packages/runtime/src/tools/ask-in-full.ts";
import { askDialog } from "../../../../packages/runtime/src/tools/dialog.ts";

const names = Array.from({ length: 200 }, (_, at) => `folder-${String(at).padStart(3, "0")}/deep`);

/** Asks as the runtime does and answers each card a client can read with the button `press` picks. */
async function asked(
  spec: PluginHostDialogAsk,
  press: (buttons: readonly string[]) => string | null | undefined,
) {
  const broker = new AskBroker();
  const cards: Extract<ActivityEvent, { kind: "ask.requested" }>[] = [];
  const result = await askInFull(spec, (card) =>
    askDialog({
      broker,
      identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
      origin: { id: "o", origin: "runtime" },
      spec: card,
      sink: (event) => {
        if (event.kind !== "ask.requested") return;
        // A client that cannot read the question never shows it, and the wait would not end.
        const read = parseAskRequest(JSON.parse(JSON.stringify(event)));
        if (read === undefined) throw new Error("the client drops this question");
        cards.push(event);
        const label = press(event.options.map((option) => option.label));
        queueMicrotask(() =>
          broker.answer(event.askId, label ? { selected: [label], text: "" } : null),
        );
      },
    }),
  );
  return { result, cards };
}

const confirm = (message: string): PluginHostDialogAsk => ({
  kind: "dialog.ask",
  dialog: "confirm",
  title: "Share these?",
  message,
  confirmLabel: "Share",
  declineLabel: "Keep",
});

it("asks a question that fits on one card, as it is", async () => {
  const { result, cards } = await asked(confirm("one folder"), ([yes]) => yes);
  expect(cards.map((card) => card.question)).toEqual(["Share these?\none folder"]);
  expect(result).toMatchObject({ confirmed: true });
});

it.each([
  ["lines", names.join("\n")],
  ["a comma list", names.join(", ")],
  ["one long word", names.join("")],
])("shows all of a long question before the card that asks: %s", async (_, message) => {
  const { result, cards } = await asked(confirm(message), ([yes]) => yes);
  expect(result).toMatchObject({ outcome: "answered", confirmed: true });
  const words = cards.map((card) => card.question.replace(/\n\(part \d+ of \d+\)$/u, "")).join("");
  expect(words.replaceAll("\n", "")).toBe(`Share these?${message}`.replaceAll("\n", ""));
  // Only the last card can say yes.
  const offers = cards.map((card) => card.options.map((option) => option.label));
  expect(offers.pop()).toEqual(["Share", "Keep"]);
  expect(offers.length).toBeGreaterThan(0);
  expect([...new Set(offers.map((labels) => labels.join("|")))]).toEqual(["Show the rest|Keep"]);
});

it.each([
  ["refused", "Keep", "refused"],
  ["dismissed", null, expect.objectContaining({ outcome: "skipped" })],
])("ends at once when an early card is %s", async (_, label, ends) => {
  const { result, cards } = await asked(confirm(names.join("\n")), () => label);
  expect(cards).toHaveLength(1);
  expect(result).toEqual(ends);
});

it("never cuts through a character of two units", async () => {
  const { cards } = await asked(confirm("\u{1F600}".repeat(1200)), ([yes]) => yes);
  expect(cards.length).toBeGreaterThan(1);
  for (const card of cards) expect(card.question).not.toMatch(/\p{Cs}/u);
});
