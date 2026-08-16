import { Box, Markdown, type MarkdownTheme, Spacer, Text } from "@synthryn/sypi-tui";
import type { CompactionSummaryMessage } from "../../../core/messages.ts";
import { toolCardExpandHint } from "../../../core/tui/tool-card.ts";
import { getMarkdownTheme, theme } from "../theme/theme.ts";

/**
 * Component that renders a compaction message with collapsed/expanded state.
 * Uses same background color as custom messages for visual consistency.
 */
export class CompactionSummaryMessageComponent extends Box {
  private expanded = false;
  private message: CompactionSummaryMessage;
  private markdownTheme: MarkdownTheme;

  constructor(
    message: CompactionSummaryMessage,
    markdownTheme: MarkdownTheme = getMarkdownTheme(),
  ) {
    super(1, 1, (t) => theme.bg("customMessageBg", t));
    this.message = message;
    this.markdownTheme = markdownTheme;
    this.updateDisplay();
  }

  setExpanded(expanded: boolean): void {
    this.expanded = expanded;
    this.updateDisplay();
  }

  toggleTranscriptExpansion(): void {
    this.setExpanded(!this.expanded);
  }

  override invalidate(): void {
    super.invalidate();
    this.updateDisplay();
  }

  private updateDisplay(): void {
    this.clear();

    const tokenStr = this.message.tokensBefore.toLocaleString();
    const label = theme.fg("customMessageLabel", theme.bold("[compaction]"));
    this.addChild(new Text(label, 0, 0));
    this.addChild(new Spacer(1));

    if (this.expanded) {
      const header = `**compacted from ${tokenStr} tokens**\n\n`;
      this.addChild(
        new Markdown(header + this.message.summary, 0, 0, this.markdownTheme, {
          color: (text: string) => theme.fg("customMessageText", text),
        }),
      );
    } else {
      this.addChild(
        new Text(
          theme.fg("customMessageText", `compacted from ${tokenStr} tokens (`) +
            theme.fg("dim", toolCardExpandHint()) +
            theme.fg("customMessageText", ")"),
          0,
          0,
        ),
      );
    }
  }
}
