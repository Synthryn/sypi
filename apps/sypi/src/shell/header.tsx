import { useSyncExternalStore, type ReactElement } from "react";
import {
  Button as Pressable,
  Menu,
  MenuItem,
  MenuTrigger,
  useRenderContext,
} from "@synthryn/sytui";
import { modelParts } from "../features/effort/status.ts";
import { Slot, useSlots, useUiMode } from "../slots/slot.tsx";
import type { AppStore } from "../state/app-state.ts";
import type { ClientStore } from "../state/client-store.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import {
  Button,
  ChromeButton,
  Icon,
  IconButton,
  formatChord,
  gap,
  px,
  useBarRule,
  useMetrics,
  useShortcut,
} from "../ui/index.ts";
import { useBarHeight } from "../ui/metrics.ts";
import { GemMark } from "./gem-mark.tsx";
import { regionsFor } from "./regions.ts";
import { barBox } from "./responsive.ts";
import { useClientSlice, useShellClient } from "./shell-client.ts";
import { PanelsButton, SIDEBAR_TOGGLE, useDrawn } from "./sidebars.tsx";
import {
  ControlHeight,
  DOUBLE_HEIGHT,
  SMALL_CONTROL,
  contentSized,
  withoutFocusColors,
} from "../ui/control-size.ts";
import { INSET_RING, ROW_FOCUS } from "../ui/surfaces.tsx";
import { MENU_ITEM, MenuPopover } from "../ui/menu.tsx";

/**
 * The header is 2.44 rows around a line of text. Pixels keep the fraction with the text centred;
 * cells cannot, and rounding the halves would spend three rows, so the text takes the second of two.
 * A two-row control on pixels is drawn half a row above its rows, so one row over it centres it.
 */
const HEADER_ROWS = 2.44;

/** Below this width the Settings and Commands buttons drop their label or key. */
const LABELLED_COLUMNS = 76;

function headerBox(
  rows: number,
  touch: boolean,
  pixels: boolean,
  controlRows: 1 | 2,
): { minHeight: string; paddingTop: string; paddingBottom: string } {
  if (touch || rows !== 2) return barBox(rows, touch);
  if (!pixels) return { minHeight: "1rem", paddingTop: "1rem", paddingBottom: "0rem" };
  if (controlRows === 2) return { minHeight: "2rem", paddingTop: "1rem", paddingBottom: "0rem" };
  const pad = `${(HEADER_ROWS - 1) / 2}rem`;
  return { minHeight: "1rem", paddingTop: pad, paddingBottom: pad };
}

// Indexed by the page padding; literals, because the build collects the stylesheet from them.
const HEADER_PAD = ["pl-0 pr-0", "pl-2 pr-0", "pl-4 pr-2", "pl-6 pr-4", "pl-8 pr-6"] as const;

/** Pages that head themselves: the header naming them again would show the title twice. */
const SELF_TITLED = new Set([
  "settings",
  "library",
  "changes-review",
  "instructions",
  "originals",
  "session-replay",
  "todo-board",
  "usage",
  "usage.receipts",
]);

const PAGE_TITLES: Readonly<Record<string, string>> = {
  extensions: "Plugins",
  models: "Models",
  profiles: "Profiles",
  themes: "Themes",
};

const sentence = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

function useActivePageTitle(): string | undefined {
  const { actions } = useEnvironment();
  const slots = useSlots();
  const mode = useUiMode();
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("transcript"),
  );
  const replacement = slots.resolve("transcript", mode).find((item) => item.kind === "replace");
  if (replacement === undefined) return undefined;
  if (SELF_TITLED.has(replacement.owner)) return "";
  // A plugin's page is owned by `plugin:<package>.<page>`: the title it declared, else the package.
  if (replacement.owner.startsWith("plugin:")) {
    const owned = replacement.owner.slice("plugin:".length);
    return actions.get(`page.${owned}`)?.title ?? sentence(owned.slice(0, owned.lastIndexOf(".")));
  }
  return PAGE_TITLES[replacement.owner] ?? sentence(replacement.owner);
}

