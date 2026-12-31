import { useRef, type ReactElement } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import type { FeatureContext } from "../features/feature.ts";
import { PageShell, type PageKey } from "../features/page-shell.tsx";
import { createPluginViews, type PluginViewsModel } from "../features/plugin-views/model.ts";
import { PortableView } from "../features/plugin-views/nodes.tsx";
import { newestPerView } from "../features/plugin-views/text.ts";
import { displayNameOf, pluginNames } from "../features/tool-cards/plugin-names.ts";
import type { PluginViews } from "../runtime/plugin-views.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { ScrollBox } from "../ui/grant-text.tsx";
import { useMetrics } from "../ui/metrics.ts";
import { px } from "../ui/space.ts";
import { fill } from "../text/template.ts";
import type { ClientPage } from "./api.ts";

function ViewPageBody({
  model,
  context,
  pkg,
  view,
  title,
  close,
}: {
  readonly model: PluginViewsModel;
  readonly context: FeatureContext;
  readonly pkg: string;
  readonly view: string;
  readonly title: string;
  readonly close: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const { page } = useMetrics();
  const box = useRef<DirectHandle>(null);
  const names = useStore(pluginNames, (s) => s);
  const labels = config.pluginViews;
  const deliveries = useStore(model.state, (s) => s.deliveries);
  const shown = newestPerView(deliveries).find(
    ({ delivery }) =>
      delivery.kind !== "notification" &&
      delivery.view.scope.pluginId === pkg &&
      delivery.view.scope.viewId === view,
  );
  const onKey = (event: PageKey): boolean => {
    if (event.modifiers.length !== 0 || event.key !== "Escape") return false;
    close();
    return true;
  };
  return (
    <PageShell
      title={title}
      hints={labels.pageHints}
      onKey={onKey}
      close={{ label: labels.pageClose, run: close }}
    >
      <div
        ref={box}
        className={`flex flex-col flex-1 min-h-0 overflow-y-auto gap-1 py-1 ${px(page)}`}
      >
        {shown === undefined ? (
          <span className="text-subtle">
            {fill(labels.pageEmpty, { package: displayNameOf(names, pkg) })}
          </span>
        ) : (
          <ScrollBox.Provider value={box}>
            <PortableView model={model} delivery={shown} client={context.client} docked />
          </ScrollBox.Provider>
        )}
      </div>
    </PageShell>
  );
}

/**
 * A page the host draws from the portable view a package publishes: the package supplies nodes
 * only. Each opening follows the views afresh and closing lets go of them.
 */
export function viewPage(deps: {
  readonly context: FeatureContext;
  readonly views: PluginViews;
  readonly dataRoot: string | undefined;
  readonly pkg: string;
  readonly view: string;
  readonly title: string;
}): ClientPage {
  const { context, views, dataRoot, pkg, view, title } = deps;
  let model: PluginViewsModel | undefined;
  return {
    onOpen() {
      model = createPluginViews(views, () => context.config.get().pluginViews, dataRoot);
    },
    onClose() {
      model?.dispose();
      model = undefined;
    },
    render: ({ close }) =>
      model === undefined ? (
        <></>
      ) : (
        <ViewPageBody
          model={model}
          context={context}
          pkg={pkg}
          view={view}
          title={title}
          close={close}
        />
      ),
  };
}
