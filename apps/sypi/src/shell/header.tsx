import { useSyncExternalStore, type ReactElement } from "react";
import { Button as Pressable, useRenderContext } from "sytui";
import { modelParts } from "../features/effort/status.ts";
import { Slot, useSlots, useUiMode } from "../slots/slot.tsx";
import type { AppStore } from "../state/app-state.ts";
import type { ClientStore } from "../state/client-store.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import {
  Chip,
  Icon,
  IconButton,
  IconSlot,
  formatChord,
  gap,
  px,
  useMetrics,
  useShortcut,
} from "../ui/index.ts";
import { GemMark } from "./gem-mark.tsx";
import { regionsFor } from "./regions.ts";
import { useClientSlice, useShellClient } from "./shell-client.ts";
import { PanelsButton, SIDEBAR_TOGGLE, useDrawn } from "./sidebars.tsx";

// Indexed by the page padding; literals, because the build collects the stylesheet from them.
const HEADER_PAD = ["pl-0 pr-0", "pl-2 pr-0", "pl-4 pr-2", "pl-6 pr-4", "pl-8 pr-6"] as const;

const PAGE_TITLES: Readonly<Record<string, string>> = {
  settings: "Settings",
  library: "Sessions",
  extensions: "Plugins",
  models: "Models",
  profiles: "Profiles",
  themes: "Themes",
  "changes-review": "Changes",
};

function useActivePageTitle(): string | undefined {
  const slots = useSlots();
  const mode = useUiMode();
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("transcript"),
  );
  const replacement = slots.resolve("transcript", mode).find((item) => item.kind === "replace");
  if (replacement === undefined) return undefined;
  return PAGE_TITLES[replacement.owner] ?? replacement.owner;
}

/**
 * The Full header: Sessions drawer button (when left sidebar is hidden/collapsed), GemMark,
 * active session/page title (clickable to rename in chat), plugin `header.items`, profile/model
 * chips with chevron, Settings button, persistent right-panel toggle, and `Commands [ctrl+k]`
 * button (folding cleanly to icon-only on narrow viewports). Zero hover tooltips (R3).
 */
