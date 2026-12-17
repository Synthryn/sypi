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
import { regionsFor } from "../../shell/regions.ts";
import { useDrawn } from "../../shell/sidebars.tsx";
import { Slot, useSlots } from "../../slots/slot.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useMetrics } from "../../ui/metrics.ts";
import { px, py } from "../../ui/space.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { HintLine } from "../hint-line.tsx";
import { ModelButton, Suggestions, type HomeProps } from "../transcript/empty.tsx";
import { useActionLabel } from "../tour/label.ts";
import { fillActions } from "../tour/model.ts";
import { Button } from "../../ui/button.tsx";
import { fill } from "../../text/template.ts";
import { formatCost, formatTokens } from "../ledger/format.ts";
import { Card, SessionsCard, Sub, UsageCard, WorkspaceCard } from "./cards.tsx";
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
  const label = useActionLabel(actions);
  const { tips } = config.tour;
  const ui = config.emptyState.home;
  const [at, setAt] = useState(() => data.nextTip(tips.length));
  if (tips.length === 0) return null;
  const tip = tips[at % tips.length] ?? "";
  return (
    <Card heading={ui.text.tipsTitle}>
      <Sub>{fillActions(tip, label)}</Sub>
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

/**
 * The landing's one quiet line under the starting points: where the session runs (the branch is the status line's) and
 * today's usage once there is some. Wraps rather than clips; the dashboard's cards say
 * the same at length.
 */
function InfoLine({ data, directory }: { readonly data: HomeData; readonly directory: string }) {
  const { config, theme } = useEnvironment();
  const ui = config.emptyState.home;
  const { gap } = theme.spacing[config.density];
  const { usage } = useStore(data.state, (s) => s);
  const { columns } = useRenderContext().viewport;
  // The status line under the page names the folder, unless a phone-sized window has no room for it: the landing does not say it twice.
  const named =
    columns >= config.responsive.narrowColumns &&
    [...config.statusline.left, ...config.statusline.right].includes("workspace");
  const used =
    ui.show.usage && usage !== null && usage !== undefined
      ? fill(ui.text.usageSummary, {
          requests: String(usage.requests),
          tokens: formatTokens(usage.tokens, config.stats),
          cost: formatCost(usage.cost, config.stats),
        })
      : undefined;
  return (
    <div
      data-testid="home-info"
      className={`flex flex-row flex-wrap items-center justify-center ${gap}`}
    >
      {ui.show.workspace && !named && <span className="text-ink break-all">{directory}</span>}
      {used !== undefined && <span className="text-subtle break-words">{used}</span>}
    </div>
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

/** The landing shows the latest few sessions at most: it is a start, not a list. */
const LANDING_SESSIONS = 3;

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
  const label = useActionLabel(actions);
  const text = config.emptyState;
  const ui = text.home;
  const { pad, padCard, gap } = theme.spacing[config.density];
  const { columns, rows: windowRows } = useRenderContext().viewport;
  const { page } = useMetrics();
  const state = useStore(data.state, (s) => s);
  const directory = useStore(app, (s) => s.runtime?.workspace);
  const model = useStore(app, (s) => s.runtime?.model);
  const focusMode = useStore(app, (s) => s.focus === true);
  const prefs = useStore(app, (s) => s.sidebars);
  const leftDrawn = useDrawn("sidebar.left");
  // When the left Sessions sidebar is docked alongside the hero landing, keep the landing calm
  // (centered mountain hero + centered composer + single hint line) instead of duplicating sessions.
  const sidebarDocked =
    leftDrawn && regionsFor(config.layout, columns, windowRows, focusMode, prefs).left;
  const calmLanding = landing && sidebarDocked;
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
    .slice(0, landing ? Math.min(LANDING_SESSIONS, ui.sessionCount) : ui.sessionCount);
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
  const shown = calmLanding
    ? []
    : [
        // The landing has no use for an empty list: the suggestions above are what to do.
        ui.show.sessions &&
          !(landing && state.sessions !== undefined && recent.length === 0 && !failed) && {
            id: "sessions",
            card: sessionCard(ui.text.sessionsTitle, recent, state.sessionsError),
          },
        !landing &&
          ui.show.pinned &&
          pinned.length > 0 && {
            id: "pinned",
            card: sessionCard(ui.text.pinnedTitle, pinned),
          },
        !landing &&
          config.projects.card && {
            id: "projects",
            card: <Slot id={PROJECTS_CARD} />,
          },
        !landing &&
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
        !landing &&
          ui.show.usage && {
            id: "usage",
            card: <UsageCard heading={ui.text.usageTitle} usage={state.usage} words={ui.text} />,
          },
        !landing &&
          ui.show.tips &&
          !config.launch.quiet && {
            id: "tips",
            card: <TipCard data={data} actions={actions} />,
          },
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
    <div className="flex flex-1 min-h-0 flex-col items-center">
      {landing &&
        windowRows >= config.layout.condenseRows && (
          // Straight under the composer and outside the scroller: the cards and suggestions give way before this line does.
          <div
            className="flex flex-col shrink-0 pt-row-1"
            style={{ width: `${config.hero.composerWidth}ch`, maxWidth: "100%" }}
          >
            <HintLine
              hints={fillActions(text.hints, label)}
              width={Math.min(
                columns - (sidebarDocked ? config.layout.leftSidebarWidth : 0) - 4,
                config.hero.composerWidth,
              )}
              capitalize
            />
          </div>
        )}
      <div
        ref={root}
        onLayoutChange={(event: DirectLayoutEvent) => setRoom(event.contentRect.height)}
        className={`flex flex-1 min-h-0 w-full flex-col items-center overflow-y-auto ${pad} ${landing ? py(1) : ""}`}
      >
        <div
          // Under the composer the cards share its edges: the composer's own side padding, nothing more.
          className={`flex flex-col max-w-full ${landing ? px(page) : padCard} ${gap}`}
          style={{ width: `${width}ch` }}
        >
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
          {landing && !calmLanding && !config.launch.quiet && directory !== undefined && (
            <InfoLine data={data} directory={directory} />
          )}
          {!landing && ui.show.pluginCards && <PluginCards />}
          {!landing && <HintLine hints={fillActions(text.hints, label)} align="text-left" />}
        </div>
      </div>
    </div>
  );
}
