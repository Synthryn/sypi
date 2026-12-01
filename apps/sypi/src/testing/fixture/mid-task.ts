import { SETTING_CHANGE_CHOICES } from "../../../../../packages/protocol/src/event-contract.ts";
import type { FixtureScript } from "./runtime.ts";

const PROGRESS =
  "Found it: two tests share a **fixture** that leaks state between them.\n\n- fixing the first now\n- the second needs a `reset()` call before it runs";

/** The agent posts a progress reply with `write @reply` and keeps going. */
const reply: FixtureScript = {
  async run(turn) {
    turn.begin("Make the failing tests pass.");
    await turn.say("assistant-1", "assistant", "Reading the failing tests first.");
    await turn.tool(
      "tool-reply-1",
      "write",
      JSON.stringify({ path: "@reply", content: PROGRESS }),
      ["posted 143 bytes to the user; your turn continues"],
    );
    await turn.say("assistant-2", "assistant", "Both tests pass now; nothing else changed.");
  },
};

/** The agent proposes a settings change and waits for the person's approval card. */
const setting: FixtureScript = {
  async run(turn) {
    turn.begin("Make your questions answer themselves sooner.");
    await turn.say(
      "assistant-1",
      "assistant",
      "That is the question timeout; I need your approval.",
    );
    await turn.asks.ask("setting-1", {
      mode: "single",
      question: "Change the setting ask.timeoutSeconds to 30?",
      options: [
        { label: SETTING_CHANGE_CHOICES.decline, description: null },
        {
          label: SETTING_CHANGE_CHOICES.session,
          description: "Back to normal when this session ends.",
        },
        { label: SETTING_CHANGE_CHOICES.save, description: "Kept in your settings file." },
      ],
      recommended: [SETTING_CHANGE_CHOICES.decline],
      timeoutMs: 600_000,
      change: { key: "ask.timeoutSeconds", value: "30" },
    });
  },
};

export const midTask = { reply, "setting-change": setting } as const;
