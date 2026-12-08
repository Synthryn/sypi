import type { ActionRegistry } from "../../actions/registry.ts";
import { annotate, canAnnotate } from "../annotate/index.tsx";
import type { ClientStore } from "../../state/client-store.ts";
import { selectMessage } from "../../state/selectors.ts";
import { excerpt } from "../fork/model.ts";
import { appendToDraft, quoted, replaceDraft } from "./draft.ts";
import type { Pins } from "./pins.ts";
import type { MenuEntry, TargetRef } from "./registry.ts";
import { messageMarkdown, plainText } from "./text.ts";

/** A message (or the messages of one bubble, leader first) as a menu target. */
export interface MessageTarget {
  readonly ids: readonly string[];
}

export interface MessageDeps {
  readonly client: ClientStore;
  readonly actions: ActionRegistry;
  readonly pins: Pins;
}

type Entry = MenuEntry<MessageTarget>;
const markdownOf = (client: ClientStore, target: TargetRef<MessageTarget>): string =>
  messageMarkdown(client.get(), target.payload.ids);

/** The ids the runtime names as messages: the ones a fork can end at. */
const forkable = (id: string): boolean => id.startsWith("user-") || id.startsWith("assistant-");

/** The request a message stands for: its own text for a user message, else the one it answers. */
export function requestOf(client: ClientStore, id: string): string {
  const state = client.get();
  const message = selectMessage(state, id);
  if (message === undefined) return "";
  const ids = state.entities.sessions[message.sessionId]?.messageIds ?? [];
  const upTo = ids.slice(0, ids.indexOf(id) + 1);
  const asked = upTo.findLast((candidate) => selectMessage(state, candidate)?.role === "user");
  return asked === undefined ? "" : messageMarkdown(state, [asked]);
}

const lead = (target: TargetRef<MessageTarget>): string => target.payload.ids[0] ?? "";

export function messageEntries({ client, actions, pins }: MessageDeps): readonly Entry[] {
  const role = (target: TargetRef<MessageTarget>) =>
    selectMessage(client.get(), lead(target))?.role;
  const session = (target: TargetRef<MessageTarget>): string =>
    selectMessage(client.get(), lead(target))?.sessionId ?? "";
  const hasText = (target: TargetRef<MessageTarget>): boolean => markdownOf(client, target) !== "";
  return [
    {
      id: "message.copyText",
      target: "message",
      icon: "copy",
      order: 0,
      label: (_, { config }) => config.contextMenu.messageCopyText,
      when: hasText,
      run: (target, { copy }) => copy(plainText(markdownOf(client, target))),
    },
    {
      id: "message.copyMarkdown",
      target: "message",
      icon: "markdown",
      order: 1,
      label: (_, { config }) => config.contextMenu.messageCopyMarkdown,
      when: hasText,
      run: (target, { copy }) => copy(markdownOf(client, target)),
    },
    {
      id: "message.quote",
      target: "message",
      icon: "quote",
      order: 2,
      group: "compose",
      label: (_, { config }) => config.contextMenu.messageQuote,
      when: hasText,
      run: (target, { config }) =>
        appendToDraft(
          client,
          actions,
          quoted(markdownOf(client, target), config.contextMenu.quotePrefix),
        ),
    },
    {
      id: "message.annotate",
      target: "message",
      icon: "edit",
      order: 2.5,
      group: "compose",
      label: (_, { config }) => (config.annotate.enabled ? config.annotate.label : ""),
      when: (target) => hasText(target) && canAnnotate(actions),
      async run(target) {
        const lines = markdownOf(client, target).split("\n");
        const result = await annotate(actions, {
          where: `message ${lead(target)}`,
          lines,
          numbers: lines.map((_, index) => index + 1),
        });
        if (!result.ok) throw new Error(result.reason);
      },
    },
    {
      id: "message.edit",
      target: "message",
      icon: "edit",
      order: 3,
      group: "compose",
      label: (_, { config }) => config.contextMenu.messageEdit,
      when: (target) => role(target) === "user" && hasText(target),
      run: (target) => replaceDraft(client, actions, markdownOf(client, target)),
    },
    {
      id: "message.retry",
      target: "message",
      icon: "refresh",
      order: 4,
      group: "session",
      label: (_, { config }) => config.contextMenu.messageRetry,
      when: (target) =>
        requestOf(client, lead(target)) !== "" && actions.get("session.send") !== undefined,
      async run(target) {
        const result = await actions.run("session.send", requestOf(client, lead(target)));
        if (!result.ok) throw new Error(result.reason);
      },
    },
    {
      id: "message.fork",
      target: "message",
      icon: "branch",
      order: 5,
      group: "session",
      label: (_, { config }) => config.contextMenu.messageFork,
      when: (target) =>
        target.payload.ids.some(forkable) &&
        selectMessage(client.get(), lead(target))?.failure === undefined &&
        actions.get("session.fork") !== undefined,
      // The fork action says itself why it could not fork.
      run: async (target) =>
        void (await actions.run("session.fork", target.payload.ids.findLast(forkable))),
    },
    {
      id: "message.pin",
      target: "message",
      icon: "pin",
      order: 6,
      group: "session",
      label: (target, { config }) =>
        pins.has(session(target), lead(target))
          ? config.contextMenu.messageUnpin
          : config.contextMenu.messagePin,
      when: (target) => session(target) !== "" && hasText(target),
      run(target, { config }) {
        const text = config.contextMenu.pinnedNotice;
        const pin = {
          id: lead(target),
          role: role(target) === "user" ? ("user" as const) : ("assistant" as const),
          text: excerpt(markdownOf(client, target), config.fork.excerptChars),
        };
        if (pins.toggle(session(target), pin) && text !== "" && actions.get("toast.show")) {
          void actions.run("toast.show", text);
        }
      },
    },
  ];
}
