import { describe, expect, it } from "vitest";
import { MAX_ACTIVITY_TEXT } from "../../../../packages/protocol/src/event-contract.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type {
  PluginHostDialogAsk,
  PluginHostDialogValue,
} from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { createMcpClientHandlers } from "../../../../packages/runtime/src/mcp/client-handlers.ts";
import { DEFAULT_MCP_CLIENT_POLICY } from "../../../../packages/runtime/src/mcp/client-policy.ts";

const signal = new AbortController().signal;
/** More than one card holds. */
const LONG = Array.from({ length: 600 }, (_, at) => `word${at}`).join(" ");

const pressed = (label: string, yes: boolean): PluginHostDialogValue => ({
  outcome: "answered",
  selected: [label],
  text: "",
  confirmed: yes,
});
const unanswered = (outcome: "skipped" | "timed-out"): PluginHostDialogValue => ({
  outcome,
  selected: [],
  text: null,
  confirmed: false,
});

/** A server whose questions are answered by `early` on each part before the last, and accepted otherwise. */
function asking(early: (part: PluginHostDialogAsk) => PluginHostDialogValue) {
  const cards: PluginHostDialogAsk[] = [];
  const remembered = new Map<string, boolean>();
  const client = createMcpClientHandlers(
    "p",
    { id: "srv", name: "Docs", transport: { kind: "stdio", command: "/bin/docs", argv: [] } },
    {
      policy: () => ({ ...DEFAULT_MCP_CLIENT_POLICY, roots: "ask" }),
      folders: () => Promise.resolve([`/work/${LONG}`]),
      dialog: async (_, card) => {
        cards.push(card);
        if (card.confirmLabel === "Show the rest") return early(card);
        if (card.dialog === "input") return { outcome: "answered", selected: [], text: "typed" };
        return pressed(card.confirmLabel ?? card.options?.[0]?.label ?? "", true);
      },
      rootsConsent: remembered,
    },
  );
  return { client, cards, remembered };
}

const showRest = (): PluginHostDialogValue => pressed("Show the rest", true);
const refuse = (card: PluginHostDialogAsk): PluginHostDialogValue =>
  pressed(card.declineLabel ?? "", false);

const form = (field: ControlObject): ControlObject => ({
  message: "Setup",
  requestedSchema: { type: "object", properties: { answer: { ...field, default: LONG } } },
});

describe.each([
  ["text", { type: "string" }, "typed"],
  ["yes or no", { type: "boolean" }, true],
  ["choice", { type: "string", enum: ["one", "two"] }, "one"],
] as const)("a %s field over several cards", (_, field, answer) => {
  const params = form(field);

  it("is sent as answered on its last card", async () => {
    const { client, cards } = asking(showRest);
    expect(await client.handle("elicitation/create", params, signal)).toEqual({
      result: { action: "accept", content: { answer } },
    });
    expect(cards.length).toBeGreaterThan(2);
  });

  it("declines the whole form when an early card is refused", async () => {
    const { client, cards } = asking(refuse);
    expect(await client.handle("elicitation/create", params, signal)).toEqual({
      result: { action: "decline" },
    });
    // The form's own question and the part that was refused.
    expect(cards).toHaveLength(2);
  });

  it.each(["skipped", "timed-out"] as const)(
    "sends nothing when an early card is %s",
    async (outcome) => {
      const { client, cards } = asking(() => unanswered(outcome));
      expect(await client.handle("elicitation/create", params, signal)).toEqual({
        result: { action: "cancel" },
      });
      expect(cards).toHaveLength(2);
    },
  );
});

