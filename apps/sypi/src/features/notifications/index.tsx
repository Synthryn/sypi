import { createElement } from "react";
import { detectEnvironment } from "sytui";
import { isRemote } from "../environment/host.ts";
import type { Feature } from "../feature.ts";
import { TerminalBridge, type TerminalLink } from "./bridge.tsx";
import { nativeChannel, ntfyChannel, terminalChannel } from "./channels.ts";
import { createMux } from "../multiplexers/service.ts";
import { announceNotice } from "./observers.ts";
import { createNotifier, type Channels } from "./notifier.ts";
import { watchEvents } from "./watch.ts";

/**
 * Notifications for a finished run, an approval request, a subscription pausing or resuming and
 * errors, through the terminal (OSC), the operating system (local only) and ntfy. Each event and
 * channel is a setting; over SSH the desktop channel stays off.
 */
export const notificationsFeature: Feature = {
  id: "notifications",
  install({ slots, client, app, config }) {
    const link: TerminalLink = { notify: undefined, environment: undefined };
    const channels: Channels = {
      terminal: terminalChannel(() => link.notify),
      native: nativeChannel(),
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
      render: (() => createElement(TerminalBridge, { link })) as never,
    });
    const stop = watchEvents({
      client,
      app,
      config,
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