export function Header({
  app,
  client: explicitClient,
}: {
  readonly app: AppStore;
  readonly client?: ClientStore;
}): ReactElement {
  const { theme, config, actions } = useEnvironment();
  const runtime = useStore(app, (state) => state.runtime);
  const prefs = useStore(app, (state) => state.sidebars);
  const client = useShellClient(app, explicitClient);
  const { columns, rows } = useRenderContext().viewport;
  const metrics = useMetrics();
  const narrow = columns < config.responsive.narrowColumns;
  const show = regionsFor(config.layout, columns, rows, false, prefs);
  const leftDrawn = useDrawn("sidebar.left");
  const headerItemsDrawn = useDrawn("header.items");
  const hasLeftSidebar = leftDrawn || client !== undefined;
  const showSessionsButton = hasLeftSidebar && !show.left;
  const pageTitle = useActivePageTitle();

  const activeSessionTitle = useClientSlice(
    client,
    (state) => {
      const id = state.activeSessionId;
      if (id === undefined) return "New session";
      const title = state.entities.sessions[id]?.title?.trim() ?? "";
      return title === "" ? "New session" : title;
    },
    undefined,
  );

  const model = config.header.showModel
    ? modelParts(runtime, config.modelRoles.effortFormat)
    : undefined;

  const showProfileChip = config.header.showSession && !narrow && (runtime?.profile ?? "") !== "";
  const { menuButton, menuLabel } = config.responsive;
  const size = metrics.headerRows === 1 ? "compact" : "regular";
  const showMenu = menuButton === "always" || (menuButton === "narrow" && narrow);
  const commandsKey = useShortcut("palette.open") ?? formatChord("ctrl+k");
  const titleClass = `${theme.typography.body} ${theme.typography.strong}`;
  const showSessionTitle = pageTitle !== undefined || activeSessionTitle !== undefined;
  const displayTitle = pageTitle ?? activeSessionTitle ?? "";

  return (
    <div
      data-testid="app-header"
      className={`flex flex-row items-center shrink-0 ${gap(1)} ${HEADER_PAD[metrics.page]}`}
      style={{ minHeight: `${metrics.headerRows}rem` }}
    >
      {showSessionsButton && (
        <IconButton
          icon="panels"
          variant={show.drawer === "left" ? "secondary" : "quiet"}
          size={size}
          tabStop={false}
          label="Sessions"
          testId="header-sessions"
          onPress={() => void actions.run(SIDEBAR_TOGGLE.left)}
        />
      )}
      {config.header.showMark && (
        <GemMark rows={Math.min(config.gem.rows, metrics.headerRows)} box={metrics.headerRows} />
      )}
      {config.header.showTitle && (
        <span className={`shrink-0 pr-2 ${titleClass} text-ink`}>{config.labels.title}</span>
      )}
      {showSessionTitle &&
        (pageTitle !== undefined ? (
          <span
            data-testid="header-page-title"
            className={`min-w-0 truncate ${titleClass} text-ink`}
          >
            {displayTitle}
          </span>
        ) : (
          <Pressable
            variant="quiet"
            size="sm"
            excludeFromTabOrder
            aria-label={`Rename session: ${displayTitle}`}
            data-testid="header-session-title"
            onPress={() => {
              if (actions.get("session.rename") !== undefined) {
                void actions.run("session.rename");
              }
            }}
            className={({ isHovered }) =>
              `flex flex-row items-center min-w-0 max-w-full rounded-control ${px(1)} ${titleClass} text-ink ${
                isHovered ? "bg-mist" : ""
              }`
            }
          >
            <span className="min-w-0 truncate">{displayTitle}</span>
          </Pressable>
        ))}

      <div
        className={`flex flex-row flex-1 min-w-0 items-center justify-end overflow-hidden ${gap(1)}`}
      >
        {headerItemsDrawn && !narrow && (
          <div className={`flex flex-row items-center shrink-0 ${gap(1)}`}>
            <Slot id="header.items" />
          </div>
        )}
        {showProfileChip && runtime !== undefined && (
          <Chip text={runtime.profile} onPress={() => void actions.run("profile.pick")} />
        )}
        {model !== undefined && model.head !== "" && (
          <>
            <Chip
              text={model.head}
              tail={model.tail}
              onPress={() => void actions.run("model.pick")}
            />
            {!narrow && <Icon name="chevronDown" className="text-subtle" />}
          </>
        )}
      </div>

      {config.header.showSettings &&
        !narrow &&
        (columns >= 76 ? (
          <Pressable
            variant="quiet"
            size="sm"
            excludeFromTabOrder
            aria-label={config.header.settingsLabel}
            data-testid="header-settings"
            onPress={() => void actions.run("settings.open")}
            className={({ defaultClassName, isHovered }) =>
              `${defaultClassName ?? ""} flex flex-row items-center shrink-0 rounded-button ${px(1)} ${gap(1)} ${theme.typography.chrome} text-ink ${
                isHovered ? "bg-mist" : ""
              }`
            }
          >
            <IconSlot>
              <Icon name="settings" />
            </IconSlot>
            <span>{config.header.settingsLabel}</span>
          </Pressable>
        ) : (
          <IconButton
            icon="settings"
            variant="quiet"
            size={size}
            tabStop={false}
            label={config.header.settingsLabel}
            testId="header-settings"
            onPress={() => void actions.run("settings.open")}
          />
        ))}
      <PanelsButton app={app} size={size} />
      {showMenu &&
        (narrow ? (
          <IconButton
            icon="menu"
            variant="quiet"
            size={size}
            tabStop={false}
            label={menuLabel}
            testId="header-commands"
            onPress={() => void actions.run("palette.open")}
          />
        ) : (
          <Pressable
            variant="quiet"
            size="sm"
            excludeFromTabOrder
            aria-label={menuLabel}
            data-testid="header-commands"
            onPress={() => void actions.run("palette.open")}
            className={({ defaultClassName, isHovered }) =>
              `${defaultClassName ?? ""} flex flex-row items-center shrink-0 rounded-button ${px(1)} ${gap(1)} ${theme.typography.chrome} text-ink ${
                isHovered ? "bg-mist" : ""
              }`
            }
          >
            <IconSlot>
              <Icon name="menu" />
            </IconSlot>
            <span>Commands</span>
            {columns >= 76 && (
              <span
                className={`shrink-0 ${px(1)} rounded-sm bg-mist ${theme.typography.mono} ${theme.typography.footnote}`}
              >
                {commandsKey}
              </span>
            )}
          </Pressable>
        ))}
    </div>
  );
}
