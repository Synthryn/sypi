import type { ReactElement } from "react";
import type { ViewDelivery } from "../../runtime/plugin-views.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { PluginViewsModel } from "./model.ts";
import { PortableView } from "./nodes.tsx";
import { isDocked, newestPerView } from "./text.ts";

/** The live views of the packages the person docked: what a sidebar shows beside the conversation. */
export function dockedOf(
  model: PluginViewsModel,
  deliveries: readonly ViewDelivery[],
  ids: string,
): readonly ViewDelivery[] {
  return newestPerView(deliveries).filter(
    (delivery) => !model.isHistory(delivery) && isDocked(ids, delivery),
  );
}

/** Docked package panels in a sidebar: the same live controls as above the composer, always on screen. */
export function DockedViews({
  model,
  client,
}: {
  readonly model: PluginViewsModel;
  readonly client: ClientStore;
}): ReactElement {
  const { config } = useEnvironment();
  const deliveries = useStore(model.state, (s) => s.deliveries);
  return (
    <div className="flex flex-col">
      {dockedOf(model, deliveries, config.pluginViews.dockedPanels).map((delivery) => (
        <PortableView
          // One place per view, whatever its revision: a pick republishes it and must not drop the keyboard.
          key={
            delivery.delivery.kind === "notification"
              ? delivery.deliveryId
              : `${delivery.delivery.view.scope.pluginId}/${delivery.delivery.view.scope.viewId}`
          }
          model={model}
          delivery={delivery}
          client={client}
          docked
        />
      ))}
    </div>
  );
}
