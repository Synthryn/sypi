import { clip, type PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { PluginObserverInput } from "@synthryn/sypi/sdk/hooks";
import type { Host } from "./host.ts";
import { WORDS_VIEW } from "./declarations.ts";
import { ghostDelivery } from "./ghost.ts";
import { Publisher, type Registration } from "./publisher.ts";
import { settingsOf, type Settings } from "./settings.ts";
import { WordStore } from "./store.ts";

const MODEL_MS = 20_000;
const CONTEXT_CHARS = 2000;
const NONE = "NONE";

const prompt = (user: string, assistant: string, max: number) =>
  `Predict what the user will most likely type next in this conversation. Answer with only that message, at most ${max} characters, in the user's voice, with no quotes or explanation. If nothing is clearly likely, answer ${NONE}.\n\n` +
  `User's last message:\n${user}\n\nAssistant's last reply:\n${assistant}`;

/** One line, no surrounding quotes, cut to `max`; empty when the model had no real guess. */
export function tidy(reply: string, max: number): string {
  const line = reply.trim().split("\n")[0]?.trim() ?? "";
  const bare = line.replace(/^["'`]+|["'`]+$/gu, "").trim();
  return bare === "" || bare.toUpperCase() === NONE ? "" : clip(bare, max);
}

interface Last {
  user: string;
  assistant: string;
}

/**
 * Guesses the person's next message after a run settles. Only the text of the last user message
 * and last reply of that session is sent, only while the setting is on, and the guess is offered as ghost
 * text in the empty message box (asked of the `fast` model role, the cheap one the person chose).
 */
export class Suggest {
  private readonly last = new Map<string, Last>();
  private readonly publisher: Publisher;
  private readonly store: WordStore;
  /** What each session's box was last offered as vocabulary, so an unchanged one is not published again. */
  private readonly offered = new Map<string, string>();
  /** Learning is serial: each prompt is added to the index the last one saved. */
  private learning: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly host: Host,
    private readonly registration: Registration,
    private readonly wordsRegistration: Registration,
    private readonly configuration: (occurrenceId: string) => Promise<unknown>,
  ) {
    this.publisher = new Publisher(host);
    this.store = new WordStore(host);
  }

  /**
   * Word completion: learns a submitted prompt, then offers the vocabulary (the shortest prefix, then
   * the words, best first) for the client to complete the word being typed. No model is asked.
   * Turning it off withdraws what was offered.
   */
  private async vocabulary(
    occ: string,
    scope: PluginHostScope,
    settings: Settings,
    learn?: string,
  ): Promise<void> {
    const session = scope.sessionId;
    let text = "";
    if (settings.wordCompletion) {
      const run = this.learning.then(async () => {
        const words = await this.store.load(occ, settings.wordHistory);
        if (learn !== undefined && words.learn(learn)) await this.store.save(occ);
        const published = words.published();
        return published === "" ? "" : `${settings.wordPrefix} ${published}`;
      });
      this.learning = run.catch(() => undefined);
      text = await run;
    }
    if ((this.offered.get(session) ?? "") === text) return;
    await this.publisher.publish(
      occ,
      scope,
      this.wordsRegistration,
      ghostDelivery(this.host.instance, scope, text, WORDS_VIEW),
    );
    this.offered.set(session, text);
  }

  private show(occ: string, scope: PluginHostScope, suggestion: string) {
    return this.publisher.publish(
      occ,
      scope,
      this.registration,
      ghostDelivery(this.host.instance, scope, suggestion),
    );
  }

  async observe(occ: string, event: PluginObserverInput): Promise<void> {
    if (event.context.kind !== "operation") return;
    const { scope } = event.context;
    const session = scope.sessionId;
    if (event.phase === "message.committed") {
      const message = event.message;
      if (!message) return;
      const kept = this.last.get(session) ?? { user: "", assistant: "" };
      kept[message.role] = clip(message.text, CONTEXT_CHARS);
      this.last.set(session, kept);
      if (message.role === "user")
        await this.vocabulary(occ, scope, settingsOf(await this.configuration(occ)), message.text);
      return;
    }
    const settings = settingsOf(await this.configuration(occ));
    if (event.phase === "run.started" || event.phase === "run.settled")
      await this.vocabulary(occ, scope, settings);
    if (event.phase === "run.started") {
      if (settings.enabled) await this.show(occ, scope, "");
      return;
    }
    if (event.phase !== "run.settled" || event.outcome !== "completed" || !settings.enabled) return;
    const last = this.last.get(session);
    if (!last || last.assistant === "") return;
    const answer = await this.host.effect(
      occ,
      {
        kind: "model.background",
        text: prompt(last.user, last.assistant, settings.maxChars),
        role: "fast",
        maxOutputTokens: Math.ceil(settings.maxChars / 2),
      },
      MODEL_MS,
    );
    if (answer.status !== "completed")
      throw new Error(
        `model.background ${answer.status}${answer.reason ? ` (${answer.reason})` : ""}`,
      );
    const value = answer.value;
    const reply =
      value !== null &&
      typeof value === "object" &&
      "text" in value &&
      typeof value["text"] === "string"
        ? value["text"]
        : "";
    await this.show(occ, scope, tidy(reply, settings.maxChars));
  }
}