/** The Full presentation's header. */
export function Header({
  app,
  client: explicitClient,
}: {
  readonly app: AppStore;
  readonly client?: ClientStore;
}): ReactElement {
  const { theme, config, actions, graphics } = useEnvironment();
  const runtime = useStore(app, (state) => state.runtime);
  const prefs = useStore(app, (state) => state.sidebars);
  const client = useShellClient(app, explicitClient);
  const { columns, rows } = useRenderContext().viewport;
  const metrics = useMetrics();
  const height = useBarHeight();
  const tall = height === "double" ? DOUBLE_HEIGHT : "";
  // A drawn rule means the page is laid out in pixels.
  const pixels = useBarRule().rule !== null;
  // A touch-width window spends no gap cells between the buttons, so Commands and its key keep the right edge (each button pads itself).
  const headGap = metrics.touch ? gap(0) : gap(1);
  const narrow = columns < config.responsive.narrowColumns;
  // The gear sits at the very edge, over the header's right padding, and Commands keeps its distance from it.
  const small = columns <= config.responsive.touchColumns;
  const gearAtEdge = config.header.showGear && !small;
  // A window this small gives the row the page padding of a narrow one: every cell counts.
  const pad = HEADER_PAD[small ? Math.min(metrics.page, 1) : metrics.page] ?? HEADER_PAD[0];
  const zen = config.ui.mode === "zen";
  const show = regionsFor(config.layout, columns, rows, false, prefs, zen);
  const leftDrawn = useDrawn("sidebar.left");
  const headerItemsDrawn = useDrawn("header.items");
  const hasLeftSidebar = !zen && (leftDrawn || client !== undefined);
  const showSessionsButton = hasLeftSidebar && !show.left && !narrow;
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

  // Once on screen: the status line's model segment, when drawn, is the model picker.
  const modelInStatus = useStore(app, (state) => state.statusDrawn?.split(",").includes("model"));
  const model =
    config.header.showModel && modelInStatus !== true
      ? modelParts(runtime, config.modelRoles.effortFormat)
      : undefined;

  const { menuButton, menuLabel } = config.responsive;
  const showMenu = menuButton === "always" || (menuButton === "narrow" && narrow);
  const commandsKey = useShortcut("palette.open") ?? formatChord("ctrl+k");
  const titleClass = theme.typography.body;
  // A docked sidebar already shows the selected session; the title would repeat it.
  const paneCovers = useStore(app, (state) => state.paneFullscreen === true);
  const sessionListed = !zen && show.left && !paneCovers && client !== undefined;
  const showSessionTitle =
    pageTitle !== undefined
      ? pageTitle !== ""
      : config.header.showSession && !sessionListed && activeSessionTitle !== undefined;
  const displayTitle = pageTitle ?? activeSessionTitle ?? "";

  // Folded: Sessions, the model, Settings and Plugins share one menu; the panels toggle and Commands stay.
  const overflowItems = [
    ...(hasLeftSidebar && !show.left ? [{ action: SIDEBAR_TOGGLE.left, label: "Sessions" }] : []),
    ...(model !== undefined && model.head !== ""
      ? [{ action: "model.pick", label: model.head }]
      : []),
    ...(config.header.showSettings
      ? [{ action: "settings.open", label: config.header.settingsLabel }]
      : []),
    {
      action: "extensions.open",
      label: PAGE_TITLES["extensions"] ?? "Plugins",
    },
  ].filter((item) => actions.get(item.action) !== undefined);

  return (
    <ControlHeight value={height}>
      <div
        data-testid="app-header"
        className={`flex flex-row items-center shrink-0 ${headGap} ${gearAtEdge ? pad.replace(/pr-\d+/, "pr-0") : pad}`}
        style={headerBox(metrics.headerRows, metrics.touch, pixels, height === "double" ? 2 : 1)}
      >
        {showSessionsButton && (
          <IconButton
            icon="panels"
            variant={show.drawer === "left" ? "secondary" : "quiet"}
            label="Sessions"
            testId="header-sessions"
            onPress={() => void actions.run(SIDEBAR_TOGGLE.left)}
          />
        )}
        {config.header.showMark && <GemMark rows={metrics.markRows} box={metrics.markRows} />}
        {config.header.showTitle && (
          <span className={`shrink-0 pr-col-1 ${titleClass} text-ink`}>{config.labels.title}</span>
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
              size={SMALL_CONTROL}
              aria-label={`Rename session: ${displayTitle}`}
              data-testid="header-session-title"
              onPress={() => {
                if (actions.get("session.rename") !== undefined) {
                  void actions.run("session.rename");
                }
              }}
              // Stretched, so its words share the row of the taller touch controls beside it.
              className={({ isHovered }) =>
                `self-stretch flex flex-row items-center min-w-[4ch] max-w-full rounded-control ${px(1)} ${tall} ${titleClass} text-ink ${graphics ? INSET_RING : ROW_FOCUS} ${
                  isHovered ? "bg-mist" : ""
                }`
              }
            >
              <span className="min-w-0 truncate">{displayTitle}</span>
            </Pressable>
          ))}

        <div className="flex-1 min-w-0" />
        <div
          className={`flex flex-row shrink-0 self-stretch max-w-[60%] items-center justify-end overflow-hidden ${headGap}`}
        >
          {headerItemsDrawn && !narrow && (
            <div className={`flex flex-row items-center shrink-0 ${gap(1)}`}>
              <Slot id="header.items" />
            </div>
          )}
          {!narrow && model !== undefined && model.head !== "" && (
            <Pressable
              variant="quiet"
              size={SMALL_CONTROL}
              aria-label={`Model: ${model.head}`}
              data-testid="header-model"
              onPress={() => void actions.run("model.pick")}
              className={({ defaultClassName, isHovered }) =>
                `${withoutFocusColors(contentSized(defaultClassName))} ${graphics ? INSET_RING : ROW_FOCUS} self-stretch flex flex-row items-center shrink min-w-0 rounded-button pl-col-1 ${tall} ${gap(1)} ${theme.typography.chrome} text-ink ${
                  isHovered ? "bg-mist" : ""
                }`
              }
            >
              <span className="min-w-0 truncate">{model.head}</span>
              {model.tail !== "" && <span className="shrink-0 text-subtle">{model.tail}</span>}
              <Icon name="chevronDown" className="text-subtle" />
            </Pressable>
          )}
        </div>

        {config.header.showSettings && !narrow && (
          <Button
            icon={columns >= LABELLED_COLUMNS ? "sliders" : "settings"}
            iconOnly={columns < LABELLED_COLUMNS}
            variant="quiet"
            label={config.header.settingsLabel}
            testId="header-settings"
            onPress={() => void actions.run("settings.open")}
          />
        )}
        {narrow && overflowItems.length > 0 && (
          <MenuTrigger>
            <IconButton
              icon="more"
              variant="quiet"
              label={config.responsive.overflowLabel}
              testId="header-overflow"
              onPress={() => undefined}
            />
            <MenuPopover placement="bottom end">
              <Menu
                aria-label={config.responsive.overflowLabel}
                className={() => "flex flex-col"}
                onAction={(key) => void actions.run(String(key))}
              >
                {overflowItems.map((item) => (
                  <MenuItem
                    key={item.action}
                    id={item.action}
                    data-testid={`header-overflow-${item.action}`}
                    textValue={item.label}
                    className={() => `${MENU_ITEM} flex-row items-center text-ink`}
                  >
                    {item.label}
                  </MenuItem>
                ))}
              </Menu>
            </MenuPopover>
          </MenuTrigger>
        )}
        <PanelsButton app={app} />
        {showMenu &&
          (narrow ? (
            <IconButton
              icon="menu"
              variant="quiet"
              label={menuLabel}
              testId="header-commands"
              onPress={() => void actions.run("palette.open")}
            />
          ) : (
            <div className={`flex flex-row shrink-0 ${gearAtEdge ? "pr-col-3" : "pr-col-1"}`}>
              <ChromeButton
                icon="command"
                label="Commands"
                ariaLabel={menuLabel}
                testId="header-commands"
                onPress={() => void actions.run("palette.open")}
                {...(columns >= LABELLED_COLUMNS ? { keys: commandsKey } : {})}
              />
            </div>
          ))}
        {gearAtEdge && (
          <IconButton
            icon="settings"
            variant="quiet"
            label="Open settings"
            testId="header-gear"
            onPress={() => void actions.run("settings.open")}
          />
        )}
      </div>
    </ControlHeight>
  );
}
