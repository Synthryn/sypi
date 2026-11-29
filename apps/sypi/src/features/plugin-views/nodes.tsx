import { join } from "node:path";
import {
  Fragment,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import type {
  PublicActionValue,
  PublicClientNode,
} from "../../../../../packages/protocol/src/public-session-contract.ts";
import { useStore } from "../../state/store.ts";
import { displayNameOf, pluginNames } from "../tool-cards/plugin-names.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../extensions/kit.tsx";
import type { ViewDelivery } from "../../runtime/plugin-views.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useClipboardText, useCopy } from "../tool-cards/copy.ts";
import { parseIntent, runIntent } from "./intents.ts";
import { PanelHeader } from "./panel-header.tsx";
import { useRefocus } from "./use-refocus.ts";
import { ChoiceControl, InputControl, ViewButton, iconOf, type ButtonTone } from "./controls.tsx";
import { ButtonRun, PrimaryButton } from "./button-run.tsx";
import {
  isDestructive,
  isDocked,
  newestPerView,
  primaryButtonId,
  runsOf,
  sameTitle,
  tableOf,
} from "./text.ts";
import { graphemes } from "../../text/graphemes.ts";
import { TextNode } from "./text-node.tsx";
import { TextAreaControl } from "./text-area.tsx";
import { Grid } from "./grid.tsx";
import { NoticeCard } from "./notice.tsx";
import { Card, Chip, SectionHeader } from "../../ui/surfaces.tsx";
import { ScrollBox } from "./scroll-box.tsx";
import type { PluginViewsModel } from "./model.ts";
import { ImageRoots, RichNode } from "./rich-nodes.tsx";
import { isHiddenNode, payloadsOf } from "./payloads.ts";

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
  titles = [],
}: {
  readonly node: PublicClientNode;
  /** Draws one control; `undefined` draws every control inert (a module with no handles). */
  readonly control: DrawControl | undefined;
  readonly depth?: number;
  /** Titles the frame already shows: a group named (nearly) the same leaves its own out. */
  readonly titles?: readonly string[];
}): ReactElement {
  switch (node.kind) {
    case "text":
      return isHiddenNode(node) ? <></> : <TextNode text={node.text} />;
    case "group":
      return depth === 0 ? (
        <PrimaryButton.Provider value={primaryButtonId(node)}>
          <Group node={node} control={control} depth={depth} titles={titles} />
        </PrimaryButton.Provider>
      ) : (
        <Group node={node} control={control} depth={depth} titles={titles} />
      );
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

function Inert({ node }: { readonly node: PublicClientNode }): ReactElement {
  const label =
    node.kind === "button" || node.kind === "input" || node.kind === "choice" ? node.label : "";
  const glyph = node.kind === "button" ? iconOf(node.icon) : undefined;
  return node.kind === "button" ? (
    <Chip text={label} {...(glyph === undefined ? {} : { icon: glyph })} />
  ) : (
    <span className="text-subtle">{label}</span>
  );
}

type GroupNode = Extract<PublicClientNode, { kind: "group" }>;

function Group({
  node,
  control,
  depth,
  titles,
}: {
  readonly node: GroupNode;
  readonly control: DrawControl | undefined;
  readonly depth: number;
  readonly titles: readonly string[];
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  const views = config.pluginViews;
  const primary = useContext(PrimaryButton);
  const shown = node.children.filter((child) => !isHiddenNode(child));
  const texts = shown.flatMap((child) => (child.kind === "text" ? [child.text] : []));
  const cells = texts.length === shown.length ? tableOf(texts) : undefined;
  const body =
    cells !== undefined ? (
      <Grid rows={cells} />
    ) : (
      runsOf(shown).map((run) =>
        run[0]?.kind === "button" ? (
          <ButtonRun
            key={run[0].nodeId}
            sizes={run.map((button) =>
              button.kind === "button"
                ? graphemes(button.label).length + (iconOf(button.icon) === undefined ? 0 : 2)
                : 0,
            )}
          >
            {run.map((button) => {
              const tone: ButtonTone = isDestructive(
                button.kind === "button" ? button.label : "",
                views,
              )
                ? "danger"
                : button.nodeId === primary
                  ? "primary"
                  : "secondary";
              return (
                <Fragment key={button.nodeId}>
                  {control?.(button, tone) ?? <Inert node={button} />}
                </Fragment>
              );
            })}
          </ButtonRun>
        ) : (
          run.map((child) => (
            <Nodes
              key={child.nodeId}
              node={child}
              control={control}
              depth={depth + 1}
              titles={titles}
            />
          ))
        ),
      )
    );
  const repeated = titles.some((title) => sameTitle(title, node.label));
  const stack = <div className={`flex flex-col ${gap}`}>{body}</div>;
  // The view's frame is the card: a group inside it is a headed section, never a card in a card.
  return (
    <div className={`flex flex-col ${gap} ${depth > 1 ? "pl-2" : ""}`}>
      {repeated ? null : depth === 1 ? (
        <SectionHeader title={node.label} />
      ) : (
        <span className={`${theme.typography.headline} text-ink`}>{node.label}</span>
      )}
      {stack}
    </div>
  );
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
  const [folded, setFolded] = useState(false);
  const refocus = useRefocus(model, shown.kind === "notification" ? undefined : shown.view, () => {
    if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
  });
  const control: DrawControl = (node, tone) => {
    switch (node.kind) {
      case "button": {
        const intent = labels.intents ? parseIntent(node.nodeId) : undefined;
        return intent === undefined ? (
          <ViewButton
            label={node.label}
            icon={node.icon}
            tone={tone}
            disabled={isUsed(node.nodeId)}
            handle={refocus.handle(node.nodeId)}
            onClick={() => {
              refocus.remember(node.nodeId);
              void model.press(deliveryId, node.nodeId);
            }}
          />
        ) : (
          <ViewButton
            label={node.label}
            icon={node.icon}
            tone={tone}
            handle={refocus.handle(node.nodeId)}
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
          handle: refocus.handle(node.nodeId),
        };
        if (node.multiline === true && node.rows !== undefined)
          return <TextAreaControl {...field} rows={node.rows} />;
        return <InputControl {...field} />;
      }
      default:
        return null;
    }
  };
  const { gap } = theme.spacing[config.density];
  // Who drew the view comes first, so what follows cannot pose as the host; then the view's own title.
  const title =
    shown.kind !== "notification" && shown.view.root.kind === "group" ? shown.view.root.label : "";
  const maker = fill(labels.frameTitle, { package: displayNameOf(names, packageId) });
  if (shown.kind === "notification")
    return <NoticeCard severity={shown.severity} maker={maker} text={shown.text} />;
  return (
    <Card compact={config.density === "compact"} className={theme.typography.body}>
      <PanelHeader
        maker={maker}
        title={title}
        collapsed={folded}
        onToggle={docked ? undefined : () => setFolded((now) => !now)}
      />
      {!folded && (
        <div className={`flex flex-col ${gap}`}>
          {shown.view.rich?.kind === "table" && (
            <Grid header={shown.view.rich.columns} rows={shown.view.rich.rows} />
          )}
          <ImageRoots.Provider value={roots}>
            <Nodes node={shown.view.root} control={control} titles={[maker, title]} />
          </ImageRoots.Provider>
          {state.status[deliveryId] !== undefined && (
            <span className={theme.typography.footnote}>{state.status[deliveryId]}</span>
          )}
        </div>
      )}
    </Card>
  );
}

/**
 * Every view and notice the installed packages publish for the session. What a package published
 * before this run began is one collapsed line until the person opens it, and is left out of the
 * home screen.
 */
export function ViewsSurface({
  model,
  client,
  hidden,
  home,
  focused,
  onFocusChange,
}: {
  readonly model: PluginViewsModel;
  readonly client: ClientStore;
  /** A full-screen page has replaced the conversation: it keeps the screen. */
  readonly hidden: boolean;
  /** The conversation is empty: the home screen shows live panels, not what an earlier run left. */
  readonly home: boolean;
  /** The keyboard is in the panels, which gives them the larger share of the window. */
  readonly focused: boolean;
  readonly onFocusChange: (focused: boolean) => void;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const deliveries = useStore(model.state, (s) => s.deliveries);
  const [opened, setOpened] = useState<readonly string[]>([]);
  if (hidden || !config.pluginViews.show) return null;
  const shown = newestPerView(deliveries).filter((delivery) =>
    model.isHistory(delivery) ? !home : !isDocked(config.pluginViews.dockedPanels, delivery),
  );
  if (shown.length === 0) return null;
  return (
    <ScrollBox focused={focused} onFocusChange={onFocusChange}>
      {shown.map((delivery) => {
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
