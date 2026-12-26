import { createElement } from "react";
import type { QueueSource } from "../../runtime/queue.ts";
import type { Feature } from "../feature.ts";
import {
  createQueueControl,
  QUEUE_CONTINUE,
  sessionQueue,
  STOP_CONTINUE,
  type QueueControl,
} from "./model.ts";
import { QueuePanel } from "./view.tsx";

/**
 * The message queue: what waits behind the running message, with targeted removal, the pause a
 * stop leaves behind, and stop-and-continue (the key `run.stopContinue` declares). Built per
 * client because it needs the runtime's source.
 */
export function queueFeature(deps: { readonly source: QueueSource }): {
  readonly feature: Feature;
  readonly control: QueueControl;
} {
  const control = createQueueControl(deps.source);
  const feature: Feature = {
    id: "queue",
    install: ({ slots, actions, client, app }) => {
      control.bind(client);
      const scoped = sessionQueue(deps.source, client);
      const count = (): void => {
        const waiting = scoped.view.get().rows.filter((row) => row.state === "queued").length;
        app.set((state) =>
          state.queuedPrompts === waiting ? state : { ...state, queuedPrompts: waiting },
        );
      };
      count();
      const stopCounting = scoped.view.subscribe(count);
      const panel = slots.register({
        slot: "stop",
        owner: "queue",
        op: { kind: "add", placement: "before" },
        render: () => createElement(QueuePanel, { view: scoped.view, control }),
      });
      const undo = [
        actions.provide({
          id: STOP_CONTINUE,
          run: () => control.stopContinue(),
        }),
        actions.provide({
          id: QUEUE_CONTINUE,
          title: "Resume the paused queue",
          slash: ["continue-queue"],
          run: () => control.continue(scoped.view.get().session),
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        stopCounting();
        scoped.dispose();
        if (panel.ok) panel.registration.dispose();
      };
    },
  };
  return { feature, control };
}
