/**
 * sypi-core/tui/diff — the themed split/unified diff view. Absorbed into
 * @synthryn/sypi-coding-agent; this root module is a re-export shim so legacy
 * `../../core/*` imports keep resolving.
 */
export {
  SPLIT_MIN_WIDTH,
  diffBody,
  langFromPath,
  parseDiffLine,
  tokenize,
  type DiffLine,
  type LangSpec,
  type Span,
  type SpanKind,
} from "@synthryn/sypi-coding-agent";
