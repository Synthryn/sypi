import type { ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { Icon, IconButton, IconSlot, Muted, gap } from "../ui/index.ts";
import { useNoColor } from "../ui/no-color.ts";
import { workspaceParts } from "./workspace-parts.ts";

/** The sidebar's foot: the folder the session works in (name, then its home-relative path), with a Settings button when the header has none. */
export function SidebarWorkspace({ app }: { readonly app: AppStore }): ReactElement {
  const { config, actions } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const noColor = useNoColor();
  // Where the header shows its Settings button, a second one here would be a duplicate.
  const settingsHere = !config.header.showSettings || columns < config.responsive.narrowColumns;
  const workspace = useStore(app, (state) => state.runtime?.workspace);
  const { name, path } = workspaceParts(workspace);
  return (
    <div
      data-testid="sidebar-workspace"
      className={`flex flex-row items-center shrink-0 ${noColor ? "pl-col-2" : ""} pixel:-mr-col-1 border-t border-hair pt-row-1 pr-col-1 pixel:pr-col-2 pixel:pl-col-1 pixel:gap-col-1 ${gap(2)}`}
    >
      <IconSlot>
        <Icon name="workspace" className="text-subtle" />
      </IconSlot>
      <div className="flex flex-col flex-1 min-w-0">
        <span className="truncate" data-testid="sidebar-workspace-name">
          {name}
        </span>
        <Muted size="xs" className="truncate" testId="sidebar-workspace-path">
          {path}
        </Muted>
      </div>
      {settingsHere && (
        <IconButton
          icon="sliders"
          variant="quiet"
          size="compact"
          tabStop={false}
          label={config.header.sidebarSettingsLabel}
          testId="sidebar-settings"
          onPress={() => void actions.run("settings.open")}
        />
      )}
    </div>
  );
}
