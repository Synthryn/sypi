/**
 * sypi-core/markdown — compact markdown → terminal-lines renderer.
 * Absorbed into @synthryn/sypi-coding-agent; this root module is a
 * re-export shim so legacy `../../core/*` imports keep resolving.
 */
export {
  paintSpans,
  parseInline,
  parseMarkdown,
  plainFallback,
  plainText,
  renderBlocks,
  renderMarkdown,
  withLinkUrls,
  wrapSpans,
  type MarkdownRenderOptions,
  type MarkdownRenderResult,
  type MdBlock,
  type MdColor,
  type MdListItem,
  type MdSpan,
  type MdStyle,
} from "@synthryn/sypi-coding-agent";
