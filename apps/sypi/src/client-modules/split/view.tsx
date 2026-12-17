import { useEffect, useRef, useState, type ReactElement } from "react";
import { useRenderContext, VirtualFeed, type DirectPointerEvent } from "sytui";
import type { LibrarySession } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectMessageIds } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { PaletteSheet } from "../../features/palette/sheet.tsx";
import { PANES_FULLSCREEN } from "../../features/panes/model.ts";
import { createGrouper } from "../../features/transcript/groups.ts";
import { MessageItem } from "../../features/transcript/message.tsx";
import { Badge, Button, formatChord, gap, px, useShortcut } from "../../ui/index.ts";
import { chooserItems, paneColumns, shareOf, type Split } from "./model.ts";
import { fill } from "../../text/template.ts";

/** What the shell passes the `split` slot. */
export interface SplitProps {
  /** Columns the sidebars take; the pane shares what is left. */
  readonly reservedColumns?: number;
  /** False while focus mode or a full-screen pane is up. */
  readonly visible?: boolean;
}

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

function Divider({
  split,
  columns,
  available,
}: {
  readonly split: Split;
  readonly columns: number;
  readonly available: number;
}): ReactElement {
  const { config } = useEnvironment();
  const dragging = useRef(false);
  const settings = config.split;
  // The element reports the pointer relative to its own left edge: moving that edge to the pointer
  // is a change of the pane's width by that many columns.
  const onPointerMove = (event: DirectPointerEvent): void => {
    if (dragging.current) split.setShare(((columns - event.localColumn) * 100) / available);
  };
  const stop = (): void => {
    dragging.current = false;
  };
  const onKeyDown = (event: KeyEvent): void => {
    if (event.modifiers.length > 0) return;
    const grow = event.key === "ArrowLeft" ? 1 : event.key === "ArrowRight" ? -1 : 0;
    if (grow === 0) return;
    event.preventDefault();
    event.stopPropagation();
    split.resize(grow * settings.step);
  };
  return (
    <div
      onPointerDown={() => {
        dragging.current = true;
      }}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      role="separator"
      aria-orientation="vertical"
      aria-label={settings.dividerLabel}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="shrink-0 w-[1ch] bg-border hover:bg-accent active:bg-accent focus-visible:bg-accent"
    />
  );
}

/** The pane's session, live: the same messages and cards as the conversation, without a composer. */
function PaneFeed({
  client,
  viewId,
}: {
  readonly client: ClientStore;
  readonly viewId: string;
}): ReactElement {
  const { config } = useEnvironment();
  const { groupReplies: merge, groupChunk } = config.transcript;
  const [grouper] = useState(createGrouper);
  const groups = useStore(client, (state) =>
    grouper(state, viewId, selectMessageIds(state, viewId), merge, groupChunk),
  );
  if (groups.length === 0) {
    return <span className="px-2 py-1 text-subtle">{config.split.empty}</span>;
  }
  return (
    <div className="relative flex flex-1 flex-col min-h-0">
      <VirtualFeed
        items={groups.map((group) => group[0] ?? "")}
        getKey={(id) => id}
        renderItem={(id, at) => <MessageItem client={client} messageId={id} group={groups[at]} />}
        initialPosition="tail"
        aria-label={config.split.dividerLabel}
      />
    </div>
  );
}

