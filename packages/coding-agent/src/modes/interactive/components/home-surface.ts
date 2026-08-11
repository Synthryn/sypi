import {
  type Component,
  type PointerIntent,
  type RenderContext,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import type { StarInviteNotice } from "../../../core/star-invite.ts";
import { isPrereleaseVersion } from "../../../core/update-check.ts";
import { theme } from "../theme/theme.ts";
import { renderSessionHint, type SessionHint } from "./session-hints.ts";
import { SynthrynLogoComponent } from "./synthryn-logo.ts";

export type HomeSurfaceAction = "commands" | "settings" | "sessions" | "dismissStar" | "openStar";

interface HomeSurfaceHint {
  readonly action: HomeSurfaceAction;
  readonly label: string;
}

const NARROW_HINTS: readonly HomeSurfaceHint[] = [
  { action: "commands", label: "/ palette" },
  { action: "settings", label: "/settings" },
];

const WIDE_HINTS: readonly HomeSurfaceHint[] = [
  { action: "commands", label: "/ command palette" },
  { action: "settings", label: "/settings" },
  { action: "sessions", label: "/resume" },
];
const PROMPT_STARTER = "Ask anything, edit files, run tools";

export interface HomeSurfaceFacts {
  readonly version: string;
  readonly profile: string;
  readonly model: string;
  readonly skillCount: number;
  readonly hint: SessionHint;
  readonly diagnosticCount?: number;
  readonly updateNotice?: string;
  readonly starNotice?: StarInviteNotice;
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

  handleInput(data: string): void {
    if (this.facts.starNotice === undefined) return;
    if (data === "d") this.onAction?.("dismissStar");
    else if (data === "s") this.onAction?.("openStar");
  }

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
    // The notice block is pre-allocated to two fixed rows whenever either
    // notice can show, so an arriving or dismissed notice never changes the
    // surface height mid-session. Rows stay blank while their notice is absent.
    const hasNotice = facts.updateNotice !== undefined || facts.starNotice !== undefined;
    const noticeRows: string[] = hasNotice
      ? [
          facts.updateNotice === undefined
            ? ""
            : center(theme.fg("dim", facts.updateNotice), columns),
          facts.starNotice === undefined
            ? ""
            : center(theme.fg("dim", facts.starNotice.text), columns),
        ]
      : [];
    const hintRow = narrow ? 3 : 6 + noticeRows.length;
    // A nightly is a dated prerelease; the explicit beta marker keeps a dev
    // build from ever reading as a stable release at a glance.
    const versionText = isPrereleaseVersion(facts.version)
      ? `v${facts.version} (beta)`
      : `v${facts.version}`;
    const lines = narrow
      ? [
          theme.bold(theme.fg("accent", "sypi")),
          theme.fg("muted", truncateToWidth(status, columns, "…")),
          theme.fg("text", PROMPT_STARTER),
          theme.fg("dim", hintLine),
          renderSessionHint(facts.hint),
        ]
      : [
          center(theme.bold(theme.fg("accent", "sypi")), columns),
          center(theme.fg("muted", versionText), columns),
          ...noticeRows,
          "",
          center(theme.fg("text", PROMPT_STARTER), columns),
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
      hintRow + leading,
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
