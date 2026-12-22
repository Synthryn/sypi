import { useMemo, useState, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { createActionRegistry } from "../../../actions/registry.ts";
import type { SettingDefinition } from "../../../config/registry.ts";
import { configFromGetter } from "../../../config/schema.ts";
import { useUiMode } from "../../../slots/slot.tsx";
import { useStore } from "../../../state/store.ts";
import { EnvironmentProvider, useEnvironment } from "../../../theme/context.tsx";
import { chatDraw, previewKit, type PreviewKit } from "./preview-kit.tsx";
import { THEME } from "./preview.ts";
import { ThemeStatusPreview } from "./visual-previews.tsx";
import type { PanelContext } from "./types.ts";

/**
 * Draws `children` under the settings as the page would save them, over an empty action registry so
 * a press inside the preview does nothing outside it.
 */
function Staged({ ctx, children }: { ctx: PanelContext; children: ReactElement }): ReactElement {
  const environment = useEnvironment();
  const pending = useStore(ctx.page.state, (state) => state.pending);
  const revision = useStore(ctx.page.state, (state) => state.revision);
  const [actions] = useState(createActionRegistry);
  const config = useMemo(
    () =>
      configFromGetter(
        <T,>(definition: SettingDefinition<T>): T =>
          (ctx.page.get(definition.id) ?? definition.default) as T,
        "",
      ),
    // The page re-reads its staged values whenever either changes.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `pending` and `revision` are invalidation triggers; the page is read through `ctx.page.get`
    [ctx.page, pending, revision],
  );
  const rawTheme = ctx.page.get(THEME);
  const stagedTheme =
    (typeof rawTheme === "string" ? ctx.catalog.get(rawTheme) : undefined) ?? environment.theme;
  return (
    <EnvironmentProvider value={{ ...environment, theme: stagedTheme, config, actions }}>
      {children}
    </EnvironmentProvider>
  );
}

type Draw = (ctx: PanelContext, kit: PreviewKit) => ReactElement;

const PARTS = {
  theme: (ctx, kit) => <ThemeStatusPreview ctx={ctx} status={kit.status(ctx)} />,
  chat: chatDraw,
  composer: (ctx, kit) => kit.composer(ctx),
  layout: (ctx, kit) => kit.layout(ctx),
  "status-line": (ctx, kit) => kit.status(ctx),
  "tool-cards": (ctx, kit) => kit.tools(ctx),
} as const satisfies Record<string, Draw>;

export type PreviewPart = keyof typeof PARTS;

export const VISUAL_PREVIEW_PARTS: readonly PreviewPart[] = [
  "theme",
  "chat",
  "composer",
  "layout",
  "status-line",
  "tool-cards",
];

/**
 * Inline live visual preview mounted at the top of visual Settings tabs, reading staged values
 * live from `page.get()` and drawn with the mounted interface's own kit (Full, Minimal). Collapses
 * on narrow viewports so rows stay first.
 */
export function LivePreview({
  ctx,
  part,
}: {
  readonly ctx: PanelContext;
  readonly part: PreviewPart;
}): ReactElement {
  const { config } = useEnvironment();
  const mode = useUiMode();
  const kit = previewKit(mode);
  const { columns } = useRenderContext().viewport;
  const narrow = columns < Math.max(config.responsive.narrowColumns, 64);
  const title = `${config.editors.preview} · ${mode[0]?.toUpperCase() ?? ""}${mode.slice(1)}`;
  const Frame = kit.frame;
  return (
    <Frame part={part} title={title} narrow={narrow}>
      <Staged ctx={ctx}>{PARTS[part](ctx, kit)}</Staged>
    </Frame>
  );
}
