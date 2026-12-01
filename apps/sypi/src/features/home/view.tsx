import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
  type ReactElement,
} from "react";
import {
  useFocusManagerRef,
  useRenderContext,
  type DirectHandle,
  type DirectLayoutEvent,
} from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import { GemMark } from "../../shell/gem-mark.tsx";
import { Slot, useSlots } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useMetrics } from "../../ui/metrics.ts";
import { py } from "../../ui/space.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { HintLine } from "../hint-line.tsx";
import { ModelButton, Suggestions, type HomeProps } from "../transcript/empty.tsx";
import { actionLabel, fillActions } from "../tour/model.ts";
import { Button } from "../../ui/button.tsx";
import { ActionsCard, Card, SessionsCard, Sub, UsageCard, WorkspaceCard } from "./cards.tsx";
import type { HomeData } from "./data.ts";

export interface HomeViewProps extends Pick<HomeProps, "landing"> {
  readonly data: HomeData;
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
  readonly now: () => number;
  /** The view hands the action that moves the focus onto its cards to the feature. */
  readonly focus: MutableRefObject<(() => boolean) | undefined>;
}

function TipCard({ data, actions }: Pick<HomeViewProps, "data" | "actions">): ReactElement | null {
  const { config } = useEnvironment();
  const { tips } = config.tour;
  const ui = config.emptyState.home;
  const [at, setAt] = useState(() => data.nextTip(tips.length));
  if (tips.length === 0) return null;
  const tip = tips[at % tips.length] ?? "";
  return (
    <Card heading={ui.text.tipsTitle}>
      <Sub>{fillActions(tip, (id) => actionLabel(config, actions, id))}</Sub>
      {ui.text.nextTip !== "" && (
        <div className="flex flex-row">
          <Button
            label={ui.text.nextTip}
            variant="quiet"
            iconOnly={false}
            onPress={() => setAt((n) => n + 1)}
          />
        </div>
      )}
    </Card>
  );
}

/** The projects card has its own place among the cards, not at the end with the plugin ones. */
const PROJECTS_CARD = "home.card.projects";

/** Cards that installed packages and slot packs add to the dashboard. */
function PluginCards(): ReactElement {
  const slots = useSlots();
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("home"),
  );
  return (
    <>
      {slots
        .contributedUnder("home.card.")
        .filter((id) => id !== PROJECTS_CARD)
        .map((id) => (
          <Slot key={id} id={id} />
        ))}
    </>
  );
}

/** Rows the landing keeps free above and below its suggestions. */
const LANDING_PAD_ROWS = 2;

/** Sessions and the tip read down the left; the rest down the right. */
const side = <T extends { readonly at: number }>(list: readonly T[], left: boolean): T[] =>
  list.filter(({ at }) => (at <= 2 || at === 6) === left);

/**
 * The home dashboard of an empty conversation: a heading with the model and starting points, then
 * cards for recent and pinned sessions, quick actions, the workspace, today's usage and a tip.
 * Each card is its own setting; below `stackBelow` columns they stack. Data is read after the
 * first paint and fills in as it arrives.
 */
