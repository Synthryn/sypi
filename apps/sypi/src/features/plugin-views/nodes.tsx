import { join } from "node:path";
import { Fragment, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { CodeBlock } from "sytui";
import type {
  PublicActionValue,
  PublicClientNode,
  PublicView,
} from "../../../../../packages/protocol/src/public-session-contract.ts";
import { useStore } from "../../state/store.ts";
import { PluginBody, PluginDetails } from "../tool-cards/plugin-body.tsx";
import { displayNameOf, pluginNames } from "../tool-cards/plugin-names.ts";
import { pluginText } from "../tool-cards/plugin-text.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../extensions/kit.tsx";
import type { ViewDelivery } from "../../runtime/plugin-views.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useClipboardText, useCopy } from "../tool-cards/copy.ts";
import { parseIntent, runIntent } from "./intents.ts";
import { ChoiceControl, InputControl, ViewButton, type ButtonTone } from "./controls.tsx";
import { TextAreaControl } from "./text-area.tsx";
import { Chip, Grid, Line } from "./grid.tsx";
import { ScrollBox } from "./scroll-box.tsx";
import type { PluginViewsModel } from "./model.ts";
import { ImageRoots, RichNode } from "./rich-nodes.tsx";
import { isPayloadNode, payloadsOf } from "./payloads.ts";
import { blocksOf, isDestructive, isDocked, newestPerView, tableOf } from "./text.ts";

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
  untitled = false,
}: {
  readonly node: PublicClientNode;
  /** Draws one control; `undefined` draws every control inert (a module with no handles). */
  readonly control: DrawControl | undefined;
  readonly depth?: number;
  /** A group's own title is drawn elsewhere (the frame's header): leave it out. */
  readonly untitled?: boolean;
}): ReactElement {
  switch (node.kind) {
    case "text":
      return isPayloadNode(node) ? <></> : <TextNode text={node.text} />;
    case "group":
      return <Group node={node} control={control} depth={depth} untitled={untitled} />;
    case "diff":
    case "table":
    case "code":
    case "image":
    case "progress":
    case "badges":
      return <RichNode node={node} />;
    default:
      return <>{control?.(node, "secondary") ?? <Inert node={node} />}</>;
  }
}

/** A package's text, a line at a time, in plain words with its bookkeeping behind a button. */
function TextNode({ text }: { readonly text: string }): ReactElement {
  return (
    <div className="flex flex-col">
      {blocksOf(text).map((block, at) =>
        block.code ? (
          <CodeBlock
            key={at}
            code={block.text}
            language={block.language}
            lineNumbers={block.firstLine !== undefined}
            firstLineNumber={block.firstLine ?? 1}
          />
        ) : (
          <Words key={at} text={block.text} />
        ),
      )}
    </div>
  );
}

