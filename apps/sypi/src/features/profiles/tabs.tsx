import { useContext, type ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Refocus } from "../../ui/page-focus.ts";
import { TabStrip } from "../../ui/tabs.tsx";

/** The two panes of the Profiles page: the runtime's profiles (primary) and how client settings inherit. */
export function Tabs({
  current,
  onSelect,
}: {
  readonly current: "runtime" | "client";
  readonly onSelect: (tab: "runtime" | "client") => void;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.profileEditor;
  const refocus = useContext(Refocus);
  return (
    <TabStrip
      label={config.profiles.title}
      testId="profiles-tab"
      selected={current}
      onSelect={(tab) => onSelect(tab as "runtime" | "client")}
      // A press gives the keys back to the page's field.
      onOpen={refocus}
      items={[
        { id: "runtime", label: text.tabRuntime },
        { id: "client", label: text.tabClient },
      ]}
    />
  );
}
