/** Safe terminal UI primitives for optional extensions. */
export {
  Box,
  CancellableLoader,
  Loader,
  Markdown,
  Spacer,
  Text,
  TruncatedText,
} from "@synthryn/sypi-tui";
export type {
  Component,
  DefaultTextStyle,
  LoaderIndicatorOptions,
  LoaderMessageRenderer,
  LoaderMotion,
  LoaderScheduler,
  MarkdownOptions,
  MarkdownTheme,
  TUI,
} from "@synthryn/sypi-tui";
export { box, fitLine, hstack, padTo, vstack } from "./core/tui/layout.ts";
export type {
  Align,
  BoxOptions,
  Column,
  HstackOptions,
  LineBuilder,
  Padding,
} from "./core/tui/layout.ts";
export { span, type Foreground as Fg, type StyledText } from "./core/tui/span.ts";
export { ListSurface, type ListSurfaceOptions, type SurfaceItem } from "./core/tui/list-surface.ts";
export { surfaceComponent, type ListSurfaceComponent } from "./core/tui/list-surface-mount.ts";