function Words({ text }: { readonly text: string }): ReactElement {
  const { config } = useEnvironment();
  const words = pluginText(text, config.tools);
  return (
    <div className="flex flex-col">
      {words.text.split("\n").map((line, at) => (
        <Line key={at} text={line} />
      ))}
      <PluginDetails details={words.details} />
    </div>
  );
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
  untitled,
}: {
  readonly node: GroupNode;
  readonly control: DrawControl | undefined;
  readonly depth: number;
  readonly untitled: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { gap, padCard } = theme.spacing[config.density];
  const views = config.pluginViews;
  const shown = node.children.filter((child) => !isPayloadNode(child));
  const texts = shown.flatMap((child) => (child.kind === "text" ? [child.text] : []));
  const cells = texts.length === shown.length ? tableOf(texts) : undefined;
  const body =
    cells !== undefined ? (
      <Grid rows={cells} />
    ) : (
      runsOf(shown).map((run) =>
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
  const title = <span className={`${theme.typography.strong} text-ink`}>{node.label}</span>;
  // Only the first level of groups is a card: a card inside a card doubles the surfaces drawn.
  // A title sits on its body and cards pad sideways only: every blank row costs the panel a row of its height.
  const sides = padCard.replace(/(^|\s)p-/gu, "$1px-");
  const stack = <div className={`flex flex-col ${gap}`}>{body}</div>;
  return depth !== 1 ? (
    <div className={`flex flex-col ${depth === 0 ? "" : "pl-1"}`}>
      {!untitled && title}
      {stack}
    </div>
  ) : (
    <div className={`flex flex-col bg-raised ${theme.radius.card} ${sides}`}>
      {title}
      {stack}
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
  client,
  docked = false,
}: {
  readonly model: PluginViewsModel;
  readonly client: ClientStore;
  readonly delivery: ViewDelivery;
  /** Drawn in a sidebar: a choice keeps the keyboard so the arrow keys can carry on down a list. */
  readonly docked?: boolean;
}): ReactElement {
  const { config, theme, actions } = useEnvironment();
  const labels = config.pluginViews;
  const state = useStore(model.state, (s) => s);
  const names = useStore(pluginNames, (s) => s);
  const { deliveryId, binding } = delivery;
  const shown = delivery.delivery;
  const packageId = shown.kind === "notification" ? shown.key.packageId : shown.view.scope.pluginId;
  const roots = useMemo(
    () => [
      process.cwd(),
      ...(model.dataRoot === undefined ? [] : [join(model.dataRoot, packageId)]),
    ],
    [model.dataRoot, packageId],
  );
  const isUsed = (nodeId: string): boolean => {
    const handle = binding?.actions.find((action) => action.nodeId === nodeId)?.handle;
    return !handle || state.used.includes(handle.actionId);
  };
  /** Sends the value, then hands the keyboard back so typing continues in the composer. */
  const send = (nodeId: string, value: PublicActionValue): void => {
    void model.dispatch(deliveryId, nodeId, value);
    if (docked && value.kind === "choice") return;
    if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
  };
  const copy = useCopy();
  const readText = useClipboardText();
  const pending = useRef<string | undefined>(undefined);
  const payloads = useMemo(
    () =>
      shown.kind === "notification"
        ? new Map<string, string>()
        : payloadsOf(shown.view.root, labels.maxPayloads, labels.maxPayloadBytes),
    [shown, labels.maxPayloads, labels.maxPayloadBytes],
  );
  const say = (text: string): void => model.say(deliveryId, text);
  const control: DrawControl = (node, tone) => {
    switch (node.kind) {
      case "button": {
        const intent = labels.intents ? parseIntent(node.nodeId) : undefined;
        return intent === undefined ? (
          <ViewButton
            label={node.label}
            tone={tone}
            disabled={isUsed(node.nodeId)}
            onClick={() => send(node.nodeId, { kind: "press" })}
          />
        ) : (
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
                packageId,
                payloads,
                readText,
                pending,
              }).then(say)
            }
          />
        );
      }
      case "choice":
        return (
          <ChoiceControl
            label={node.label}
            options={node.options}
            selectedId={node.selectedId}
            mark={labels.selectedMark}
            disabled={isUsed(node.nodeId)}
            onPick={(optionId) => send(node.nodeId, { kind: "choice", optionId })}
            {...(docked ? { onLeave: () => void actions.run("composer.focus") } : {})}
          />
        );
      case "input": {
        const text = state.fields[`${deliveryId}/${node.nodeId}`] ?? node.value;
        const field = {
          label: node.label,
          value: text,
          apply: fill(labels.applyLabel, { label: node.label }),
          disabled: isUsed(node.nodeId),
          onChange: (next: string) => model.setField(deliveryId, node.nodeId, next),
          onApply: () => send(node.nodeId, { kind: "input", text }),
        };
        if (node.multiline === true && node.rows !== undefined)
          return <TextAreaControl {...field} rows={node.rows} />;
        return <InputControl {...field} />;
      }
      default:
        return null;
    }
  };
  const { gap, padCard } = theme.spacing[config.density];
  const sides = padCard.replace(/(^|\s)p-/gu, "$1px-");
  // The view's title (its root group's label) sits in the header beside who drew it.
  const title =
    shown.kind !== "notification" && shown.view.root.kind === "group" ? shown.view.root.label : "";
  return (
    <div
      className={`flex flex-col border border-border bg-surface ${theme.radius.card} ${sides} ${theme.typography.body}`}
    >
      <div className={`flex flex-row items-center ${gap}`}>
        <Chip tone="info">
          {fill(labels.frameTitle, { package: displayNameOf(names, packageId) })}
        </Chip>
        {title !== "" && <span className={`${theme.typography.strong} text-ink`}>{title}</span>}
        {labels.frameStart !== "" && (
          <span className={`${theme.typography.chrome} text-subtle`}>{labels.frameStart}</span>
        )}
      </div>
      {shown.kind === "notification" ? (
        <PluginBody output={shown.text} prefix={`${shown.severity}: `} />
      ) : (
        <>
          <Table view={shown.view} />
          <ImageRoots.Provider value={roots}>
            <Nodes node={shown.view.root} control={control} untitled />
          </ImageRoots.Provider>
        </>
      )}
      {state.status[deliveryId] !== undefined && (
        <span className={`${theme.typography.chrome} text-subtle`}>{state.status[deliveryId]}</span>
      )}
    </div>
  );
}

/**
 * Every view and notice the installed packages publish for the session. Nothing shows while the
 * conversation is empty (the welcome card keeps the screen), and what a package published before
 * this run began is one collapsed line until the person opens it.
 */
export function ViewsSurface({
  model,
  client,
  empty,
}: {
  readonly model: PluginViewsModel;
  readonly client: ClientStore;
  readonly empty: boolean;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const deliveries = useStore(model.state, (s) => s.deliveries);
  const [opened, setOpened] = useState<readonly string[]>([]);
  if (empty || !config.pluginViews.show || deliveries.length === 0) return null;
  return (
    <ScrollBox>
      {newestPerView(deliveries)
        .filter(
          (delivery) =>
            model.isHistory(delivery) || !isDocked(config.pluginViews.dockedPanels, delivery),
        )
        .map((delivery) => {
          const packageId =
            delivery.delivery.kind === "notification"
              ? delivery.delivery.key.packageId
              : delivery.delivery.view.scope.pluginId;
          const history = model.isHistory(delivery);
          const open = opened.includes(delivery.deliveryId);
          return (
            <Fragment key={delivery.deliveryId}>
              {history && (
                <button
                  className={`px-2 text-subtle ${theme.typography.chrome}`}
                  onClick={() =>
                    setOpened((now) =>
                      now.includes(delivery.deliveryId)
                        ? now.filter((item) => item !== delivery.deliveryId)
                        : [...now, delivery.deliveryId],
                    )
                  }
                >
                  {fill(open ? config.pluginViews.historyHide : config.pluginViews.historyShow, {
                    package: packageId,
                  })}
                </button>
              )}
              {(!history || open) && (
                <PortableView model={model} delivery={delivery} client={client} />
              )}
            </Fragment>
          );
        })}
    </ScrollBox>
  );
}
