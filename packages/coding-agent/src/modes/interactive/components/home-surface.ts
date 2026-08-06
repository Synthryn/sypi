import {
  type Component,
  type PointerIntent,
  type RenderContext,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { renderSessionHint, type SessionHint } from "./session-hints.ts";
import { SynthrynLogoComponent } from "./synthryn-logo.ts";

export type HomeSurfaceAction = "commands" | "settings" | "sessions";

interface HomeSurfaceHint {
  readonly action: HomeSurfaceAction;
  readonly label: string;
}

const NARROW_HINTS: readonly HomeSurfaceHint[] = [
  { action: "commands", label: "/ commands" },
  { action: "settings", label: "/settings" },
];

const WIDE_HINTS: readonly HomeSurfaceHint[] = [
  ...NARROW_HINTS,
  { action: "sessions", label: "/resume" },
];

export interface HomeSurfaceFacts {
  readonly version: string;
  readonly profile: string;
  readonly model: string;
  readonly skillCount: number;
  readonly hint: SessionHint;
  readonly diagnosticCount?: number;
  readonly updateNotice?: string;
}

function columnsFor(width: number): number {
  return Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
}

function center(value: string, width: number): string {
  const clipped = truncateToWidth(value, width, "");
  return `${" ".repeat(Math.max(0, Math.floor((width - visibleWidth(clipped)) / 2)))}${clipped}`;
}

function hintText(hints: readonly HomeSurfaceHint[], separator: string): string {
  return hints.map((hint) => hint.label).join(separator);
}

function skillLabel(count: number): string {
  return `${count} ${count === 1 ? "skill" : "skills"}`;
}

/**
 * Idle session surface. Deliberately exposes only next useful facts, not the
 * loader inventory that produced them.
 */
export class HomeSurfaceComponent implements Component {
  private facts: HomeSurfaceFacts;
  private readonly onAction: ((action: HomeSurfaceAction) => void) | undefined;
  private readonly logo = new SynthrynLogoComponent();

  constructor(facts: HomeSurfaceFacts, onAction?: (action: HomeSurfaceAction) => void) {
    this.facts = facts;
    this.onAction = onAction;
  }

  setFacts(facts: HomeSurfaceFacts): void {
    this.facts = facts;
  }

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    const columns = columnsFor(width);
    const facts = this.facts;
    const diagnostic =
      facts.diagnosticCount && facts.diagnosticCount > 0
        ? ` · ${facts.diagnosticCount} needs review`
        : "";
    const status = `${facts.profile} · ${facts.model} · ${skillLabel(facts.skillCount)}${diagnostic}`;
    const narrow = columns < 40;
    const hints = narrow ? NARROW_HINTS : WIDE_HINTS;
    const separator = narrow ? " " : " · ";
    const hintsText = hintText(hints, separator);
    const hintLine = narrow ? hintsText : center(hintsText, columns);
    const lines = narrow
      ? [
          theme.bold(theme.fg("accent", "sypi")),
          theme.fg("muted", truncateToWidth(status, columns, "…")),
          theme.fg("text", "type a request"),
          theme.fg("dim", hintLine),
          renderSessionHint(facts.hint),
        ]
      : [
          center(theme.bold(theme.fg("accent", "sypi")), columns),
          center(theme.fg("muted", `v${facts.version}`), columns),
          ...(facts.updateNotice === undefined
            ? []
            : [center(theme.fg("dim", facts.updateNotice), columns)]),
          "",
          center(theme.fg("text", "type a request to start"), columns),
          center(theme.fg("muted", status), columns),
          theme.fg("dim", hintLine),
          center(renderSessionHint(facts.hint), columns),
        ];
    // The gem mark draws above the wordmark on image-capable terminals and
    // is otherwise absent, so the text surface never depends on it. Its
    // rows carry escape sequences, so they bypass the panel paint; the
    // spacer row keeps the painted text block visually separate.
    const logoLines = narrow ? [] : this.logo.render(columns);
    const leading = logoLines.length > 0 ? logoLines.length + 1 : 0;
    const body = leading > 0 ? [...logoLines, "", ...lines] : lines;
    const painted = body.map((line, index) =>
      index < logoLines.length ? line : theme.surfaceFor("panel", line, columns),
    );
    this.publishHints(
      context,
      (narrow ? 3 : 5) + leading,
      Math.max(0, hintLine.indexOf(hintsText)),
      hints,
      separator.length,
    );
    return painted;
  }

  private publishHints(
    context: RenderContext | undefined,
    row: number,
    startColumn: number,
    hints: readonly HomeSurfaceHint[],
    separatorWidth: number,
  ): void {
    if (context === undefined || this.onAction === undefined) return;
    let column = startColumn;
    for (const hint of hints) {
      context.publish({
        id: `home-${hint.action}`,
        column,
        row,
        width: visibleWidth(hint.label),
        height: 1,
        handlePointer: (intent) => this.handlePointer(hint.action, intent),
      });
      column += visibleWidth(hint.label) + separatorWidth;
    }
  }

  private handlePointer(action: HomeSurfaceAction, intent: PointerIntent): void {
    if (intent.kind === "activate") this.onAction?.(action);
  }
}
