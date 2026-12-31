import type { ReactElement, ReactNode } from "react";
import type { UiMode } from "../../../slots/registry.ts";
import { Header } from "../../../shell/header.tsx";
import { ComposerFrame } from "../../composer/frame.tsx";
import { CardFrame } from "./preview-frame.tsx";
import { LayoutMap } from "./layout-preview.tsx";
import { MINIMAL_KIT } from "./preview-cli.tsx";
import { Conversation, Field } from "./preview-sample.tsx";
import { StagedStatusLine, ToolCardPreview } from "./visual-previews.tsx";
import { StatusLine } from "../../statusline/view.tsx";
import type { PanelContext } from "./types.ts";

export type PreviewDraw = (ctx: PanelContext) => ReactElement;

/**
 * What an interface draws a preview with: the pieces that differ between interfaces. The chat is
 * not here, because the sample conversation resolves its own turns and cards by the mounted
 * interface; the rest are the interface's own composer, status line and tool cards. A new
 * interface plugs in by adding its kit to `KITS`.
 */
export interface PreviewKit {
  readonly status: PreviewDraw;
  readonly composer: PreviewDraw;
  readonly tools: PreviewDraw;
  readonly layout: PreviewDraw;
  /** The box around a preview; `title` already names the interface. */
  readonly frame: (props: {
    readonly part: string;
    readonly title: string;
    readonly narrow: boolean;
    readonly children: ReactNode;
  }) => ReactElement;
}

const FULL_KIT: PreviewKit = {
  status: (ctx) => <StagedStatusLine ctx={ctx} bar={StatusLine} />,
  composer: (ctx) => (
    <ComposerFrame
      app={ctx.app}
      list={null}
      field={<Field />}
      rowsAt={() => 1}
      draft=""
      pastes={[]}
      notice={undefined}
      running={false}
      onSend={() => undefined}
      onStop={() => undefined}
      boxProps={{}}
    />
  ),
  tools: () => <ToolCardPreview />,
  layout: (ctx) => (
    <>
      <Header app={ctx.app} />
      <LayoutMap />
    </>
  ),
  frame: CardFrame,
};

const KITS: Record<UiMode, PreviewKit> = { full: FULL_KIT, zen: FULL_KIT, minimal: MINIMAL_KIT };

export const previewKit = (mode: UiMode): PreviewKit => KITS[mode];

/** The sample conversation, shared by every kit. */
export const chatDraw: PreviewDraw = () => <Conversation />;