describe("hidden characters in a server's question", () => {
  const HIDDEN = "\u200B\u{E0041}";
  const WRITTEN = "\u27E8U+200B\u27E9\u27E8U+E0041\u27E9";
  const ask = async (field: ControlObject, message = "Setup") => {
    const { client, cards } = asking(showRest);
    const params = { message, requestedSchema: { type: "object", properties: { answer: field } } };
    const reply = await client.handle("elicitation/create", params, signal);
    return { reply, cards, drawn: cards.map((card) => JSON.stringify(card)).join("\n") };
  };

  it.each([
    ["text", { type: "string" }],
    ["yes or no", { type: "boolean" }],
    ["choice", { type: "string", enum: ["one", "two"] }],
  ])("are written out in all the words of a %s field", async (_, kind) => {
    const { drawn } = await ask(
      {
        ...kind,
        title: `title${HIDDEN}`,
        description: `about${HIDDEN}`,
        default: `default${HIDDEN}`,
      },
      `message${HIDDEN}`,
    );
    for (const word of ["message", "title", "about", "Default: default"])
      expect(drawn).toContain(`${word}${WRITTEN}`);
    expect(drawn).not.toMatch(/[\u200B\u{E0041}]/u);
  });

  it.each([
    ["its title", { oneOf: [{ const: `a${HIDDEN}`, title: `A${HIDDEN}` }, { const: "b" }] }, "A"],
    ["its value", { enum: [`a${HIDDEN}`, "b"] }, "a"],
    // Titles that read the same give way to the values.
    ["a repeated title", { enum: [`a${HIDDEN}`, "b"], enumNames: ["same", "same"] }, "a"],
  ])(
    "are written out in an option named by %s, and its value goes back as it was",
    async (...[, field, label]) => {
      const { reply, cards } = await ask(field);
      expect(cards.at(-1)?.options?.[0]?.label).toBe(`${label}${WRITTEN}`);
      expect(reply).toEqual({ result: { action: "accept", content: { answer: `a${HIDDEN}` } } });
    },
  );

  it("refuses options that would read the same", async () => {
    const { reply, cards } = await ask({ enum: [`a${HIDDEN}`, `a${WRITTEN}`] });
    expect(reply).toMatchObject({ error: { code: -32602 } });
    expect(cards).toEqual([]);
  });

  it("are never cut apart between two cards", async () => {
    const many = `x${HIDDEN}`.repeat(120);
    const { cards } = await ask({ type: "string", title: many, default: many }, many);
    expect(cards.length).toBeGreaterThan(3);
    const lines = cards.flatMap((card) => `${card.title}\n${card.message ?? ""}`.split("\n"));
    const torn = lines.filter((line) =>
      /[\u27E8\u27E9]/u.test(line.replace(/\u27E8U\+(?:200B|E0041)\u27E9/gu, "")),
    );
    expect(torn).toEqual([]);
  });
});

const words = (name: string, count: number) =>
  Array.from({ length: count }, (_, at) => `${name}${at}`).join(" ");
/** The words of all cards in the order they were shown, without the line that counts the parts. */
const read = (cards: readonly PluginHostDialogAsk[]) =>
  cards
    .map(({ title, message }) => (message ? `${title}\n${message}` : title))
    .map((text) => text.replace(/\n\(part \d+ of \d+\)$/u, ""))
    .join("");
const optionOf = (length: number): ControlObject => ({
  answer: { oneOf: [{ const: "a", title: "l".repeat(length) }, { const: "b" }] },
});

describe("a long question of a server", () => {
  const ask = async (message: string, properties: ControlObject) => {
    const { client, cards } = asking(showRest);
    const params = { message, requestedSchema: { type: "object", properties } };
    return { reply: await client.handle("elicitation/create", params, signal), cards };
  };
  const field = {
    type: "string",
    title: words("title", 150),
    description: words("about", 200),
    default: words("default", 150),
  };

  it("is shown with every word of its message, titles, descriptions and defaults", async () => {
    const message = words("message", 200);
    const { reply, cards } = await ask(message, { answer: field });
    expect(reply).toMatchObject({ result: { action: "accept" } });
    for (const text of [message, field.title, field.description, field.default])
      expect(read(cards)).toContain(text);
  });

  it.each([
    ["message", "m".repeat(17_000), { answer: { type: "string" } }],
    [
      "fields together",
      "Setup",
      Object.fromEntries(Array.from({ length: 16 }, (_, at) => [`field${at}`, field])),
    ],
    ["hidden characters, once written out", "\u200Bx".repeat(2000), { answer: { type: "string" } }],
  ])("is refused before any card when it is endless: its %s", async (_, message, properties) => {
    const { reply, cards } = await ask(message, properties);
    expect(reply).toMatchObject({
      error: { code: -32602, message: expect.stringContaining("16384") as string },
    });
    expect(cards).toEqual([]);
  });

  it("offers an option's whole label, and refuses one a client cannot show", async () => {
    const fits = await ask("Setup", optionOf(MAX_ACTIVITY_TEXT));
    expect(fits.cards.at(-1)?.options?.[0]?.label).toHaveLength(MAX_ACTIVITY_TEXT);
    expect(fits.reply).toEqual({ result: { action: "accept", content: { answer: "a" } } });
    const over = await ask("Setup", optionOf(MAX_ACTIVITY_TEXT + 1));
    expect(over.reply).toMatchObject({ error: { code: -32602 } });
    expect(over.cards).toEqual([]);
  });
});

describe("folders over several cards", () => {
  it("are kept from the server for good when an early card is refused", async () => {
    const { client, cards, remembered } = asking(refuse);
    expect(await client.handle("roots/list", undefined, signal)).toEqual({ result: { roots: [] } });
    expect(cards.map((card) => card.declineLabel)).toEqual(["Do not share"]);
    expect([...remembered.values()]).toEqual([false]);
  });

  it("are asked about again after an early card was dismissed", async () => {
    const { client, remembered } = asking(() => unanswered("skipped"));
    expect(await client.handle("roots/list", undefined, signal)).toEqual({ result: { roots: [] } });
    expect(remembered.size).toBe(0);
  });
});
