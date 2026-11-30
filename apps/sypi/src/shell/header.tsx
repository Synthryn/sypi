import { modelParts } from "../features/effort/status.ts";
import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { IconButton } from "../ui/button.tsx";
import { useMetrics } from "../ui/metrics.ts";
import { useShortcut } from "../ui/shortcut.ts";
import { gap } from "../ui/space.ts";
import { Chip } from "../ui/surfaces.tsx";
import { GemMark } from "./gem-mark.tsx";
import { PanelsButton } from "./sidebars.tsx";

/**
 * The header: the mark and the title at the left, the session and model as chips and the menu,
 * panels and settings icon buttons at the right, every part centred on one line. Three rows tall
 * (the height of a button), one row in a short window.
 */
export function Header({ app }: { readonly app: AppStore }): ReactElement {
  const { theme, config, actions } = useEnvironment();
  const runtime = useStore(app, (state) => state.runtime);
  const { columns } = useRenderContext().viewport;
  const metrics = useMetrics();
  const menuKey = useShortcut("palette.open");
  const settingsKey = useShortcut("settings.open");
  const narrow = columns < config.responsive.narrowColumns;
  const model = config.header.showModel
    ? modelParts(runtime, config.modelRoles.effortFormat)
    : undefined;
  const chips = [
    // The tabs and the transcript already name the session on a narrow window.
    config.header.showSession && !narrow ? { head: runtime?.profile ?? "", tail: "" } : undefined,
    model,
  ].flatMap((chip) => (chip === undefined || chip.head === "" ? [] : [chip]));
  const { menuButton, menuLabel } = config.responsive;
  // A one-row header holds one-row buttons; a phone's tap targets (the kit) stay tall.
  const size = metrics.headerRows === 1 ? "compact" : "regular";
  const menu = menuButton === "always" || (menuButton === "narrow" && narrow);
  // One-row text: a taller line box cannot be centred on the grid in a three-row header.
  const title = `${theme.typography.body} ${theme.typography.strong}`;
  return (
    <div
      className={`flex flex-row items-center shrink-0 bg-surface ${gap(1)} pl-${metrics.page * 2} pr-${Math.max(0, metrics.page - 1) * 2}`}
      style={{ minHeight: `${metrics.headerRows}rem` }}
    >
      {config.header.showMark && (
        <GemMark rows={Math.min(config.gem.rows, metrics.headerRows)} box={metrics.headerRows} />
      )}
      {config.header.showTitle && (
        <span className={`shrink-0 pr-2 ${title} text-ink`}>{config.labels.title}</span>
      )}
      <div
        className={`flex flex-row flex-1 min-w-0 items-center justify-end overflow-hidden ${gap(1)}`}
      >
        {chips.map((chip) => (
          <Chip key={chip.head + chip.tail} text={chip.head} tail={chip.tail} />
        ))}
      </div>
      <PanelsButton app={app} size={size} />
      {menu && (
        <IconButton
          icon="menu"
          variant="secondary"
          size={size}
          tabStop={false}
          label={menuLabel}
          shortcut={menuKey}
          onPress={() => void actions.run("palette.open")}
        />
      )}
      {config.header.showSettings && (
        <IconButton
          icon="settings"
          variant="secondary"
          size={size}
          tabStop={false}
          label={config.header.settingsLabel}
          shortcut={settingsKey}
          onPress={() => void actions.run("settings.open")}
        />
      )}
    </div>
  );
}
