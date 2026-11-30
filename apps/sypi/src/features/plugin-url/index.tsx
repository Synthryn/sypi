import { createElement, useEffect } from "react";
import type { RuntimeControl } from "../../runtime/control.ts";
import { openLink } from "../context-menu/open.ts";
import type { Feature } from "../feature.ts";
import { showToast } from "../toasts/hub.ts";
import { useCopy } from "../tool-cards/copy.ts";
import { remoteTerminal } from "./remote.ts";

/** Hands the terminal's clipboard writer, which only a drawn component can reach, to `show`. */
function CopyBridge({ sink }: { readonly sink: { current: (text: string) => void } }): null {
  const copy = useCopy();
  useEffect(() => {
    sink.current = copy;
  });
  return null;
}

/**
 * A package's Open button for an address whose origin the person already approved: a local session
 * hands it to the system browser; over SSH (or when the browser cannot start) the address is shown
 * in a toast and copied to the terminal's clipboard.
 */
export function pluginUrlFeature(deps: {
  readonly control: Pick<RuntimeControl, "onPluginOpenUrl">;
  /** Test seams: the opener and the remote check. */
  readonly open?: (url: string) => Promise<void>;
  readonly remote?: () => boolean;
}): Feature {
  return {
    id: "plugin-url",
    install({ slots, app }) {
      const sink = { current: (_text: string): void => undefined };
      const registration = slots.register({
        slot: "toasts",
        owner: "plugin-url",
        op: { kind: "add" },
        render: () => createElement(CopyBridge, { sink }),
      });
      const show = (url: string): void => {
        sink.current(url);
        showToast(app, { tone: "info", title: "Open in your browser", text: url });
      };
      const stop = deps.control.onPluginOpenUrl?.((url) => {
        if (deps.remote?.() ?? remoteTerminal()) return show(url);
        (deps.open ?? openLink)(url).catch(() => show(url));
      });
      return () => {
        stop?.();
        if (registration.ok) registration.registration.dispose();
      };
    },
  };
}
