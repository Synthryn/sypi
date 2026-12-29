import { useEffect, useState, type ComponentType, type ReactElement } from "react";
import type { DirectLayoutEvent } from "@synthryn/sytui";
import type { SettingDefinition } from "../../../config/registry.ts";
import { statuslineConfig, type StatuslineConfig } from "../../../config/domains/statusline.ts";
import { createClientStore, type ClientStore } from "../../../state/client-store.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import type { Theme } from "../../../theme/tokens.ts";
import { Badge, gap } from "../../../ui/index.ts";
import { ToolCard } from "../../tool-cards/card.tsx";
import { ASCII, CONTRAST, DENSITY, THEME } from "./preview.ts";
import type { PanelContext } from "./types.ts";

const swatchCell = (color: string): ReactElement => (
  <div style={{ width: "2ch", backgroundColor: color }} />
);

export function ThemeSwatches({ theme }: { readonly theme: Theme }): ReactElement {
  return (
    <div className="flex flex-row shrink-0">
      {swatchCell(theme.colors.canvas)}
      {swatchCell(theme.colors.raised)}
      {swatchCell(theme.colors.accent)}
    </div>
  );
}

/** The interface's own status bar with staged `statusline.*` settings, fitted to the preview's width. */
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

export function ThemeStatusPreview({
  ctx,
  status,
}: {
  readonly ctx: PanelContext;
  readonly status: ReactElement;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const rawTheme = ctx.page.get(THEME);
  const stagedThemeId = typeof rawTheme === "string" ? rawTheme : theme.id;
  const resolved = ctx.catalog.get(stagedThemeId) ?? theme;
  const density = String(ctx.page.get(DENSITY));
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
        <Badge tone="muted">{density.charAt(0).toUpperCase() + density.slice(1)}</Badge>
        {highContrast ? <Badge tone="info">High contrast</Badge> : null}
        {ascii ? <Badge tone="muted">ASCII</Badge> : null}
      </div>
      {status}
    </div>
  );
}

/** A finished read in a conversation of its own, for the preview to draw the transcript's real card. */
function sampleCall(): ClientStore {
  const client = createClientStore();
  const base = { sessionId: "preview", messageId: "preview", toolCallId: "preview" };
  client.switchSession(base.sessionId);
  client.push(
    { ...base, type: "message.started", seq: 1, role: "assistant" },
    {
      ...base,
      type: "toolcall.started",
      seq: 2,
      name: "read",
      input: JSON.stringify({ path: "src/net/retry.ts" }),
    },
    { ...base, type: "toolcall.output", seq: 3, text: "12  const now = clock.now();" },
    { ...base, type: "toolcall.finished", seq: 4, ok: true },
  );
  client.flush();
  return client;
}

export function ToolCardPreview(): ReactElement {
  const [client] = useState(sampleCall);
  useEffect(() => () => client.dispose(), [client]);
  return (
    <div data-testid="settings-tool-card-preview" className="flex flex-col">
      <ToolCard client={client} toolCallId="preview" kind={undefined} />
    </div>
  );
}
