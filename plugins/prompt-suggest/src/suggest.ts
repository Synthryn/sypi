import { clip, type PluginHostScope } from "sypi/sdk/host";
import type { PluginObserverInput } from "sypi/sdk/hooks";
import type { Host } from "./host.ts";
import { ghostDelivery } from "./ghost.ts";
import { Publisher, type Registration } from "./publisher.ts";
import { settingsOf } from "./settings.ts";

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
  constructor(
    private readonly host: Host,
    private readonly registration: Registration,
    private readonly configuration: (occurrenceId: string) => Promise<unknown>,
  ) {
    this.publisher = new Publisher(host);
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
      return;
    }
    const settings = settingsOf(await this.configuration(occ));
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
