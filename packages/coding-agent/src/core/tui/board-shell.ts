import type {
  Component,
  RenderContext,
  RenderedBounds,
  RenderedRegion,
  TuiInputLayer,
} from "@synthryn/sypi-tui";
import type { LineBuilder } from "./component.ts";
import type { ComponentOwnership } from "./interaction.ts";
import { clampLines } from "./width.ts";

export type BoardShellPlacement = "anchored" | "centered" | "full";

export type BoardShellState =
  | { readonly kind: "ready" }
  | { readonly kind: "empty"; readonly message?: string }
  | { readonly kind: "loading"; readonly message?: string }
  | { readonly kind: "error"; readonly message: string };

export type BoardShellContent = Component | LineBuilder;
export type BoardShellStateSource = BoardShellState | (() => BoardShellState);

export interface BoardShellOptions {
  readonly title?: string;
  readonly header?: LineBuilder;
  readonly body: BoardShellContent;
  readonly footer?: LineBuilder;
  readonly legend?: LineBuilder;
  readonly state?: BoardShellStateSource;
  readonly empty?: BoardShellContent;
  readonly loading?: BoardShellContent;
  readonly error?: BoardShellContent;
  readonly placement?: BoardShellPlacement;
  readonly minimumBodyRows?: number;
  readonly childOwnership?: ComponentOwnership;
}

export interface BoardShellChromeRows {
  readonly title: number;
  readonly header: number;
  readonly footer: number;
  readonly legend: number;
}

export interface BoardShellRowBudget extends BoardShellChromeRows {
  readonly viewport: number;
  readonly body: number;
}

export interface BoardShellComponent extends Component {
  renderViewport(width: number, rows: number, context?: RenderContext): string[];
}

interface RecordedBounds {
  readonly row: number;
  readonly column: number;
  readonly bounds: RenderedBounds;
  readonly anchor: object | undefined;
}

interface BufferedLines {
  readonly lines: string[];
  replay(row: number, visibleRows: number): void;
}

