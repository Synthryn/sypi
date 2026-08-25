/**
 * Generic selector component for extensions.
 * Displays a list of string options with keyboard navigation.
 */

import {
  Container,
  getKeybindings,
  Spacer,
  Text,
  type Component,
  type PointerIntent,
  type RenderContext,
  type TUI,
} from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { CountdownTimer } from "./countdown-timer.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint, rawKeyHint } from "./keybinding-hints.ts";

/** One option row that publishes its own pointer region when rendered. */
class OptionRowText extends Text {
  private readonly regionId: string;
  private readonly onPointer: (intent: PointerIntent) => void;

  constructor(text: string, regionId: string, onPointer: (intent: PointerIntent) => void) {
    super(text, 1, 0);
    this.regionId = regionId;
    this.onPointer = onPointer;
  }

  override render(width: number, context?: RenderContext): string[] {
    const lines = super.render(width);
    context?.publish({
      id: this.regionId,
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: Math.max(1, lines.length),
      activateOnRelease: true,
      handlePointer: this.onPointer,
    });
    return lines;
  }
}

export interface ExtensionSelectorOptions {
  tui?: TUI;
  timeout?: number;
  onToggleToolsExpanded?: () => void;
  /** Suppress the internal rules when the component is framed by a card modal. */
  framed?: boolean;
}

export class ExtensionSelectorComponent extends Container {
  readonly pointerPolicy = "full" as const;
  /** Narrow frames drop the interleaved spacers and clamp the title and hint
   *  to one line each so the framed list fits an 8-row viewport (20x8).
   *  Wider terminals keep the padded layout. */
  private static readonly COMPACT_MIN_WIDTH = 40;

  private options: string[];
  private selectedIndex = 0;
  /** Option rows the current viewport can show; plain render() shows all. */
  private maxVisibleRows = Number.POSITIVE_INFINITY;
  /** Measured non-list rows per width; title changes invalidate it. */
  private chromeHeight: { width: number; lines: number } | undefined;
  private listContainer: Container;
  private onSelectCallback: (option: string) => void;
  private onCancelCallback: () => void;
  private titleText: Text;
  private hintText: Text;
  private topBorder: DynamicBorder;
  private bottomBorder: DynamicBorder;
  private baseTitle: string;
  private countdown: CountdownTimer | undefined;
  private onToggleToolsExpanded: (() => void) | undefined;

  constructor(
    title: string,
    options: string[],
    onSelect: (option: string) => void,
    onCancel: () => void,
    opts?: ExtensionSelectorOptions,
  ) {
    super();

    this.options = options;
    this.onSelectCallback = onSelect;
    this.onCancelCallback = onCancel;
    this.onToggleToolsExpanded = opts?.onToggleToolsExpanded;
    this.baseTitle = title;

    this.topBorder = new DynamicBorder();
    this.bottomBorder = new DynamicBorder();
    const framed = opts?.framed === true;
    if (!framed) {
      this.addChild(this.topBorder);
      this.addChild(new Spacer(1));
    }

    this.titleText = new Text(theme.fg("accent", theme.bold(title)), 1, 0);
    this.addChild(this.titleText);
    this.addChild(new Spacer(1));

    if (opts?.timeout && opts.timeout > 0 && opts.tui) {
      this.countdown = new CountdownTimer(
        opts.timeout,
        opts.tui,
        (s) => {
          this.titleText.setText(theme.fg("accent", theme.bold(`${this.baseTitle} (${s}s)`)));
          // The longer title can wrap differently, changing the chrome height
          this.chromeHeight = undefined;
        },
        () => this.onCancelCallback(),
      );
    }

    this.listContainer = new Container();
    this.addChild(this.listContainer);
    this.addChild(new Spacer(1));
    this.hintText = new Text(
      rawKeyHint("↑↓/wheel", "navigate") +
        "  " +
        rawKeyHint("click", "select") +
        "  " +
        keyHint("tui.select.confirm", "select") +
        "  " +
        keyHint("tui.select.cancel", "cancel"),
      1,
      0,
    );
    this.addChild(this.hintText);
    this.addChild(new Spacer(1));
    if (!framed) {
      this.addChild(this.bottomBorder);
    }

    this.updateList();
  }

  override render(width: number, context?: RenderContext): string[] {
    return width < ExtensionSelectorComponent.COMPACT_MIN_WIDTH
      ? this.renderCompact(width, context)
      : super.render(width, context);
  }

