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
import type { PublicActionValue } from "../../../../../packages/protocol/src/public-session-views.ts";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { useStore } from "../../state/store.ts";
import { Contained } from "../../ui/contained.tsx";
import { displayNameOf, pluginNames } from "../tool-cards/plugin-names.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { ViewDelivery } from "../../runtime/plugin-views.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useClipboardText, useCopy } from "../tool-cards/copy.ts";
import { parseIntent, runIntent } from "./intents.ts";
import { PanelHeader } from "./panel-header.tsx";
import { useRefocus } from "./use-refocus.ts";
import {
  ChoiceControl,
  InputControl,
  Inert,
  ViewButton,
  iconOf,
  type ButtonTone,
} from "./controls.tsx";
import { ButtonRun, PrimaryButton } from "./button-run.tsx";
import { toneOf, primaryButtonId, runsOf, sameTitle, tableOf } from "./text.ts";
import { graphemes } from "../../text/graphemes.ts";
import { TextNode } from "./text-node.tsx";
import { TextAreaControl } from "./text-area.tsx";
import { Grid } from "./grid.tsx";
import { NoticeCard } from "./notice.tsx";
import { MarkedChoice, MarkedRun, markedRun } from "./marked-run.tsx";
import { PanelFrame } from "./panel-frame.tsx";
import { FreshView, Revealed } from "./fresh.tsx";
import type { PluginViewsModel } from "./model.ts";
import { ImageRoots, RichNode } from "./rich-nodes.tsx";
import { isHiddenNode, payloadsOf } from "./payloads.ts";
import { fill } from "../../text/template.ts";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import { asksApproval, wordsOf } from "./approval.ts";
import { ApprovedWords, isControl, plain, tableText, WholeNode } from "./whole-node.tsx";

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
  const whole = useContext(ApprovedWords) !== undefined;
  if (whole && node.kind !== "group" && !isControl(node)) return <WholeNode node={node} />;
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
  const marked = useContext(MarkedRun);
  const approved = useContext(ApprovedWords);
  const shown =
    approved === undefined ? node.children.filter((child) => !isHiddenNode(child)) : node.children;
  const texts = shown.flatMap((child) => (child.kind === "text" ? [child.text] : []));
  const cells =
    approved === undefined && texts.length === shown.length ? tableOf(texts) : undefined;
  const runs = runsOf(shown);
  const cellsOf = (button: PublicClientNode): number => {
    if (button.kind !== "button") return 0;
    const says = button.approves === true ? [button.label, views.showRest] : [button.label];
    return (
      Math.max(...says.map((label) => graphemes(label).length)) +
      (iconOf(button.icon) === undefined ? 0 : 2)
    );
  };
  const draw = (run: readonly PublicClientNode[]): ReactElement =>
    marked !== undefined && markedRun(run) ? (
      <Fragment key={run[0]?.nodeId ?? ""}>{marked(run)}</Fragment>
    ) : run[0]?.kind === "button" ? (
      <ButtonRun key={run[0].nodeId} sizes={run.map(cellsOf)}>
        {run.map((button) => (
          <Fragment key={button.nodeId}>
            {control?.(button, toneOf(button, primary, views)) ?? <Inert node={button} />}
          </Fragment>
        ))}
      </ButtonRun>
    ) : (
      // Keyed by the node, not by its place: a node that gains or loses neighbours keeps its field and focus.
      <Fragment key={run[0]?.nodeId ?? ""}>
        {run.map((child) => (
          <Nodes
            key={child.nodeId}
            node={child}
            control={control}
            depth={depth + 1}
            titles={titles}
          />
        ))}
      </Fragment>
    );
  const repeated = titles.some((title) => sameTitle(title, node.label));
  const label = approved === undefined ? node.label : showForApproval(node.label);
  const heading = repeated ? null : depth === 1 ? (
    // A long heading wraps in a narrow window instead of being cut off.
    <span className={`${theme.typography.body} ${theme.typography.strong} text-ink`}>{label}</span>
  ) : (
    <span className={`${theme.typography.headline} text-ink`}>{label}</span>
  );
  const stack = (drawn: ReactNode): ReactElement => (
    <div className={`flex flex-col ${gap}`}>{drawn}</div>
  );
  // The controls that end a view say nothing of what is approved: they stay when its words change.
  const said = runs.findLastIndex((run) => !run.every(isControl)) + 1;
  // The view's frame is the card: a group inside it is a headed section, never a card in a card.
  return (
    <Revealed nodeId={node.nodeId} className={`flex flex-col ${gap} ${depth > 1 ? "pl-2" : ""}`}>
      {approved !== undefined && depth === 0 ? (
        <>
          {approved(
            <>
              {heading}
              {stack(runs.slice(0, said).map(draw))}
            </>,
          )}
          {stack(runs.slice(said).map(draw))}
        </>
      ) : (
        <>
          {heading}
          {stack(cells === undefined ? runs.map(draw) : <Grid rows={cells} />)}
        </>
      )}
    </Revealed>
  );
}