function columns(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function rows(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** Prioritize title, legend, and a useful body row when every chrome row cannot fit. */
export function resolveBoardShellRowBudget(
  viewportRows: number,
  chrome: BoardShellChromeRows,
  minimumBodyRows = 1,
): BoardShellRowBudget {
  const viewport = rows(viewportRows);
  let remaining = viewport;
  const title = Math.min(rows(chrome.title), remaining);
  remaining -= title;
  const legend = Math.min(rows(chrome.legend), remaining);
  remaining -= legend;
  const bodyFloor = Math.min(rows(minimumBodyRows), remaining);
  remaining -= bodyFloor;
  const header = Math.min(rows(chrome.header), remaining);
  remaining -= header;
  const footer = Math.min(rows(chrome.footer), remaining);
  remaining -= footer;
  return {
    viewport,
    title,
    header,
    body: bodyFloor + remaining,
    footer,
    legend,
  };
}

class ContextRecording {
  readonly regions: RenderedRegion[] = [];
  readonly bounds: RecordedBounds[] = [];
  readonly context: RenderContext;

  constructor() {
    this.context = this.at(0, 0);
  }

  replay(target: RenderContext | undefined, baseRow: number, width: number, height: number): void {
    if (target === undefined || height <= 0) return;
    const origin = target.offset(baseRow);
    for (const region of this.regions) {
      const row = Math.max(0, region.row);
      const column = Math.max(0, region.column);
      const regionHeight = Math.min(region.height - (row - region.row), height - row);
      const regionWidth = Math.min(region.width - (column - region.column), width - column);
      if (regionHeight <= 0 || regionWidth <= 0) continue;
      origin.publish({
        ...region,
        row,
        column,
        width: regionWidth,
        height: regionHeight,
      });
    }
    for (const recorded of this.bounds) {
      if (recorded.row >= height || recorded.column >= width) continue;
      const availableWidth = Math.max(0, width - Math.max(0, recorded.column));
      const availableHeight = Math.max(0, height - Math.max(0, recorded.row));
      const boundedWidth = Math.min(recorded.bounds.width, availableWidth);
      const boundedHeight = Math.min(recorded.bounds.height, availableHeight);
      if (boundedWidth <= 0 || boundedHeight <= 0) continue;
      origin
        .offset(recorded.row, recorded.column)
        .setBounds?.({ width: boundedWidth, height: boundedHeight }, recorded.anchor);
    }
  }

  private at(row: number, column: number): RenderContext {
    return {
      publish: (region): void => {
        this.regions.push({
          ...region,
          row: row + region.row,
          column: column + region.column,
        });
      },
      offset: (moreRows, moreColumns = 0): RenderContext =>
        this.at(row + moreRows, column + moreColumns),
      setBounds: (bounds, anchor): void => {
        this.bounds.push({ row, column, bounds, anchor });
      },
    };
  }
}

function buffered(
  width: number,
  target: RenderContext | undefined,
  render: (context: RenderContext | undefined) => string[],
): BufferedLines {
  const recording = target === undefined ? undefined : new ContextRecording();
  const lines = clampLines(render(recording?.context), width);
  return {
    lines,
    replay: (row, visibleRows): void => recording?.replay(target, row, width, visibleRows),
  };
}

function lineBuffer(
  builder: LineBuilder | undefined,
  width: number,
  context: RenderContext | undefined,
): BufferedLines {
  return builder === undefined
    ? { lines: [], replay: (): void => {} }
    : buffered(width, context, (recording) => builder(width, recording));
}

function componentFor(content: BoardShellContent): Component | undefined {
  return typeof content === "function" ? undefined : content;
}

function stateLine(message: string): LineBuilder {
  return () => [message];
}

export class BoardShell implements BoardShellComponent {
  declare readonly inputLayer: TuiInputLayer | undefined;

  readonly #options: BoardShellOptions;
  #renderedActive: Component | undefined;
  #hasRendered = false;
  #disposed = false;

  constructor(options: BoardShellOptions) {
    this.#options = options;
    const active = (): Component | undefined => this.activeComponent();
    Object.defineProperties(this, {
      cancelClaim: { enumerable: true, get: () => active()?.cancelClaim },
      inputLayer: { enumerable: true, get: () => active()?.inputLayer },
      pointerPolicy: { enumerable: true, get: () => active()?.pointerPolicy },
      wantsKeyRelease: { enumerable: true, get: () => active()?.wantsKeyRelease },
    });
  }

  render(rawWidth: number, context?: RenderContext): string[] {
    const width = columns(rawWidth);
    const content = this.content();
    this.rememberActive(content);
    const sections = [
      this.title(width, context),
      lineBuffer(this.#options.header, width, context),
      this.contentBuffer(content, width, undefined, context),
      lineBuffer(this.#options.footer, width, context),
      lineBuffer(this.#options.legend, width, context),
    ];
    return this.join(sections, 0);
  }

  renderViewport(rawWidth: number, rawRows: number, context?: RenderContext): string[] {
    const width = columns(rawWidth);
    const viewportRows = rows(rawRows);
    if (viewportRows === 0) return [];
    const title = this.title(width, context);
    const header = lineBuffer(this.#options.header, width, context);
    const footer = lineBuffer(this.#options.footer, width, context);
    const legend = lineBuffer(this.#options.legend, width, context);
    const budget = resolveBoardShellRowBudget(
      viewportRows,
      {
        title: title.lines.length,
        header: header.lines.length,
        footer: footer.lines.length,
        legend: legend.lines.length,
      },
      this.#options.minimumBodyRows,
    );
    const content = this.content();
    this.rememberActive(content);
    const placement = this.#options.placement ?? "anchored";
    const body =
      budget.body === 0
        ? { lines: [], replay: (): void => {} }
        : this.contentBuffer(
            content,
            width,
            placement === "centered" ? undefined : budget.body,
            context,
          );
    const bodyLines = body.lines.slice(0, budget.body);
    const visibleBody =
      placement === "full"
        ? [...bodyLines, ...Array<string>(budget.body - bodyLines.length).fill("")]
        : bodyLines;
    const sections: BufferedLines[] = [
      this.visible(title, budget.title),
      this.visible(header, budget.header),
      { lines: visibleBody, replay: (row, visibleRows) => body.replay(row, visibleRows) },
      this.visible(footer, budget.footer),
      this.visible(legend, budget.legend),
    ];
    const naturalRows = sections.reduce((total, section) => total + section.lines.length, 0);
    const leadingRows =
      placement === "centered" ? Math.floor(Math.max(0, viewportRows - naturalRows) / 2) : 0;
    const lines = this.join(sections, leadingRows);
    if (placement === "anchored") return lines;
    return [
      ...Array<string>(leadingRows).fill(""),
      ...lines,
      ...Array<string>(Math.max(0, viewportRows - leadingRows - lines.length)).fill(""),
    ].slice(0, viewportRows);
  }

  handleInput(data: string): void {
    this.activeComponent()?.handleInput?.(data);
  }

  invalidate(): void {
    this.#hasRendered = false;
    for (const component of this.components()) component.invalidate();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if ((this.#options.childOwnership ?? "owned") === "borrowed") return;
    const failures: unknown[] = [];
    for (const component of this.components()) {
      if (component.dispose === undefined) continue;
      try {
        component.dispose();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, "one or more board-shell children failed to dispose");
    }
  }

  private state(): BoardShellState {
    const source = this.#options.state;
    if (source === undefined) return { kind: "ready" };
    return typeof source === "function" ? source() : source;
  }

  private content(): BoardShellContent {
    const state = this.state();
    if (state.kind === "ready") return this.#options.body;
    if (state.kind === "empty") {
      return this.#options.empty ?? stateLine(state.message ?? "nothing here");
    }
    if (state.kind === "loading") {
      return this.#options.loading ?? stateLine(state.message ?? "loading");
    }
    return this.#options.error ?? stateLine(state.message);
  }

  private activeComponent(): Component | undefined {
    return this.#hasRendered ? this.#renderedActive : componentFor(this.content());
  }

  private rememberActive(content: BoardShellContent): void {
    this.#renderedActive = componentFor(content);
    this.#hasRendered = true;
  }

  private components(): ReadonlySet<Component> {
    const components = new Set<Component>();
    for (const content of [
      this.#options.body,
      this.#options.empty,
      this.#options.loading,
      this.#options.error,
    ]) {
      if (content !== undefined) {
        const component = componentFor(content);
        if (component !== undefined) components.add(component);
      }
    }
    return components;
  }

  private title(width: number, context: RenderContext | undefined): BufferedLines {
    return this.#options.title === undefined
      ? { lines: [], replay: (): void => {} }
      : buffered(width, context, () => [this.#options.title ?? ""]);
  }

  private contentBuffer(
    content: BoardShellContent,
    width: number,
    viewportRows: number | undefined,
    context: RenderContext | undefined,
  ): BufferedLines {
    return buffered(width, context, (recording) => {
      if (typeof content === "function") return content(width, recording);
      if (viewportRows !== undefined && content.renderViewport !== undefined) {
        return content.renderViewport(width, viewportRows, recording);
      }
      return content.render(width, recording);
    });
  }

  private visible(buffer: BufferedLines, visibleRows: number): BufferedLines {
    return {
      lines: buffer.lines.slice(0, visibleRows),
      replay: (row, rowsToReplay) => buffer.replay(row, rowsToReplay),
    };
  }

  private join(sections: readonly BufferedLines[], leadingRows: number): string[] {
    const lines: string[] = [];
    let row = leadingRows;
    for (const section of sections) {
      section.replay(row, section.lines.length);
      lines.push(...section.lines);
      row += section.lines.length;
    }
    return lines;
  }
}

/** Compose responsive board rows without taking ownership of modal or panel borders. */
export function boardShell(options: BoardShellOptions): BoardShellComponent {
  return new BoardShell(options);
}
