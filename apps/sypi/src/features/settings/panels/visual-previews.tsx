import { useState, type ComponentType, type ReactElement } from "react";
import type { DirectLayoutEvent } from "sytui";
import type { SettingDefinition } from "../../../config/registry.ts";
import { statuslineConfig, type StatuslineConfig } from "../../../config/domains/statusline.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import type { Theme } from "../../../theme/tokens.ts";
import { Badge, ToolCardFrame, gap } from "../../../ui/index.ts";
import { ASCII, CONTRAST, DENSITY, THEME } from "./preview.ts";
import type { PanelContext } from "./types.ts";

const swatchCell = (color: string): ReactElement => (
  <div style={{ width: "2ch", backgroundColor: color }} />
);

function ThemeSwatches({ theme }: { readonly theme: Theme }): ReactElement {
  return (
    <div className="flex flex-row shrink-0">
      {swatchCell(theme.colors.canvas)}
      {swatchCell(theme.colors.raised)}
      {swatchCell(theme.colors.accent)}
    </div>
  );
}

/**
 * A live miniature status bar reading staged `statusline.*` settings from the page, drawn by the
 * interface's own bar and fitted to the room the preview has, not the window's width.
 */
export function StagedStatusLine({
  ctx,
  bar: Bar,
}: {
  readonly ctx: PanelContext;
  readonly bar: ComponentType<{
    readonly app: PanelContext["app"];
    readonly client: PanelContext["client"];
    readonly settings: StatuslineConfig;
    readonly width?: number;
  }>;
}): ReactElement {
  const settings = statuslineConfig(
    <T,>(definition: SettingDefinition<T>): T =>
      (ctx.page.get(definition.id) ?? definition.default) as T,
  );
  const [room, setRoom] = useState<number>();
  return (
    <div
      className="flex flex-col"
      onLayoutChange={(event: DirectLayoutEvent) => setRoom(event.contentRect.width)}
    >
      <Bar
        app={ctx.app}
        client={ctx.client}
        settings={settings}
        {...(room === undefined ? {} : { width: room })}
      />
    </div>
  );
}

/**
 * Compact live preview for Appearance/Theme tabs: staged theme swatches & display name, active
 * density/accessibility chips, and a live miniature status bar reflecting staged choices.
 */
export function ThemeStatusPreview({
  ctx,
  status,
}: {
  readonly ctx: PanelContext;
  /** The interface's own status line, drawn under the chips. */
  readonly status: ReactElement;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const rawTheme = ctx.page.get(THEME);
  const stagedThemeId = typeof rawTheme === "string" ? rawTheme : theme.id;
  const resolved = ctx.catalog.get(stagedThemeId) ?? theme;
  const density = ctx.page.get(DENSITY) === "compact" ? "Compact" : "Comfortable";
  const highContrast = ctx.page.get(CONTRAST) === true;
  const ascii = ctx.page.get(ASCII) === true;
  return (
    <div data-testid="settings-theme-preview" className="flex flex-col">
      <div className={`flex flex-row flex-wrap items-center ${gap(1)}`}>
        <span className={`${theme.typography.chrome} text-subtle`}>{config.editors.preview}</span>
        <ThemeSwatches theme={resolved} />
        <span className={`${theme.typography.chrome} ${theme.typography.strong} text-ink`}>
          {resolved.name}
        </span>
        <Badge tone="muted">{density}</Badge>
        {highContrast ? <Badge tone="info">High contrast</Badge> : null}
        {ascii ? <Badge tone="muted">ASCII</Badge> : null}
      </div>
      {status}
    </div>
  );
}

/** Live miniature tool card reflecting staged tool-card and appearance settings. */
export function ToolCardPreview(): ReactElement {
  const { theme } = useEnvironment();
  return (
    <ToolCardFrame
      testId="settings-tool-card-preview"
      title="Read"
      arg="src/net/retry.ts"
      added={4}
      removed={1}
      duration="0.2 s"
      status="success"
      defaultOpen
    >
      <span className={`${theme.typography.mono} text-subtle`}>
        {"12  const now = clock.now();"}
      </span>
    </ToolCardFrame>
  );
}