  /** Viewport-aware frame for application shells: window the option list to
   *  the rows left after the title/hint chrome, so the selection stays visible
   *  and the key legend is never the first row lost on short frames. */
  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    if (this.chromeHeight?.width !== width) {
      const listLines = this.listContainer.render(width).length;
      this.chromeHeight = { width, lines: this.render(width).length - listLines };
    }
    const nextVisibleRows = Math.max(1, rows - this.chromeHeight.lines);
    if (nextVisibleRows !== this.maxVisibleRows) {
      this.maxVisibleRows = nextVisibleRows;
      this.updateList();
    }
    const lines = this.render(width, context);
    return lines.length > rows ? lines.slice(0, rows) : lines;
  }

  /** Narrow layout: border + title + list + hint + border with no spacers and
   *  single-line title/hint, so the full frame fits short viewports. */
  private renderCompact(width: number, context?: RenderContext): string[] {
    const lines: string[] = [];
    const push = (child: Component): void => {
      const childLines = child.render(width, context?.offset(lines.length));
      for (const line of childLines) lines.push(line);
    };
    push(this.topBorder);
    const titleLines = this.titleText.render(width);
    const firstTitleLine = titleLines[0];
    if (firstTitleLine !== undefined) lines.push(firstTitleLine);
    for (const line of this.listContainer.render(width, context?.offset(lines.length)))
      lines.push(line);
    const hintLines = this.hintText.render(width);
    const firstHintLine = hintLines[0];
    if (firstHintLine !== undefined) lines.push(firstHintLine);
    push(this.bottomBorder);
    return lines;
  }

  private updateList(): void {
    this.listContainer.clear();
    const total = this.options.length;
    if (total === 0) {
      this.listContainer.addChild(new Text(theme.fg("dim", "  no extensions available"), 1, 0));
      return;
    }
    const windowed = total > this.maxVisibleRows;
    // A windowed list gives one row to the scroll indicator.
    const visibleCount = windowed ? Math.max(1, this.maxVisibleRows - 1) : total;
    const startIndex = Math.max(
      0,
      Math.min(this.selectedIndex - Math.floor(visibleCount / 2), total - visibleCount),
    );
    const endIndex = Math.min(startIndex + visibleCount, total);
    for (let i = startIndex; i < endIndex; i++) {
      const option = this.options[i];
      if (option === undefined) continue;
      const isSelected = i === this.selectedIndex;
      const text = isSelected
        ? theme.fg("accent", "→ ") + theme.fg("accent", option)
        : `  ${theme.fg("text", option)}`;
      const index = i;
      this.listContainer.addChild(
        new OptionRowText(text, `extension-option-${index}`, (intent) =>
          this.handleOptionPointer(index, intent),
        ),
      );
    }
    if (startIndex > 0 || endIndex < total) {
      this.listContainer.addChild(
        new Text(theme.fg("dim", `  (${this.selectedIndex + 1}/${total})`), 1, 0),
      );
    }
  }

  private handleOptionPointer(index: number, intent: PointerIntent): void {
    switch (intent.kind) {
      case "hover":
        this.setSelectedIndex(index);
        return;
      case "activate": {
        this.setSelectedIndex(index);
        const selected = this.options[index];
        if (selected !== undefined) this.onSelectCallback(selected);
        return;
      }
      case "dismiss":
        this.onCancelCallback();
        return;
      case "scroll":
        this.setSelectedIndex(this.selectedIndex + intent.delta);
        return;
      case "drag":
        return;
    }
  }

  private setSelectedIndex(index: number): void {
    this.selectedIndex = Math.max(0, Math.min(index, Math.max(0, this.options.length - 1)));
    this.updateList();
  }

  handleInput(keyData: string): void {
    const kb = getKeybindings();
    if (kb.matches(keyData, "app.tools.expand")) {
      this.onToggleToolsExpanded?.();
    } else if (kb.matches(keyData, "tui.select.up") || keyData === "k") {
      this.selectedIndex = Math.max(0, this.selectedIndex - 1);
      this.updateList();
    } else if (kb.matches(keyData, "tui.select.down") || keyData === "j") {
      this.selectedIndex = Math.min(Math.max(0, this.options.length - 1), this.selectedIndex + 1);
      this.updateList();
    } else if (kb.matches(keyData, "tui.select.confirm") || keyData === "\n") {
      const selected = this.options[this.selectedIndex];
      if (selected) this.onSelectCallback(selected);
    } else if (kb.matches(keyData, "tui.select.cancel")) {
      this.onCancelCallback();
    }
  }

  dispose(): void {
    this.countdown?.dispose();
  }
}
