/** Compatibility surface while root styled-text consumers migrate to package ownership. */
export {
  bindTheme as boundTheme,
  legacyBackgroundSpan as bgSpan,
  legacySpan as span,
  legacyStyledWidth as styledWidth,
  renderLegacyStyledText as renderSpans,
} from "../../packages/coding-agent/src/core/tui/span.ts";
export type {
  Background as Bg,
  BoundTheme,
  LegacyStyledSpan as StyledSpan,
  LegacyStyledText as StyledText,
} from "../../packages/coding-agent/src/core/tui/span.ts";
export type { ThemeBg } from "../../packages/coding-agent/src/modes/interactive/theme/theme.ts";