function Header({
  split,
  fullscreen,
  onToggleFullscreen,
}: {
  readonly split: Split;
  readonly fullscreen: boolean;
  readonly onToggleFullscreen: () => void;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const state = useStore(split.state, (value) => value);
  const settings = config.split;
  const panes = config.panes;
  const chip = state.saved ? settings.savedChip : settings.liveChip;
  const fullscreenKey = useShortcut(PANES_FULLSCREEN) ?? formatChord("alt+shift+f");
  const showChord = columns >= config.responsive.narrowColumns;
  return (
    <div
      data-testid="split-header"
      className="flex flex-col shrink-0 bg-surface border-b border-hair"
    >
      <div className={`flex flex-row items-center ${px(2)} ${gap(1)}`}>
        <span className={`flex-1 min-w-0 truncate ${theme.typography.strong} text-ink`}>
          {fill(settings.title, { title: state.title })}
        </span>
        <div className={`flex flex-row items-center shrink-0 ${gap(1)}`}>
          <Button
            testId="split-fullscreen"
            label={fullscreen ? panes.restoreLabel : panes.fullscreenLabel}
            icon="fullscreen"
            iconOnly={false}
            variant="quiet"
            size="compact"
            onPress={onToggleFullscreen}
          />
          {showChord && (
            <span className={`shrink-0 ${theme.typography.mono} ${theme.typography.footnote}`}>
              {fullscreenKey}
            </span>
          )}
        </div>
      </div>
      <div className={`flex flex-row items-center border-t border-hair ${px(2)} ${gap(1)}`}>
        {settings.readOnly !== "" && (
          <Badge tone="muted" testId="split-readonly-badge">
            {settings.readOnly}
          </Badge>
        )}
        {chip !== "" && (
          <Badge tone={state.saved ? "muted" : "success"} testId="split-source-badge">
            {chip}
          </Badge>
        )}
        <div className="flex-1" />
        <Button
          testId="split-change"
          label={settings.changeLabel}
          variant="quiet"
          size="compact"
          onPress={() => split.choose()}
        />
        {settings.swapLabel !== "" && (
          <Button
            testId="split-swap"
            label={settings.swapLabel}
            variant="quiet"
            size="compact"
            onPress={() => void split.swap()}
          />
        )}
        <Button
          testId="split-close"
          label={settings.closeLabel}
          variant="quiet"
          size="compact"
          onPress={() => split.close()}
        />
      </div>
    </div>
  );
}

function Chooser({
  split,
  client,
}: {
  readonly split: Split;
  readonly client: ClientStore;
}): ReactElement {
  const { config } = useEnvironment();
  const settings = config.split;
  const [saved, setSaved] = useState<readonly LibrarySession[]>([]);
  useEffect(() => {
    let live = true;
    void split.saved().then((list) => (live ? setSaved(list) : undefined));
    return () => {
      live = false;
    };
  }, [split]);
  const items = chooserItems(client, saved, settings);
  return (
    <PaletteSheet
      onClose={() => split.stopChoosing()}
      title={settings.chooserTitle}
      placeholder={settings.chooserPlaceholder}
      emptyLabel={settings.chooserEmpty}
      width={config.palette.width}
      sources={[{ id: "sessions", title: settings.chooserTitle, items }]}
      onAction={(item) => void split.show(item.id, item.label)}
    />
  );
}

/** The `split` slot: the second pane with its draggable divider, and the chooser that picks its session. */
export function SplitArea({
  split,
  client,
  props,
}: {
  readonly split: Split;
  readonly client: ClientStore;
  readonly props: SplitProps | undefined;
}): ReactElement | null {
  const { config } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const state = useStore(split.state, (value) => value);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    if (!state.open && fullscreen) setFullscreen(false);
  }, [state.open, fullscreen]);

  const available = columns - (props?.reservedColumns ?? 0);
  const cols = paneColumns(available, shareOf(state, config.split));
  const fits = available >= config.split.minColumns;
  const wanted = state.open && props?.visible !== false && state.viewId !== undefined;
  const drawn = wanted && fits && !fullscreen;
  // A window narrower than the setting (or fullscreen split) takes the full row without a divider.
  const drawer =
    wanted &&
    state.viewId !== undefined &&
    (fullscreen || (!fits && columns < config.split.minColumns));

  const toggleFullscreen = (): void => setFullscreen((current) => !current);

  return (
    <>
      {state.picking && <Chooser split={split} client={client} />}
      {drawer && state.viewId !== undefined && (
        <div data-testid="split-pane" className="flex flex-col shrink-0 w-full min-h-0 bg-surface">
          <Header split={split} fullscreen={fullscreen} onToggleFullscreen={toggleFullscreen} />
          <PaneFeed client={client} viewId={state.viewId} />
        </div>
      )}
      {drawn && state.viewId !== undefined && (
        <div
          data-testid="split-pane"
          className="flex flex-row shrink-0 min-h-0 bg-surface"
          style={{ width: `${cols}ch` }}
        >
          <Divider split={split} columns={cols} available={available} />
          <div className="flex flex-col flex-1 min-w-0 min-h-0">
            <Header split={split} fullscreen={fullscreen} onToggleFullscreen={toggleFullscreen} />
            <PaneFeed client={client} viewId={state.viewId} />
          </div>
        </div>
      )}
    </>
  );
}
