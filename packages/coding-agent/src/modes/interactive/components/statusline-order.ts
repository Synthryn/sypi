import {
  Container,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
  truncateToWidth,
} from "@synthryn/sypi-tui";
import {
  effectiveStatuslineOrder,
  moveStatuslineSegment,
  STATUSLINE_ORDER_IDS,
  STATUSLINE_SEGMENT_LABELS,
  toggleStatuslineSegment,
} from "../../../core/tui/statusline/statusline-order.ts";
import { theme } from "../theme/theme.ts";

const MAX_VISIBLE = 10;

export interface StatuslineOrderEditorOptions {
  /** Name of the profile whose statusline.order these edits target. */
  readonly profile: string;
  /** Currently-listed segment ids; empty means the built-in default order. */
  readonly order: readonly string[];
  /** Persist the whitelist; an empty array restores the built-in default. */
  readonly setOrder: (order: readonly string[]) => void;
  readonly done: () => void;
}

/** Row label for the settings list: `default` when every segment shows. */
export function statuslineOrderSummary(order: readonly string[]): string {
  const count = effectiveStatuslineOrder(order).length;
  return count === STATUSLINE_ORDER_IDS.length ? "default" : `${count} shown`;
}

/**
 * Statusline segment editor: the 20 configurable ids in a stable list, with the
 * display position of each enabled segment. Enter/click toggles membership,
 * `[`/`]` move the selected segment, `c` restores the built-in default order
 * (an empty whitelist), and every mutation persists through the host seam.
 */
export class StatuslineOrderSubmenu extends Container {
  private readonly profile: string;
  private readonly setOrder: (order: readonly string[]) => void;
  private readonly done: () => void;
  private order: readonly string[];
  private selectedIndex = 0;
  private scrollTop = 0;

  constructor(options: StatuslineOrderEditorOptions) {
    super();
    this.profile = options.profile;
    this.order = options.order;
    this.setOrder = options.setOrder;
    this.done = options.done;
  }

  handleInput(data: string): void {
    const keybindings = getKeybindings();
    if (keybindings.matches(data, "tui.select.cancel")) {
      this.done();
      return;
    }
    if (data === " ") {
      this.toggle();
      return;
    }
    if (data === "[") {
      this.move(-1);
      return;
    }
    if (data === "]") {
      this.move(1);
      return;
    }
    if (data === "c" || data === "C") {
      this.clearOrder();
      return;
    }
    if (keybindings.matches(data, "tui.select.up")) {
      this.moveSelection(-1);
      return;
    }
    if (keybindings.matches(data, "tui.select.down")) {
      this.moveSelection(1);
      return;
    }
    if (keybindings.matches(data, "tui.select.confirm") || data === "\n") {
      this.toggle();
    }
  }

  override render(width: number, context?: RenderContext): string[] {
    const lines = [
      theme.bold(theme.fg("accent", truncateToWidth(`statusline · ${this.profile}`, width, ""))),
      theme.fg(
        "muted",
        truncateToWidth(
          "enter or click toggles  [ ] move  c restores defaults  esc back",
          width,
          "",
        ),
      ),
    ];
    const end = Math.min(this.scrollTop + MAX_VISIBLE, STATUSLINE_ORDER_IDS.length);
    for (let index = this.scrollTop; index < end; index += 1) {
      const id = STATUSLINE_ORDER_IDS[index];
      if (id === undefined) continue;
      const enabled = this.effective().includes(id);
      const position = enabled ? String(this.effective().indexOf(id) + 1).padStart(2, "0") : "--";
      const marker = enabled ? "on" : "off";
      const cursor = index === this.selectedIndex ? theme.fg("accent", "→") : theme.fg("dim", " ");
      const positionText = theme.fg(enabled ? "muted" : "dim", position);
      const nameText =
        index === this.selectedIndex ? theme.bold(theme.fg("text", id)) : theme.fg("text", id);
      const labelText = theme.fg("dim", STATUSLINE_SEGMENT_LABELS[id] ?? "");
      const markerText = theme.fg(enabled ? "success" : "dim", marker);
      lines.push(
        truncateToWidth(
          `${cursor} ${positionText} ${nameText}  ${labelText}   ${markerText}`,
          width,
          "",
        ),
      );
      context?.publish({
        id: `statusline-item-${id}`,
        column: 0,
        row: lines.length - 1,
        width: Math.max(1, width),
        height: 1,
        handlePointer: (intent) => this.handlePointerIntent(index, intent),
      });
    }
    lines.push(theme.fg("dim", `  (${this.selectedIndex + 1}/${STATUSLINE_ORDER_IDS.length})`));
    return lines;
  }

  /** The whitelist the HUD renders from; an empty editor order means defaults. */
  private effective(): readonly string[] {
    return effectiveStatuslineOrder(this.order);
  }

  private persist(next: readonly string[]): void {
    this.order = next;
    this.setOrder([...next]);
  }

  private toggle(): void {
    const id = STATUSLINE_ORDER_IDS[this.selectedIndex];
    if (id === undefined) return;
    this.persist(toggleStatuslineSegment(this.effective(), id));
  }

  private move(delta: -1 | 1): void {
    const id = STATUSLINE_ORDER_IDS[this.selectedIndex];
    if (id === undefined) return;
    this.persist(moveStatuslineSegment(this.effective(), id, delta));
  }

  private clearOrder(): void {
    if (this.order.length === 0) return;
    this.persist([]);
  }

  private moveSelection(delta: -1 | 1): void {
    const last = STATUSLINE_ORDER_IDS.length - 1;
    const next = this.selectedIndex + delta;
    this.selectedIndex = next < 0 ? last : next > last ? 0 : next;
    this.clampScroll();
  }

  private handlePointerIntent(index: number, intent: PointerIntent): void {
    switch (intent.kind) {
      case "hover":
        this.selectedIndex = index;
        this.clampScroll();
        return;
      case "activate":
        this.selectedIndex = index;
        this.toggle();
        return;
      case "dismiss":
        this.done();
        return;
      case "scroll":
        this.moveSelection(intent.delta);
        return;
    }
  }

  private clampScroll(): void {
    if (this.selectedIndex < this.scrollTop) this.scrollTop = this.selectedIndex;
    const end = this.scrollTop + MAX_VISIBLE;
    if (this.selectedIndex >= end) this.scrollTop = this.selectedIndex - MAX_VISIBLE + 1;
  }
}
