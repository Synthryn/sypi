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
import {
  ICONS,
  paint,
  renderHud,
  type HudState,
  type HudStyle,
  type UsageReading,
} from "../../../core/tui/statusline/controller.ts";
import type { StatuslineSettings } from "../../../core/tui/statusline/statusline-state.ts";
import { theme } from "../theme/theme.ts";

const MAX_VISIBLE = 10;

export interface StatuslineOrderEditorOptions {
  /** Name of the profile whose statusline.order these edits target. */
  readonly profile: string;
  /** Currently-listed segment ids; empty means the built-in default order. */
  readonly order: readonly string[];
  /** Persist the whitelist; an empty array restores the built-in default. */
  readonly setOrder: (order: readonly string[]) => void;
  /** Live snapshot of the effective statusline toggles + thresholds. The
   *  preview gates the same segments the live HUD gates, so toggling
   *  tempo/usageLimit/etc. is reflected immediately. */
  readonly settings: () => StatuslineSettings;
  /** Active model label for the preview's model cell (`provider/id`). */
  readonly modelName?: string;
  /** Close the submenu, optionally reporting the new segment summary. */
  readonly done: (selectedValue?: string) => void;
}

/** Theme slice the pure HUD renderer needs, bound to the live settings theme. */
const PREVIEW_HUD_STYLE: HudStyle = {
  fg: (color, text) => theme.fg(color, text),
  bg: (bg, text) => theme.bg(bg, text),
};

/** Row label for the settings list: `default` when every segment shows. */
export function statuslineOrderSummary(order: readonly string[]): string {
  const count = effectiveStatuslineOrder(order).length;
  return count === STATUSLINE_ORDER_IDS.length ? "default" : `${count} shown`;
}

/**
 * Statusline segment editor: the 21 configurable ids in a stable list, with the
 * display position of each enabled segment. Enter/click toggles membership,
 * `[`/`]` move the selected segment, `c` restores the built-in default order
 * (an empty whitelist), and every mutation persists through the host seam.
 */
export class StatuslineOrderSubmenu extends Container {
  private readonly profile: string;
  private readonly modelName: string | undefined;
  private readonly setOrder: (order: readonly string[]) => void;
  private readonly done: (selectedValue?: string) => void;
  private readonly settings: () => StatuslineSettings;
  private order: readonly string[];
  private selectedIndex = 0;
  private scrollTop = 0;

  constructor(options: StatuslineOrderEditorOptions) {
    super();
    this.profile = options.profile;
    this.modelName = options.modelName;
    this.order = options.order;
    this.setOrder = options.setOrder;
    this.done = options.done;
    this.settings = options.settings;
  }

  handleInput(data: string): void {
    const keybindings = getKeybindings();
    if (keybindings.matches(data, "tui.select.cancel")) {
      this.close();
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
          "space/enter or click toggles  [ ] move  c restores defaults  esc back",
          width,
          "",
        ),
      ),
      "",
      ...this.previewLines(width),
      "",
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

  /**
   * A live preview of the configured statusline, rendered by the same pure
   * `renderHud` + `paint` path the footer uses. The real order, profile, and
   * model flow in; segments that would otherwise sit empty get representative
   * sample values so every toggle and reorder is immediately visible.
   */
  private previewLines(width: number): string[] {
    const now = Date.now();
    const state = previewHudState(
      this.profile,
      this.modelName,
      this.settings(),
      this.effective(),
      now,
    );
    const rendered = paint(renderHud(state, now, width), PREVIEW_HUD_STYLE).slice(0, 3);
    const count = this.effective().length;
    return [
      theme.fg("dim", `preview · ${count}/${STATUSLINE_ORDER_IDS.length} shown · sample values`),
      ...rendered,
    ];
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
        this.close();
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

  /** Close and report the current order so the settings row refreshes. */
  private close(): void {
    this.done(statuslineOrderSummary(this.order));
  }
}

/**
 * Representative HUD state for the preview: every configurable segment carries
 * a plausible value so toggling any one of them changes the rendered lines.
 * The segment-gating flags (tempo/latency/usageLimit/contextMeter/follow/
 * egress + thresholds) come from the LIVE `StatuslineSettings`, matching the
 * real HUD's profile-gated build — the preview shows exactly what the footer
 * would. Elapsed time derives from `now` so the preview stays deterministic
 * per paint.
 */
function previewHudState(
  profile: string,
  modelName: string | undefined,
  settings: StatuslineSettings,
  order: readonly string[],
  now: number,
): HudState {
  const usage: UsageReading[] = [
    {
      label: "Anthropic",
      icon: ICONS.claude,
      windows: [
        { label: "5h", utilization: 42, resetsAt: now + 45 * 60_000 },
        { label: "7d", utilization: 18 },
      ],
      observedAt: now - 4 * 60_000,
      wasStale: false,
    },
  ];
  return {
    modelName: modelName ?? "no model selected",
    modelIcon: ICONS.claude,
    effort: "medium",
    contextPercent: 42,
    contextWindow: 200_000,
    tokensUp: 12_400,
    tokensDown: 48_100,
    cacheHitPercent: 87,
    costUsd: 1.24,
    tps: 38,
    subagentTps: 12,
    ...(settings.tempo ? { tempo: { ttftMs: 420, tps: 38 } } : {}),
    profile,
    dir: "~/work/sypi",
    branch: "settings-preview",
    unpushed: 2,
    diff: { files: 3, insertions: 24, deletions: 6 },
    sessionStartMs: now - 42 * 60_000,
    ...(settings.latency ? { lastTurnMs: 1_850 } : {}),
    activeAgent: "frontier",
    agentsPill: "2 live",
    usage,
    ...(settings.usageLimit ? { usageLimit: true } : {}),
    ...(settings.follow ? { follow: "src/settings.ts:214" } : {}),
    ...(settings.egress ? { egress: { count: 3, newHost: "api.openai.com" } } : {}),
    ...(settings.contextMeter
      ? { contextMeter: true, contextThresholds: settings.contextThresholds }
      : {}),
    ...(settings.usageThresholdsSet ? { usageThresholds: settings.usageThresholds } : {}),
    order,
  };
}
