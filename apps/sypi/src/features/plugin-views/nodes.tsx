import { Fragment, type ReactElement, type ReactNode } from "react";
import type {
  PublicClientNode,
  PublicView,
} from "../../../../../packages/protocol/src/public-session-contract.ts";
import { useStore } from "../../state/store.ts";
import { summarizeJson } from "../../text/summary.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../extensions/kit.tsx";
import type { ViewDelivery } from "../../runtime/plugin-views.ts";
import { ChoiceControl, InputControl, ViewButton, type ButtonTone } from "./controls.tsx";
import { Chip, Grid, Line } from "./grid.tsx";
import type { PluginViewsModel } from "./model.ts";
import { isDestructive, tableOf } from "./text.ts";

/** `control` draws one live control; `tone` is the look the host chose for a button. */
export type DrawControl = (node: PublicClientNode, tone: ButtonTone) => ReactNode;

/**
 * What a package drew, as cards and fields in the host's own look. Nothing it supplies is styled as
 * the host's own chrome and a control without a live handle is drawn inert, so a view cannot pose
 * as an approval.
 */
export function Nodes({
  node,
  control,
  depth = 0,
}: {
  readonly node: PublicClientNode;
  /** Draws one control; `undefined` draws every control inert (a module with no handles). */
  readonly control: DrawControl | undefined;
  readonly depth?: number;
}): ReactElement {
  switch (node.kind) {
    case "text":
      return (
        <div className="flex flex-col">
          {summarizeJson(node.text)
            .split("\n")
            .map((line, at) => (
              <Line key={at} text={line} />
            ))}
        </div>
      );
    case "group":
      return <Group node={node} control={control} depth={depth} />;
    default:
      return <>{control?.(node, "secondary") ?? <Inert node={node} />}</>;
  }
}

function Inert({ node }: { readonly node: PublicClientNode }): ReactElement {
  const label =
    node.kind === "button" || node.kind === "input" || node.kind === "choice" ? node.label : "";
  return node.kind === "button" ? (
    <Chip tone="neutral">{label}</Chip>
  ) : (
    <span className="text-subtle">{label}</span>
  );
}

type GroupNode = Extract<PublicClientNode, { kind: "group" }>;

/** The children of a group, with each run of buttons gathered into one row. */
function runsOf(children: readonly PublicClientNode[]): readonly (readonly PublicClientNode[])[] {
  const runs: PublicClientNode[][] = [];
  for (const child of children) {
    const last = runs.at(-1);
    if (last !== undefined && child.kind === "button" && last[0]?.kind === "button")
      last.push(child);
    else runs.push([child]);
  }
  return runs;
}

function Group({
  node,
  control,
  depth,
}: {
  readonly node: GroupNode;
  readonly control: DrawControl | undefined;
  readonly depth: number;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { gap, padCard } = theme.spacing[config.density];
  const views = config.pluginViews;
  const texts = node.children.flatMap((child) => (child.kind === "text" ? [child.text] : []));
  const cells = texts.length === node.children.length ? tableOf(texts) : undefined;
  const body =
    cells !== undefined ? (
      <Grid rows={cells} />
    ) : (
      runsOf(node.children).map((run) =>
        run[0]?.kind === "button" ? (
          <div key={run[0].nodeId} className={`flex flex-row flex-wrap items-center ${gap}`}>
            {run.map((button, at) => {
              const tone: ButtonTone = isDestructive(
                button.kind === "button" ? button.label : "",
                views,
              )
                ? "danger"
                : at === 0
                  ? "primary"
                  : "secondary";
              return (
                <Fragment key={button.nodeId}>
                  {control?.(button, tone) ?? <Inert node={button} />}
                </Fragment>
              );
            })}
          </div>
        ) : (
          run.map((child) => (
            <Nodes key={child.nodeId} node={child} control={control} depth={depth + 1} />
          ))
        ),
      )
    );
  const title = (
    <span className={`${theme.typography.strong} ${depth === 0 ? "text-ink" : "text-accent"}`}>
      {node.label}
    </span>
  );
  // Only the first level of groups is a card: a card inside a card doubles the surfaces drawn.
  return depth !== 1 ? (
    <div className={`flex flex-col ${gap} ${depth === 0 ? "" : "pl-1"}`}>
      {title}
      {body}
    </div>
  ) : (
    <div className={`flex flex-col ${gap} bg-raised ${theme.radius.card} ${padCard}`}>
      {title}
      {body}
    </div>
  );
}

function Table({ view }: { readonly view: PublicView }): ReactElement | null {
  const { rich } = view;
  if (rich?.kind !== "table") return null;
  return <Grid header={rich.columns} rows={rich.rows} />;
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
  const control: DrawControl = (node, tone) => {
    switch (node.kind) {
      case "button":
        return (
          <ViewButton
            label={node.label}
            tone={tone}
            disabled={isUsed(node.nodeId)}
            onClick={() => void model.dispatch(deliveryId, node.nodeId, { kind: "press" })}
          />
        );
      case "choice":
        return (
          <ChoiceControl
            label={node.label}
            options={node.options}
            selectedId={node.selectedId}
            mark={labels.selectedMark}
            disabled={isUsed(node.nodeId)}
            onPick={(optionId) =>
              void model.dispatch(deliveryId, node.nodeId, { kind: "choice", optionId })
            }
          />
        );
      case "input": {
        const text = state.fields[`${deliveryId}/${node.nodeId}`] ?? node.value;
        return (
          <InputControl
            label={node.label}
            value={text}
            apply={fill(labels.applyLabel, { label: node.label })}
            disabled={isUsed(node.nodeId)}
            onChange={(next) => model.setField(deliveryId, node.nodeId, next)}
            onApply={() => void model.dispatch(deliveryId, node.nodeId, { kind: "input", text })}
          />
        );
      }
      default:
        return null;
    }
  };
  const { gap, padCard } = theme.spacing[config.density];
  return (
    <div
      className={`flex flex-col ${gap} border border-border bg-surface ${theme.radius.card} ${padCard} ${theme.typography.body}`}
    >
      <div className={`flex flex-row items-center ${gap}`}>
        <Chip tone="info">{fill(labels.frameTitle, { package: packageId })}</Chip>
        <span className={`${theme.typography.chrome} text-subtle`}>{labels.frameStart}</span>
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
        <span className={`${theme.typography.chrome} text-subtle`}>{state.status[deliveryId]}</span>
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