export function HomeView(props: HomeViewProps): ReactElement {
  const { data, client, app, actions, now, focus, landing = false } = props;
  const { config, theme } = useEnvironment();
  const text = config.emptyState;
  const ui = text.home;
  const { pad, padCard, gap } = theme.spacing[config.density];
  const { columns, rows: windowRows } = useRenderContext().viewport;
  const { touch } = useMetrics();
  const state = useStore(data.state, (s) => s);
  const directory = useStore(app, (s) => s.runtime?.workspace);
  const model = useStore(app, (s) => s.runtime?.model);
  const root = useRef<DirectHandle>(null);
  const everything = useFocusManagerRef(root);
  const left = useRef<DirectHandle>(null);
  const right = useRef<DirectHandle>(null);
  const leftCards = useFocusManagerRef(left);
  const [opened] = useState(() => now());
  // The landing's room is a share of the window; the view measures what it really got.
  const [room, setRoom] = useState(() =>
    Math.max(1, Math.round((windowRows * config.hero.belowShare) / 100) - LANDING_PAD_ROWS),
  );
  useEffect(() => {
    data.refresh(directory);
  }, [data, directory]);
  useEffect(() => {
    // Sessions first: they are what the dashboard is for.
    focus.current = () => (leftCards.focusFirst() ?? everything.focusFirst()) !== null;
    return () => {
      focus.current = undefined;
    };
  }, [focus, everything, leftCards]);
  const open = (id: string): void => void actions.run("session.resume", id);
  const pinned = (state.sessions ?? []).filter((row) => row.pinned);
  const recent = (state.sessions ?? [])
    .filter((row) => !ui.show.pinned || !row.pinned)
    .slice(0, ui.sessionCount);
  const buttons = ui.quickActions.flatMap(([id, label]) => {
    const spec = actions.get(id);
    return spec === undefined
      ? []
      : [{ id, label: label === "" ? spec.title : label, run: () => void actions.run(id) }];
  });
  const sessionCard = (heading: string, rows: typeof recent, error?: string) => (
    <SessionsCard
      heading={heading}
      rows={state.sessions === undefined ? undefined : rows}
      error={error}
      words={ui.text}
      parts={ui.metaParts}
      now={opened}
      open={open}
    />
  );
  const failed = state.sessionsError !== undefined;
  const shown = [
    // The landing has no use for an empty list: the suggestions above are what to do.
    ui.show.sessions &&
      !(landing && state.sessions !== undefined && recent.length === 0 && !failed) && {
        id: "sessions",
        card: sessionCard(ui.text.sessionsTitle, recent, state.sessionsError),
      },
    ui.show.pinned &&
      pinned.length > 0 && { id: "pinned", card: sessionCard(ui.text.pinnedTitle, pinned) },
    config.projects.card && { id: "projects", card: <Slot id={PROJECTS_CARD} /> },
    // A phone's landing is the suggestions; the rest is a tap on the menu away.
    ui.show.actions &&
      buttons.length > 0 &&
      !(landing && touch) && {
        id: "actions",
        card: <ActionsCard heading={ui.text.actionsTitle} buttons={buttons} />,
      },
    ui.show.workspace &&
      directory !== undefined && {
        id: "workspace",
        card: (
          <WorkspaceCard
            heading={ui.text.workspaceTitle}
            directory={directory}
            info={state.workspace}
            words={ui.text}
          />
        ),
      },
    ui.show.usage && {
      id: "usage",
      card: <UsageCard heading={ui.text.usageTitle} usage={state.usage} words={ui.text} />,
    },
    ui.show.tips && { id: "tips", card: <TipCard data={data} actions={actions} /> },
  ].flatMap((entry, at) => (entry === false ? [] : [{ ...entry, at }]));
  // Under the centred composer the dashboard is as wide as the composer and sits in a window of
  // its own: it needs no heading, and it stacks by the width it has.
  const width = landing ? Math.min(ui.width, config.hero.composerWidth) : ui.width;
  // What sits above the suggestions on the landing: the card's own padding and the model button.
  const above = 1 + (model === undefined ? 3 : 0);
  const stacked = Math.min(columns, width) < ui.stackBelow;

  const column = (list: typeof shown, ref: typeof left) => (
    <div ref={ref} className={`flex flex-col flex-1 min-w-0 ${gap}`}>
      {list.map(({ id, card }) => (
        <div key={id} className="flex flex-col">
          {card}
        </div>
      ))}
    </div>
  );
  return (
    <div
      ref={root}
      onLayoutChange={(event: DirectLayoutEvent) => setRoom(event.contentRect.height)}
      className={`flex flex-1 min-h-0 flex-col items-center overflow-y-auto ${pad} ${landing ? py(1) : ""}`}
    >
      <div className={`flex flex-col max-w-full ${padCard} ${gap}`} style={{ width: `${width}ch` }}>
        {landing ? (
          model === undefined && <ModelButton app={app} actions={actions} />
        ) : (
          <div className={`flex flex-row flex-wrap items-center ${gap}`}>
            <GemMark />
            <div className="flex flex-col flex-1 min-w-0">
              <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
                {text.title}
              </span>
              <Sub>{ui.text.subtitle}</Sub>
            </div>
            <ModelButton app={app} actions={actions} />
          </div>
        )}
        <Suggestions
          client={client}
          actions={actions}
          {...(landing ? { room: room - above } : {})}
        />
        {stacked ? (
          column(shown, left)
        ) : (
          <div className={`flex flex-row ${gap}`}>
            {column(side(shown, true), left)}
            {column(side(shown, false), right)}
          </div>
        )}
        {ui.show.pluginCards && <PluginCards />}
        <HintLine hints={text.hints} align="text-left" />
      </div>
    </div>
  );
}
