import type { ReactElement, ReactNode } from "react";
import type {
  PublicClientNode,
  PublicView,
} from "../../../../../packages/protocol/src/public-session-contract.ts";
import { useStore } from "../../state/store.ts";
import { summarizeJson } from "../../text/summary.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Field, fill, Heading } from "../extensions/kit.tsx";
import type { ViewDelivery } from "../../runtime/plugin-views.ts";
import type { PluginViewsModel } from "./model.ts";

/**
 * What a package drew, as plain parts. Nothing it supplies is styled as the host's own chrome and
 * a control without a live handle is drawn inert, so a view cannot pose as an approval.
 */
export function Nodes({
  node,
  control,
}: {
  readonly node: PublicClientNode;
  /** Draws one control; `undefined` draws every control inert (a module with no handles). */
  readonly control: ((node: PublicClientNode) => ReactNode) | undefined;
}): ReactElement {
  switch (node.kind) {
    case "text":
      return <span className="text-ink break-words">{summarizeJson(node.text)}</span>;
    case "group":
      return (
        <div className="flex flex-col pl-1">
          <span className="text-subtle">{node.label}</span>
          {node.children.map((child) => (
            <Nodes key={child.nodeId} node={child} control={control} />
          ))}
        </div>
      );
    default:
      return <>{control?.(node) ?? <span className="text-subtle">{inertLabel(node)}</span>}</>;
  }
}

const inertLabel = (node: PublicClientNode): string =>
  node.kind === "button" || node.kind === "input" || node.kind === "choice" ? node.label : "";

function Table({ view }: { readonly view: PublicView }): ReactElement | null {
  const { rich } = view;
  if (rich?.kind !== "table") return null;
  return (
    <div className="flex flex-col">
      <span className="text-subtle">{rich.columns.join("  ")}</span>
      {rich.rows.map((cells, at) => (
        <span key={at} className="text-ink">
          {cells.join("  ")}
        </span>
      ))}
    </div>
  );
}

/** One published view or notice inside the host's own frame. */
export function PortableView({
  model,
  delivery,
}: {
  readonly model: PluginViewsModel;
  readonly delivery: ViewDelivery;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.pluginViews;
  const state = useStore(model.state, (s) => s);
  const { deliveryId, binding } = delivery;
  const shown = delivery.delivery;
  const packageId = shown.kind === "notification" ? shown.key.packageId : shown.view.scope.pluginId;
  const isUsed = (nodeId: string): boolean => {
    const handle = binding?.actions.find((action) => action.nodeId === nodeId)?.handle;
    return !handle || state.used.includes(handle.actionId);
  };
  const control = (node: PublicClientNode): ReactNode => {
    switch (node.kind) {
      case "button":
        return (
          <Btn
            label={node.label}
            disabled={isUsed(node.nodeId)}
            onClick={() => void model.dispatch(deliveryId, node.nodeId, { kind: "press" })}
          />
        );
      case "choice":
        return (
          <div className="flex flex-col">
            <span className="text-ink">{node.label}</span>
            {node.options.map((option) => (
              <Btn
                key={option.id}
                accent={option.id === node.selectedId}
                label={`${option.id === node.selectedId ? labels.selectedMark : ""}${option.label}`}
                disabled={isUsed(node.nodeId)}
                onClick={() =>
                  void model.dispatch(deliveryId, node.nodeId, {
                    kind: "choice",
                    optionId: option.id,
                  })
                }
              />
            ))}
          </div>
        );
      case "input": {
        const text = state.fields[`${deliveryId}/${node.nodeId}`] ?? node.value;
        return (
          <div className="flex flex-row">
            <span className="text-ink">{node.label}</span>
            <Field
              placeholder={node.label}
              value={text}
              onChange={(next) => model.setField(deliveryId, node.nodeId, next)}
            />
            <Btn
              label={fill(labels.applyLabel, { label: node.label })}
              disabled={isUsed(node.nodeId)}
              onClick={() => void model.dispatch(deliveryId, node.nodeId, { kind: "input", text })}
            />
          </div>
        );
      }
      default:
        return null;
    }
  };
  return (
    <div
      className={`flex flex-col border border-border bg-surface px-2 ${theme.radius.card} ${theme.typography.chrome}`}
    >
      <div className="flex flex-row gap-2">
        <Heading>{fill(labels.frameTitle, { package: packageId })}</Heading>
        <span className="text-subtle">{labels.frameStart}</span>
      </div>
      {shown.kind === "notification" ? (
        <span className="text-ink break-words">
          {`${shown.severity}: ${summarizeJson(shown.text)}`}
        </span>
      ) : (
        <>
          <Table view={shown.view} />
          <Nodes node={shown.view.root} control={control} />
        </>
      )}
      {state.status[deliveryId] !== undefined && (
        <span className="text-subtle">{state.status[deliveryId]}</span>
      )}
    </div>
  );
}

/** Every view and notice the installed packages publish for the session. */
export function ViewsSurface({ model }: { readonly model: PluginViewsModel }): ReactElement | null {
  const { config } = useEnvironment();
  const deliveries = useStore(model.state, (s) => s.deliveries);
  if (!config.pluginViews.show || deliveries.length === 0) return null;
  return (
    <div className="flex flex-col shrink-0 overflow-y-auto">
      {deliveries.map((delivery) => (
        <PortableView key={delivery.deliveryId} model={model} delivery={delivery} />
      ))}
    </div>
  );
}
