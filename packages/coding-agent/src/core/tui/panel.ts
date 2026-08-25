import type { RenderContext } from "@synthryn/sypi-tui";
import { card } from "./card.ts";
import {
  type LineBuilder,
  type ManagedComponent,
  type TuiComponentOptions,
  tuiComponent,
} from "./component.ts";
import { fitLine, padTo } from "./layout.ts";
import { span, type BoundTheme, type StyledText } from "./span.ts";

export type PanelContent = readonly StyledText[] | LineBuilder;
export type PanelLegend = string | LineBuilder;

interface PanelBaseOptions {
  readonly title: StyledText;
  readonly status?: StyledText;
  readonly theme: Pick<BoundTheme, "fg" | "bg">;
  readonly surfaceBackground?: (line: string) => string;
}

type PanelContentOptions =
  | { readonly body: PanelContent; readonly content?: never }
  | { readonly body?: never; readonly content: PanelContent };

type PanelFooterOptions =
  | { readonly footer?: PanelLegend; readonly legend?: never }
  | { readonly footer?: never; readonly legend?: PanelLegend };

export type PanelOptions = PanelBaseOptions & PanelContentOptions & PanelFooterOptions;

export type PanelComponentOptions = PanelOptions &
  Pick<TuiComponentOptions, "stateKey" | "handleInput" | "dispose">;

const FRAME_COLUMNS = 4;
const BODY_ROW = 1;
const BODY_COLUMN = 2;

function columnsFor(width: number): number {
  return Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
}

function contentFor(options: PanelOptions): PanelContent {
  return options.body ?? options.content;
}

function renderContent(
  content: PanelContent,
  width: number,
  context: RenderContext | undefined,
): readonly StyledText[] {
  return typeof content === "function"
    ? content(width, context?.offset(BODY_ROW, BODY_COLUMN))
    : content;
}

function legendFor(
  options: PanelOptions,
  width: number,
  context: RenderContext | undefined,
  bodyRows: number,
): string | undefined {
  const legend = options.footer ?? options.legend;
  if (legend === undefined) return undefined;
  const rendered =
    typeof legend === "function"
      ? legend(width, context?.offset(BODY_ROW + bodyRows, BODY_COLUMN))[0]
      : legend;
  return rendered === "" ? undefined : rendered;
}

/** Build a semantic rounded panel whose rows exactly fill the live width. */
export function panel(options: PanelOptions): LineBuilder {
  return (rawWidth, context) => {
    const width = columnsFor(rawWidth);
    const innerWidth = Math.max(1, width - FRAME_COLUMNS);
    const body = renderContent(contentFor(options), innerWidth, context);
    const legend = legendFor(options, innerWidth, context, body.length);
    const lines = card({
      title: span("accent", options.title),
      ...(options.status === undefined ? {} : { status: span("muted", options.status) }),
      body,
      ...(legend === undefined ? {} : { hint: legend }),
      theme: options.theme,
      ...(options.surfaceBackground === undefined
        ? {}
        : { panelBackground: options.surfaceBackground }),
    })(width);
    return lines.map((line) => padTo(fitLine(line, width), width));
  };
}

/** Adapt a panel builder to the shared cached component lifecycle. */
export function panelComponent(options: PanelComponentOptions): ManagedComponent {
  return tuiComponent({
    render: panel(options),
    ...(options.stateKey === undefined ? {} : { stateKey: options.stateKey }),
    ...(options.handleInput === undefined ? {} : { handleInput: options.handleInput }),
    ...(options.dispose === undefined ? {} : { dispose: options.dispose }),
  });
}
