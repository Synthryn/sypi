import { modelParts } from "../features/effort/status.ts";
import type { ReactElement } from "react";
import { useRenderContext } from "sytui";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { IconButton } from "../ui/button.tsx";
import { useMetrics } from "../ui/metrics.ts";
import { gap } from "../ui/space.ts";
import { Chip } from "../ui/surfaces.tsx";
import { GemMark } from "./gem-mark.tsx";
import { PanelsButton } from "./sidebars.tsx";

// Indexed by the page padding; literals, because the build collects the stylesheet from them.
const HEADER_PAD = ["pl-0 pr-0", "pl-2 pr-0", "pl-4 pr-2", "pl-6 pr-4", "pl-8 pr-6"] as const;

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
  const narrow = columns < config.responsive.narrowColumns;
  const model = config.header.showModel
    ? modelParts(runtime, config.modelRoles.effortFormat)
    : undefined;
  // Each chip opens the picker that changes it.
  const chips = [
    // The tabs and the transcript already name the session on a narrow window.
    config.header.showSession && !narrow
      ? { head: runtime?.profile ?? "", tail: "", action: "profile.pick" }
      : undefined,
    model === undefined ? undefined : { ...model, action: "model.pick" },
  ].flatMap((chip) => (chip === undefined || chip.head === "" ? [] : [chip]));
  const { menuButton, menuLabel } = config.responsive;
  // A one-row header holds one-row buttons; a phone's tap targets (the kit) stay tall.
  const size = metrics.headerRows === 1 ? "compact" : "regular";
  const menu = menuButton === "always" || (menuButton === "narrow" && narrow);
  // One-row text: a taller line box cannot be centred on the grid in a three-row header.
  const title = `${theme.typography.body} ${theme.typography.strong}`;
  return (
    <div
      className={`flex flex-row items-center shrink-0 ${gap(1)} ${HEADER_PAD[metrics.page]}`}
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
          <Chip
            key={chip.action}
            text={chip.head}
            tail={chip.tail}
            onPress={() => void actions.run(chip.action)}
          />
        ))}
      </div>
      <PanelsButton app={app} size={size} />
      {menu && (
        <IconButton
          icon="menu"
          variant="quiet"
          size={size}
          tabStop={false}
          label={menuLabel}
          onPress={() => void actions.run("palette.open")}
        />
      )}
      {config.header.showSettings && (
        <IconButton
          icon="settings"
          variant="quiet"
          size={size}
          tabStop={false}
          label={config.header.settingsLabel}
          onPress={() => void actions.run("settings.open")}
        />
      )}
    </div>
  );
}
