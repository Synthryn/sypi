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
  type RenderContext,
  type TUI,
} from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { CountdownTimer } from "./countdown-timer.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint, rawKeyHint } from "./keybinding-hints.ts";

export interface ExtensionSelectorOptions {
  tui?: TUI;
  timeout?: number;
  onToggleToolsExpanded?: () => void;
  /** Suppress the internal rules when the component is framed by a card modal. */
  framed?: boolean;
}

export class ExtensionSelectorComponent extends Container {
  /** Narrow frames drop the interleaved spacers and clamp the title and hint
   *  to one line each so the framed list fits an 8-row viewport (20x8).
   *  Wider terminals keep the padded layout. */
  private static readonly COMPACT_MIN_WIDTH = 40;

  private options: string[];
  private selectedIndex = 0;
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
        (s) => this.titleText.setText(theme.fg("accent", theme.bold(`${this.baseTitle} (${s}s)`))),
        () => this.onCancelCallback(),
      );
    }

    this.listContainer = new Container();
    this.addChild(this.listContainer);
    this.addChild(new Spacer(1));
    this.hintText = new Text(
      rawKeyHint("↑↓", "navigate") +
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

  /** Viewport-aware frame for application shells: keep the title anchored at
   *  the top and clip the overflowing tail, so a tall option list never
   *  pushes the title off a short frame. */
  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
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
    for (let i = 0; i < this.options.length; i++) {
      const option = this.options[i];
      if (option === undefined) continue;
      const isSelected = i === this.selectedIndex;
      const text = isSelected
        ? theme.fg("accent", "→ ") + theme.fg("accent", option)
        : `  ${theme.fg("text", option)}`;
      this.listContainer.addChild(new Text(text, 1, 0));
    }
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
