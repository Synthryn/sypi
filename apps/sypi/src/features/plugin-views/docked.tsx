import type { ReactElement } from "react";
import type { ViewDelivery } from "../../runtime/plugin-views.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useRenderContext } from "@synthryn/sytui";
import { panelRows } from "../../shell/shell-classes.ts";
import { MoreBelow, useMoreBelow } from "../../ui/more-below.tsx";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { PluginViewsModel } from "./model.ts";
import { PortableView } from "./nodes.tsx";
import { isDocked, keyOf, newestPerView } from "./text.ts";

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
  const { columns, rows } = useRenderContext().viewport;
  const more = useMoreBelow();
  // The sidebar never outgrows the window's share: past it the panels scroll, with a cue below. It has a
  // column to itself and no composer to make room for, so it always takes the larger focused share.
  const max = panelRows(config.pluginViews, rows, columns < config.responsive.narrowColumns, true);
  return (
    <div className="flex flex-col min-h-0">
      <div {...more.track} className={`flex flex-col min-h-0 overflow-y-auto max-h-[${max}rem]`}>
        {dockedOf(model, deliveries, config.pluginViews.dockedPanels).map((delivery) => (
          <PortableView
            // One place per view, whatever its revision: a pick republishes it and must not drop the keyboard.
            key={keyOf(delivery)}
            model={model}
            delivery={delivery}
            client={client}
            docked
          />
        ))}
      </div>
      <MoreBelow below={more.below} scroller={more.scroller} />
    </div>
  );
}
