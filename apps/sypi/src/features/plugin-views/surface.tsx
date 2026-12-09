import { Fragment, useState, type ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { HistoryToggle } from "./history-toggle.tsx";
import type { PluginViewsModel } from "./model.ts";
import { PortableView } from "./nodes.tsx";
import { ScrollBox } from "./scroll-box.tsx";
import { isDocked, keyOf, newestPerView } from "./text.ts";

/**
 * Every view and notice the installed packages publish for the session. What a package published
 * before this run began is one collapsed line until the person opens it, and is left out of the
 * home screen.
 */
export function ViewsSurface({
  model,
  client,
  hidden,
  home,
  focused,
  sheet,
  onFocusChange,
}: {
  readonly model: PluginViewsModel;
  readonly client: ClientStore;
  /** A full-screen page has replaced the conversation: it keeps the screen. */
  readonly hidden: boolean;
  /** The conversation is empty: the home screen shows live panels, not what an earlier run left. */
  readonly home: boolean;
  /** The keyboard is in the panels, which gives them the larger share of the window. */
  readonly focused: boolean;
  /** Minimal: the panels fill the screen instead of sharing it with the conversation. */
  readonly sheet: boolean;
  readonly onFocusChange: (focused: boolean) => void;
}): ReactElement | null {
  const { config } = useEnvironment();
  const deliveries = useStore(model.state, (s) => s.deliveries);
  const [opened, setOpened] = useState<readonly string[]>([]);
  const closed = useStore(model.state, (s) => s.dismissed);
  const close = (id: string): void => {
    model.dismiss(id);
    onFocusChange(false);
  };
  if (hidden || !config.pluginViews.show) return null;
  const shown = newestPerView(deliveries).filter(
    (delivery) =>
      !closed.includes(delivery.deliveryId) &&
      (model.isHistory(delivery) ? !home : !isDocked(config.pluginViews.dockedPanels, delivery)),
  );
  if (shown.length === 0) return null;
  return (
    <ScrollBox focused={focused} sheet={sheet} home={home} onFocusChange={onFocusChange}>
      {shown.map((delivery) => {
        const packageId =
          delivery.delivery.kind === "notification"
            ? delivery.delivery.key.packageId
            : delivery.delivery.view.scope.pluginId;
        const history = model.isHistory(delivery);
        const open = opened.includes(delivery.deliveryId);
        return (
          <Fragment key={keyOf(delivery)}>
            {history && (
              <HistoryToggle
                packageId={packageId}
                open={open}
                onToggle={() =>
                  setOpened((now) =>
                    now.includes(delivery.deliveryId)
                      ? now.filter((item) => item !== delivery.deliveryId)
                      : [...now, delivery.deliveryId],
                  )
                }
              />
            )}
            {(!history || open) && (
              // Escape from any control inside closes the panel that holds it, like its close button.
              <div
                className="flex flex-col"
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || event.modifiers.length !== 0) return;
                  event.preventDefault();
                  event.stopPropagation();
                  close(delivery.deliveryId);
                }}
              >
                <PortableView
                  model={model}
                  delivery={delivery}
                  client={client}
                  onClose={() => close(delivery.deliveryId)}
                />
              </div>
            )}
          </Fragment>
        );
      })}
    </ScrollBox>
  );
}
