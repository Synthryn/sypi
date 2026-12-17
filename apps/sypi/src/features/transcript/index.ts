import { createElement } from "react";
import type { KeyPresetsConfig } from "../../config/domains/key-presets.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import { SCROLL_ACTIONS } from "../../actions/preset-meta.ts";
import type { SlotRegistry } from "../../slots/registry.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import { WelcomeCard, type HomeProps } from "./empty.tsx";
import { InlineTranscript } from "./inline.tsx";
import { declareZenMessages } from "./zen.tsx";
import { ZenWelcome } from "./zen-welcome.tsx";
import { CliWelcome } from "./cli-welcome.tsx";
import { assistantMessage, userMessage } from "./message.tsx";
import { thinkingBlock } from "./thinking.tsx";
import { createHistoryPaging } from "./paging.ts";
import { JUMP_ACTION, Transcript, type TailControl } from "./transcript.tsx";
import { createTurnMeta, type TurnMetas } from "./turn-meta.ts";

/** The message surfaces drawn over one client; the Settings preview declares them over its sample. */
export function declareMessages(
  slots: SlotRegistry,
  client: ClientStore,
  metas: Store<TurnMetas>,
): void {
  slots.declare("message.user", userMessage(client, metas));
  slots.declare("message.assistant", assistantMessage(client, metas));
  slots.declare("message.thinking", thinkingBlock(client, metas));
  declareZenMessages(slots, client, metas);
}
/** Declared by the transcript; the palette's message results run it with a message id. */
export const REVEAL_ACTION = "transcript.reveal";
export const OLDER_ACTION = "transcript.older";
export const PREVIOUS_TURN_ACTION = "transcript.previousTurn";
export const NEXT_TURN_ACTION = "transcript.nextTurn";

/**
 * The conversation: chat-bubble messages in a virtualized, follow-tail feed. With a history
 * source, scrolling to the top loads older saved messages and `transcript.older` loads one on demand.
 */
export function createTranscriptFeature(
  deps: {
    /** The runtime's saved history (older pages) and receipts (a finished reply's token count). */
    readonly runtime?: () => Pick<RuntimeControl, "history" | "savedRequests">;
  } = {},
): Feature {
  return {
    id: "transcript",
    install({ slots, client, app, actions, config }) {
      const control: TailControl = {
        jump: () => undefined,
        reveal: () => undefined,
        turn: () => undefined,
        scroll: () => undefined,
        top: () => undefined,
      };
      const turns = createTurnMeta({
        client,
        app,
        receipt: () => {
          const saved = deps.runtime?.().savedRequests;
          return saved === undefined ? undefined : (id) => saved.receipt(id);
        },
        requests: () => {
          const saved = deps.runtime?.().savedRequests;
          return saved === undefined ? undefined : (cursor) => saved.page(cursor);
        },
      });
      const paging = createHistoryPaging({
        client,
        control: () => deps.runtime?.().history,
        config: () => config.get().history,
      });
      slots.declare("transcript", () =>
        createElement(Transcript, { client, app, actions, control, paging }),
      );
      slots.declare(
        "transcript",
        () => createElement(InlineTranscript, { client, app, actions }),
        "zen",
      );
      slots.declare("home", (props: HomeProps) => createElement(WelcomeCard, props));
      slots.declare(
        "transcript",
        () => createElement(InlineTranscript, { client, app, actions, wide: true }),
        "minimal",
      );
      slots.declare("home", (props: HomeProps) => createElement(ZenWelcome, props), "zen");
      slots.declare("home", (props: HomeProps) => createElement(CliWelcome, props), "minimal");
      declareMessages(slots, client, turns.store);
      /** The scroll steps, sized by the live key settings so a change applies without a restart. */
      const scrollActions = () => {
        const size = (): ScrollSize => config.get().keyPresets;
        const steps: readonly [string, string, (s: ScrollSize) => [number, "row" | "viewport"]][] =
          [
            [SCROLL_ACTIONS.lineUp, "Scroll up", (s) => [-s.scrollLines, "row"]],
            [SCROLL_ACTIONS.lineDown, "Scroll down", (s) => [s.scrollLines, "row"]],
            [
              SCROLL_ACTIONS.halfPageUp,
              "Scroll up half a page",
              (s) => [-s.halfPagePercent / 100, "viewport"],
            ],
            [
              SCROLL_ACTIONS.halfPageDown,
              "Scroll down half a page",
              (s) => [s.halfPagePercent / 100, "viewport"],
            ],
            [SCROLL_ACTIONS.pageUp, "Scroll up a page", (s) => [-s.pagePercent / 100, "viewport"]],
            [
              SCROLL_ACTIONS.pageDown,
              "Scroll down a page",
              (s) => [s.pagePercent / 100, "viewport"],
            ],
          ];
        return [
          ...steps.map(([id, title, by]) =>
            actions.provide({
              id,
              title,
              palette: false,
              run: () => control.scroll(...by(size())),
            }),
          ),
          actions.provide({
            id: SCROLL_ACTIONS.top,
            palette: false,
            run: () => control.top(),
          }),
        ];
      };
      const undo = [
        actions.provide({
          id: JUMP_ACTION,
          keys: ["ctrl+end"],
          run: () => control.jump(),
        }),
        actions.provide({
          id: OLDER_ACTION,
          title: "Load older history",
          slash: ["older"],
          run: () => paging.older(),
        }),
        actions.provide({
          id: REVEAL_ACTION,
          title: "Show message",
          palette: false,
          run: (id) => {
            if (id !== undefined) control.reveal(id);
          },
        }),
        actions.provide({
          id: PREVIOUS_TURN_ACTION,
          run: () => control.turn(-1),
        }),
        actions.provide({
          id: NEXT_TURN_ACTION,
          run: () => control.turn(1),
        }),
        ...scrollActions(),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        paging.dispose();
        turns.dispose();
      };
    },
  };
}

type ScrollSize = Pick<KeyPresetsConfig, "scrollLines" | "halfPagePercent" | "pagePercent">;

export const transcriptFeature: Feature = createTranscriptFeature();
