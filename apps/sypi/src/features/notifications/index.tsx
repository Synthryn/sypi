import { createElement } from "react";
import { detectEnvironment } from "@synthryn/sytui";
import { isRemote } from "../environment/host.ts";
import type { Feature } from "../feature.ts";
import type { SegmentRender } from "../statusline/segments.ts";
import type { QueueOutside } from "../../runtime/queue.ts";
import type { Store } from "../../state/create-store.ts";
import { TerminalBridge, type TerminalLink } from "./bridge.tsx";
import { bellChannel, nativeChannel, ntfyChannel, terminalChannel } from "./channels.ts";
import { ttyWriter } from "../terminal-status/osc.ts";
import { createMux } from "../multiplexers/service.ts";
import { announceNotice } from "./observers.ts";
import { createNotifier, type Channels } from "./notifier.ts";
import { watchEvents } from "./watch.ts";

const notifySegment: SegmentRender = ({ config }) => {
  const on = config.notifications.enabled;
  return { text: `notify ${on ? "on" : "off"}`, tone: on ? "success" : "neutral" };
};

/**
 * Notifications for a finished run, an approval request, a subscription pausing or resuming and
 * errors, through the terminal (OSC), the operating system (local only) and ntfy. Each event and
 * channel is a setting; over SSH the desktop channel stays off. `outside` adds the runs this window
 * sent that end in sessions it does not show.
 */
export function createNotificationsFeature(
  deps: { readonly outside?: Store<QueueOutside> } = {},
): Feature {
  return {
    id: "notifications",
    install({ slots, client, app, config }) {
      const link: TerminalLink = { notify: undefined, environment: undefined };
      const channels: Channels = {
        terminal: terminalChannel(() => link.notify),
        native: nativeChannel(),
        // A bell is no OSC string, and one byte cannot split a frame: it needs no queue.
        bell: bellChannel(ttyWriter()),
        ntfy: ntfyChannel({
          settings: () => config.get().notifications.ntfy,
          env: () => process.env,
        }),
      };
      const mux = createMux({ config });
      const send = createNotifier({
        config,
        channels,
        multiplexer: async (notice) => {
          const mode = config.get().environment.multiplexers.notices;
          if (mux.route(mode).kind === "native") await mux.notify(notice.title, notice.body);
        },
        remote: () => isRemote(link.environment ?? detectEnvironment()),
      });
      const bridge = slots.register({
        slot: "stop",
        owner: "notifications",
        op: { kind: "add", placement: "before" },
        render: () => createElement(TerminalBridge, { link }),
      });
      // The minimal status row's `notify on`; Full has no such segment.
      slots.declare("statusline.segment.notify", notifySegment, "minimal");
      const stop = watchEvents({
        client,
        app,
        config,
        ...(deps.outside === undefined ? {} : { outside: deps.outside }),
        send: (notice) => {
          announceNotice(app, notice);
          void send(notice);
        },
      });
      return () => {
        stop();
        if (bridge.ok) bridge.registration.dispose();
      };
    },
  };
}

export const notificationsFeature: Feature = createNotificationsFeature();
