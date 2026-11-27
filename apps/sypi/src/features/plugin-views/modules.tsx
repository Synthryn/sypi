import type { ReactElement } from "react";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";
import { useStore, type Store } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, fill, Heading } from "../extensions/kit.tsx";
import { displayNameOf, pluginNames } from "../tool-cards/plugin-names.ts";
import { Nodes } from "./nodes.tsx";
import type { SidebarSide } from "./sidebar.ts";

/** One sidebar module as drawn: the host's frame around what the package's components say. */
export interface ModuleView {
  readonly key: string;
  readonly origin: string;
  readonly packageId: string;
  readonly expanded: boolean;
  readonly components: readonly PublicClientNode[];
}

export type ModulesState = Readonly<Record<SidebarSide, readonly ModuleView[]>>;

/** The modules of one sidebar, each with its own fold; the controls inside them stay inert. */
export function Modules({
  store,
  side,
  toggle,
}: {
  readonly store: Store<ModulesState>;
  readonly side: SidebarSide;
  readonly toggle: (key: string) => void;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.pluginViews;
  const modules = useStore(store, (state) => state[side]);
  const names = useStore(pluginNames, (s) => s);
  return (
    <div className="flex flex-col">
      {modules.map((module) => (
        <div key={module.key} className="flex flex-col px-1 border border-border">
          <Heading>
            {fill(labels.moduleFrame, {
              origin: module.origin,
              package: displayNameOf(names, module.packageId),
            })}
          </Heading>
          <div className="flex flex-row">
            <Btn
              label={module.expanded ? labels.collapseLabel : labels.expandLabel}
              onClick={() => toggle(module.key)}
            />
          </div>
          {module.expanded &&
            module.components.map((node) => (
              <Nodes key={node.nodeId} node={node} control={undefined} />
            ))}
        </div>
      ))}
    </div>
  );
}
