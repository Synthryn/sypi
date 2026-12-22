import { useEffect, useState, type ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import { SheetPage } from "../sheet-page.tsx";
import { BundleActions } from "./bundle-views.tsx";
import type { Bundles } from "./bundles.ts";
import type { Extensions } from "./model.ts";
import type { PluginProfile } from "./profile.ts";
import type { Sources } from "./sources.ts";
import type { ManagerTab } from "./manager-tabs.tsx";
import { ExtensionsManager } from "./view.tsx";

/** The manager as a full-size sheet over the app, behind `extensions.open`. */
export function ExtensionsSheet({
  extensions,
  bundles,
  profile,
  views,
  sources,
}: {
  readonly extensions: Extensions;
  readonly bundles?: Bundles | undefined;
  readonly profile?: PluginProfile | undefined;
  readonly views?: PluginViews | undefined;
  readonly sources?: Sources | undefined;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const open = useStore(extensions.state, (s) => s.open);
  const [tab, setTab] = useState<ManagerTab>("extensions");
  useEffect(() => {
    if (!open) setTab("extensions");
  }, [open]);
  if (!open) return null;
  const onBundles = bundles !== undefined && tab === "bundles";
  return (
    <SheetPage
      label="Plugins"
      title={labels.title}
      closeLabel={labels.closeLabel}
      // Esc inside the combined review goes back to the bundle list, not out of the page.
      onClose={() =>
        bundles?.state.get().review === undefined ? extensions.close() : bundles.cancelReview()
      }
      footer={onBundles ? <BundleActions bundles={bundles} /> : undefined}
    >
      <ExtensionsManager
        autoFocus
        tab={tab}
        onTab={setTab}
        extensions={extensions}
        bundles={bundles}
        profile={profile}
        views={views}
        sources={sources}
        onClose={extensions.close}
      />
    </SheetPage>
  );
}