/** One published view or notice: a panel that cannot be drawn says so and tries again with its next delivery. */
export function PortableView(props: Parameters<typeof GuardedView>[0]): ReactElement {
  return (
    <Contained what="This panel" resetKeys={[props.delivery]}>
      <GuardedView {...props} />
    </Contained>
  );
}

/** One published view or notice inside the host's own frame. */
function GuardedView({
  model,
  delivery,
  client,
  docked = false,
  onClose,
}: {
  readonly model: PluginViewsModel;
  readonly client: ClientStore;
  readonly delivery: ViewDelivery;
  /** Drawn in a sidebar: a choice keeps the keyboard so the arrow keys can carry on down a list. */
  readonly docked?: boolean;
  /** Shows a close button on the panel's header. */
  readonly onClose?: () => void;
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
  const root = shown.kind === "notification" ? undefined : shown.view.root;
  const approving = root !== undefined && asksApproval(root);
  const words = useMemo(
    () => (approving && shown.kind !== "notification" ? wordsOf(shown.view) : ""),
    [approving, shown],
  );
  const gate = useGrantGate(words);
  const refocus = useRefocus(model, shown.kind === "notification" ? undefined : shown.view, () => {
    if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
  });
  const control: DrawControl = (node, tone) => {
    switch (node.kind) {
      case "button": {
        const intent = labels.intents ? parseIntent(node.nodeId) : undefined;
        const approves = node.approves === true;
        const run = (): void => {
          if (intent === undefined) {
            refocus.remember(node.nodeId);
            void model.press(deliveryId, node.nodeId, approves ? words : undefined);
          } else
            void runIntent(intent, {
              client,
              actions,
              copy,
              labels,
              packageId,
              payloads,
              readText,
              pending,
            }).then(say);
        };
        return (
          <ViewButton
            label={approves ? showForApproval(node.label) : node.label}
            icon={node.icon}
            tone={tone}
            named={approves}
            rest={approves && gate.rest}
            disabled={intent === undefined && isUsed(node.nodeId)}
            handle={refocus.handle(node.nodeId)}
            onClick={approves ? () => gate.allow(run) : run}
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
        const live = node.live === true;
        const field = {
          label: node.label,
          value: text,
          apply: fill(labels.applyLabel, { label: node.label }),
          disabled: !live && isUsed(node.nodeId),
          onChange: (next: string) => model.setField(deliveryId, node.nodeId, next, live),
          onApply: () =>
            live
              ? model.flushLive(deliveryId, node.nodeId)
              : send(node.nodeId, { kind: "input", text }),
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
  const marked = (run: readonly PublicClientNode[]): ReactNode => (
    <MarkedChoice
      run={run}
      mark={labels.selectedMark}
      disabled={run.some((button) => isUsed(button.nodeId))}
      onPick={(id) => {
        refocus.remember(id);
        void model.press(deliveryId, id);
      }}
    />
  );
  const { gap } = theme.spacing[config.density];
  // Who drew the view comes first, so what follows cannot pose as the host; then the view's own title.
  const title = root?.kind === "group" ? root.label : "";
  const maker = fill(labels.frameTitle, {
    package: displayNameOf(names, packageId),
  });
  if (shown.kind === "notification")
    return <NoticeCard severity={shown.severity} maker={maker} text={shown.text} />;
  const rich = shown.view.rich?.kind === "table" ? shown.view.rich : undefined;
  const approved = (said: ReactNode): ReactNode => (
    <GrantText gate={gate} className={gap}>
      {rich !== undefined && plain(tableText(rich.columns, rich.rows))}
      {said}
    </GrantText>
  );
  return (
    <PanelFrame>
      {/* The panel's own row gap, so the title does not touch what it heads. */}
      <div className={`flex flex-col ${gap}`}>
        <PanelHeader
          maker={maker}
          // The words a button approves say it themselves.
          title={approving && !folded ? "" : title}
          collapsed={folded}
          onToggle={docked ? undefined : () => setFolded((now) => !now)}
          onClose={onClose}
        />
        {!folded && (
          <div className={`flex flex-col ${gap}`}>
            <ImageRoots.Provider value={roots}>
              <FreshView owner={model} view={shown.view}>
                <MarkedRun.Provider value={marked}>
                  {approving ? (
                    <ApprovedWords.Provider value={approved}>
                      {root?.kind !== "group" && approved(null)}
                      <Nodes node={shown.view.root} control={control} />
                    </ApprovedWords.Provider>
                  ) : (
                    <>
                      {rich !== undefined && <Grid header={rich.columns} rows={rich.rows} />}
                      <Nodes node={shown.view.root} control={control} titles={[maker, title]} />
                    </>
                  )}
                </MarkedRun.Provider>
              </FreshView>
            </ImageRoots.Provider>
            {state.status[deliveryId] !== undefined && (
              <span className={theme.typography.footnote}>{state.status[deliveryId]}</span>
            )}
          </div>
        )}
      </div>
    </PanelFrame>
  );
}
