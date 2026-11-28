import { useRef, useState, type ReactElement } from "react";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore, type Store } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, fill, Heading } from "../extensions/kit.tsx";
import { useClipboardText, useCopy } from "../tool-cards/copy.ts";
import { displayNameOf, pluginNames } from "../tool-cards/plugin-names.ts";
import { ViewButton } from "./controls.tsx";
import { parseIntent, runIntent } from "./intents.ts";
import { payloadsOf } from "./payloads.ts";
import { Nodes, type DrawControl } from "./nodes.tsx";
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

/**
 * The modules of one sidebar, each with its own fold. A module is static (no handle reaches its
 * package), so only the buttons the client itself answers (`client:` intents) are live; every other
 * control stays inert.
 */
export function Modules({
  store,
  side,
  toggle,
  client,
}: {
  readonly store: Store<ModulesState>;
  readonly side: SidebarSide;
  readonly toggle: (key: string) => void;
  readonly client: ClientStore;
}): ReactElement {
  const { config, actions } = useEnvironment();
  const labels = config.pluginViews;
  const modules = useStore(store, (state) => state[side]);
  const names = useStore(pluginNames, (s) => s);
  const copy = useCopy();
  const readText = useClipboardText();
  const pending = useRef<string | undefined>(undefined);
  const [said, setSaid] = useState("");
  const controlOf =
    (module: ModuleView): DrawControl =>
    (node, tone) => {
      const intent =
        node.kind === "button" && labels.intents ? parseIntent(node.nodeId) : undefined;
      if (node.kind !== "button" || intent === undefined) return null;
      return (
        <ViewButton
          label={node.label}
          tone={tone}
          disabled={false}
          onClick={() =>
            void runIntent(intent, {
              client,
              actions,
              copy,
              labels,
              packageId: module.packageId,
              payloads: new Map(
                module.components.flatMap((root) => [
                  ...payloadsOf(root, labels.maxPayloads, labels.maxPayloadBytes),
                ]),
              ),
              readText,
              pending,
            }).then(setSaid)
          }
        />
      );
    };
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
              <Nodes key={node.nodeId} node={node} control={controlOf(module)} />
            ))}
        </div>
      ))}
      {said !== "" && <span className="text-subtle">{said}</span>}
    </div>
  );
}
