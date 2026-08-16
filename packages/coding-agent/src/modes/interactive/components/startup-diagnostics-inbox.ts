import {
  type Component,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
  truncateToWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { keyHint } from "./keybinding-hints.ts";

export type StartupDiagnosticSeverity = "error" | "warning" | "info";

export interface StartupDiagnosticAction {
  readonly id: string;
  readonly label: string;
}

export interface StartupDiagnostic {
  readonly id: string;
  readonly severity: StartupDiagnosticSeverity;
  readonly summary: string;
  readonly detail: string;
  readonly action: StartupDiagnosticAction;
}

export interface StartupDiagnosticsInboxOptions {
  readonly onAction?: (diagnostic: StartupDiagnostic) => void;
  readonly onDismiss?: () => void;
}

function columnsFor(width: number): number {
  return Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
}

function severityColor(severity: StartupDiagnosticSeverity): "error" | "warning" | "accent" {
  return severity === "info" ? "accent" : severity;
}

function compactSummary(diagnostics: readonly StartupDiagnostic[]): string {
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === "error").length;
  const warnings = diagnostics.filter((diagnostic) => diagnostic.severity === "warning").length;
  const parts: string[] = [];
  if (errors > 0) parts.push(`${errors} error${errors === 1 ? "" : "s"}`);
  if (warnings > 0) parts.push(`${warnings} warning${warnings === 1 ? "" : "s"}`);
  if (parts.length === 0)
    parts.push(`${diagnostics.length} notice${diagnostics.length === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

function actionHint(action: StartupDiagnosticAction): string {
  if (action.id.startsWith("command:")) return action.id.slice("command:".length);
  if (action.id === "settings" || action.id.startsWith("settings/")) return "/settings";
  return action.label;
}

/**
 * Collapsed by default so recoverable startup faults do not become transcript
 * noise. The idle surface stays passive: its action text names an executable
 * command instead of advertising focus that belongs to the composer.
 */
export class StartupDiagnosticsInboxComponent implements Component {
  private diagnostics: readonly StartupDiagnostic[];
  private selectedIndex = 0;
  private expanded = false;
  private readonly options: StartupDiagnosticsInboxOptions;

  constructor(
    diagnostics: readonly StartupDiagnostic[],
    options: StartupDiagnosticsInboxOptions = {},
  ) {
    this.diagnostics = diagnostics;
    this.options = options;
  }

  setDiagnostics(diagnostics: readonly StartupDiagnostic[]): void {
    const selectedId = this.diagnostics[this.selectedIndex]?.id;
    this.diagnostics = diagnostics;
    const preservedIndex =
      selectedId === undefined
        ? -1
        : diagnostics.findIndex((diagnostic) => diagnostic.id === selectedId);
    this.selectedIndex =
      preservedIndex >= 0
        ? preservedIndex
        : Math.min(this.selectedIndex, Math.max(0, diagnostics.length - 1));
    if (diagnostics.length === 0) this.expanded = false;
  }

  setExpanded(expanded: boolean): void {
    this.expanded = expanded && this.diagnostics.length > 0;
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (this.diagnostics.length === 0) return;
    const keys = getKeybindings();
    if (!this.expanded) {
      if (keys.matches(data, "tui.select.confirm") || data === "\n") this.expanded = true;
      return;
    }
    if (keys.matches(data, "tui.select.cancel")) {
      this.expanded = false;
      this.options.onDismiss?.();
      return;
    }
    if (keys.matches(data, "tui.select.up") || data === "k") {
      this.selectedIndex = Math.max(0, this.selectedIndex - 1);
      return;
    }
    if (keys.matches(data, "tui.select.down") || data === "j") {
      this.selectedIndex = Math.min(this.diagnostics.length - 1, this.selectedIndex + 1);
      return;
    }
    if (keys.matches(data, "tui.select.confirm") || data === "\n") {
      const selected = this.diagnostics[this.selectedIndex];
      if (selected) this.options.onAction?.(selected);
    }
  }

  private handlePointer(index: number | undefined, intent: PointerIntent): void {
    if (intent.kind === "dismiss") {
      if (this.expanded) {
        this.expanded = false;
        this.options.onDismiss?.();
      }
      return;
    }
    if (intent.kind === "scroll") {
      if (!this.expanded || this.diagnostics.length === 0) return;
      this.selectedIndex = Math.min(
        this.diagnostics.length - 1,
        Math.max(0, this.selectedIndex + intent.delta),
      );
      return;
    }
    if (intent.kind === "hover") {
      if (!this.expanded || index === undefined) return;
      this.selectedIndex = Math.min(this.diagnostics.length - 1, Math.max(0, index));
      return;
    }
    if (intent.kind !== "activate") return;
    if (!this.expanded) {
      this.expanded = true;
      return;
    }
    if (index === undefined) return;
    this.selectedIndex = index;
    const selected = this.diagnostics[index];
    if (selected !== undefined) this.options.onAction?.(selected);
  }

  render(width: number, context?: RenderContext): string[] {
    const columns = columnsFor(width);
    if (this.diagnostics.length === 0) return [];
    if (!this.expanded) {
      const first = this.diagnostics[0];
      if (!first) return [];
      const line = `${compactSummary(this.diagnostics)} — ${first.summary} · ${actionHint(first.action)}`;
      context?.publish({
        id: "startup-diagnostics",
        column: 0,
        row: 0,
        width: columns,
        height: 1,
        clickOnly: true,
        handlePointer: (intent) => this.handlePointer(undefined, intent),
      });
      return [
        theme.surface(
          "panelBg",
          theme.fg(severityColor(first.severity), truncateToWidth(line, columns, "…")),
          columns,
        ),
      ];
    }

    const lines = [
      theme.bold(theme.fg("accent", `diagnostics · ${compactSummary(this.diagnostics)}`)),
    ];
    const pointerSpans: Array<{ id: string; index: number; row: number; height: number }> = [];
    for (let index = 0; index < this.diagnostics.length; index += 1) {
      const diagnostic = this.diagnostics[index];
      if (!diagnostic) continue;
      const start = lines.length;
      const selected = index === this.selectedIndex;
      const marker = selected ? ">" : " ";
      const summary = `${marker} ${diagnostic.summary}`;
      lines.push(
        theme.fg(severityColor(diagnostic.severity), truncateToWidth(summary, columns, "…")),
      );
      if (selected) {
        const detailWidth = Math.max(1, columns - 2);
        for (const detail of wrapTextWithAnsi(theme.fg("muted", diagnostic.detail), detailWidth)) {
          lines.push(`  ${truncateToWidth(detail, detailWidth, "…")}`);
        }
        const action = `  ${diagnostic.action.label}`;
        lines.push(theme.fg("accent", truncateToWidth(action, columns, "…")));
      }
      pointerSpans.push({ id: diagnostic.id, index, row: start, height: lines.length - start });
    }
    const legend = `${keyHint("tui.select.up", "select")} · wheel select · ${keyHint("tui.select.confirm", "open remedy")} · click open remedy · ${keyHint("tui.select.cancel", "close")}`;
    lines.push(truncateToWidth(legend, columns, "…"));
    context?.publish({
      id: "startup-diagnostics-surface",
      column: 0,
      row: 0,
      width: columns,
      height: lines.length,
      handlePointer: (intent) => this.handlePointer(undefined, intent),
    });
    context?.publish({
      id: "startup-diagnostics-wheel",
      column: 0,
      row: 0,
      width: columns,
      height: lines.length,
      wheelOnly: true,
      handlePointer: (intent) => this.handlePointer(undefined, intent),
    });
    for (const span of pointerSpans) {
      context?.publish({
        id: `startup-diagnostic-${span.index}`,
        column: 0,
        row: span.row,
        width: columns,
        height: Math.max(1, span.height),
        clickOnly: true,
        activateOnRelease: true,
        captureKey: `startup-diagnostic:${span.id}`,
        handlePointer: (intent) => this.handlePointer(span.index, intent),
      });
      context?.publish({
        id: `startup-diagnostic-${span.index}-hover`,
        column: 0,
        row: span.row,
        width: columns,
        height: Math.max(1, span.height),
        handlePointer: (intent) => this.handlePointer(span.index, intent),
      });
    }
    return lines.map((line) => theme.surface("panelBg", line, columns));
  }
}
