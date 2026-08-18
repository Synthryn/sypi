// Core TUI interfaces and classes

// Autocomplete support
// Components
// Editor component interface (for custom editors)
// Focused input authority
// Fuzzy matching
// Keybindings
// Keyboard input handling. This is the legacy parse/matches model; new code should
// use the InputAuthority/Tui* event set above. @deprecated
// Input buffering for batch splitting
// Terminal interface and implementations
// Terminal colors
// Terminal image support
// Utilities
import { truncateToWidth, visibleWidth } from "./utils.ts";

export {
  type AutocompleteItem,
  type AutocompleteRequestSnapshot,
  type AutocompleteProvider,
  type AutocompleteSuggestions,
  CombinedAutocompleteProvider,
  isAutocompleteItemDisabled,
  type PaletteCandidate,
  type PaletteCandidateKind,
  type PaletteSlashCommand,
  type SlashCommand,
} from "./autocomplete.ts";
export { Box } from "./components/box.ts";
export {
  aggregateTuiActivity,
  type TuiActivityAggregate,
  type TuiActivityAttention,
  type TuiActivityNode,
  type TuiActivityStatus,
} from "./activity-state.ts";
export {
  selectTuiBlocker,
  tuiBlockerPriority,
  type TuiActiveBlocker,
  type TuiBlockerKind,
  type TuiBlockerState,
  type TuiQuestionField,
} from "./blocker-state.ts";
export { CancellableLoader } from "./components/cancellable-loader.ts";
export { Editor, type EditorOptions, type EditorTheme } from "./components/editor.ts";
export { Image, type ImageOptions, type ImageTheme } from "./components/image.ts";
export { Input } from "./components/input.ts";
export {
  Loader,
  type LoaderIndicatorOptions,
  type LoaderMessageRenderer,
  type LoaderMotion,
  type LoaderScheduler,
} from "./components/loader.ts";
export {
  type DefaultTextStyle,
  Markdown,
  type MarkdownOptions,
  type MarkdownTheme,
} from "./components/markdown.ts";
export {
  type SelectItem,
  SelectList,
  type SelectListLayoutOptions,
  type SelectListTheme,
  type SelectListTruncatePrimaryContext,
} from "./components/select-list.ts";
export {
  ScrollView,
  scrollbarGeometry,
  type ScrollViewContent,
  type ScrollbarGeometry,
  type ScrollbarMode,
  type ScrollViewOptions,
  type ScrollViewTheme,
  type VirtualizedLines,
  thumbStartForTopOffset,
  topOffsetForThumbStart,
} from "./components/scroll-view.ts";
export {
  type SettingItem,
  SettingsList,
  type SettingsListTheme,
} from "./components/settings-list.ts";
export {
  createSyPiSettingsSurface,
  SyTuiSettingsSurface,
  SyTuiSettingsSurfaceError,
  type SyTuiSettingsSurfaceDependencies,
  type SyTuiSettingsSurfaceDeadline,
  type SyPiSurfaceSwitchOptions,
  type SyTuiSettingsSurfaceActionOutcome,
  type SyTuiSettingsSurfaceAuthoritativeState,
  type SyTuiSettingsSurfaceErrorCode,
  type SyTuiSettingsSurfaceItem,
  type SyTuiSettingsSurfaceMount,
  type SyTuiSettingsSurfaceMountedApp,
  type SyTuiSettingsSurfaceRecovery,
  type SyTuiSettingsSurfaceOptions,
} from "./sytui-settings-surface.ts";
export { Spacer } from "./components/spacer.ts";
export { Text } from "./components/text.ts";
export { TruncatedText } from "./components/truncated-text.ts";
export { ViewportLayout } from "./components/viewport.ts";
export type {
  EditorComponent,
  EditorDraftSnapshot,
  EditorPasteReference,
} from "./editor-component.ts";
export {
  type CancelClaim,
  type CancelGesture,
  type CancelResolution,
  CancelResolver,
  type CancelRung,
} from "./cancel-resolver.ts";
export {
  decodePointerInput,
  acceptsPointer,
  InputAuthority,
  type InputDispatchResult,
  type PointerPolicy,
  type TuiInputEvent,
  type TuiInputLayer,
  type TuiInputOwner,
  type TuiKeyInputEvent,
  type TuiPointerInputEvent,
} from "./input-authority.ts";
export {
  adaptTuiEventAuthority,
  type TuiEventAuthorityAdapter,
  type TuiEventAuthorityAdapterOptions,
} from "./event-authority-adapter.ts";
export {
  type PointerIntent,
  type RenderContext,
  type RenderedBounds,
  type RenderedRegion,
} from "./pointer-regions.ts";
export { type FuzzyMatch, fuzzyFilter, fuzzyMatch } from "./fuzzy.ts";
export {
  commitTuiTranscriptMessage,
  createTuiFragmentState,
  createTuiTranscriptState,
  reduceTuiFragment,
  reduceTuiTranscriptEvent,
  setTuiFooterProjection,
  tuiTranscriptParts,
  tuiTranscriptText,
  type TuiFooterEvent,
  type TuiFooterMode,
  type TuiFooterProjection,
  type TuiFragmentRecord,
  type TuiFragmentReductionKind,
  type TuiFragmentReductionResult,
  type TuiFragmentState,
  type TuiMessageEndEvent,
  type TuiMessageStartEvent,
  type TuiReplayBarrierEvent,
  type TuiTranscriptEntry,
  type TuiTranscriptEvent,
  type TuiTranscriptFragmentEvent,
  type TuiTranscriptPart,
  type TuiTranscriptReductionKind,
  type TuiTranscriptReductionResult,
  type TuiTranscriptRole,
  type TuiTranscriptState,
  type TuiTranscriptStatus,
  type TuiTranscriptTerminalStatus,
  type TuiTranscriptDraft,
} from "./transcript-state.ts";
export {
  getKeybindings,
  type Keybinding,
  type KeybindingConflict,
  type KeybindingDefinition,
  type KeybindingDefinitions,
  type Keybindings,
  type KeybindingsConfig,
  KeybindingsManager,
  setKeybindings,
  TUI_KEYBINDINGS,
} from "./keybindings.ts";
export {
  decodeKittyPrintable,
  isKeyRelease,
  isKeyRepeat,
  isKittyProtocolActive,
  Key,
  type KeyEventType,
  type KeyId,
  matchesKey,
  parseKey,
  setKittyProtocolActive,
} from "./keys.ts";
export { StdinBuffer, type StdinBufferEventMap, type StdinBufferOptions } from "./stdin-buffer.ts";
export { ProcessTerminal, type Terminal } from "./terminal.ts";
export {
  parseOsc11BackgroundColor,
  parseTerminalColorSchemeReport,
  type RgbColor,
  type TerminalColorScheme,
} from "./terminal-colors.ts";
export {
  allocateImageId,
  type CellDimensions,
  calculateImageRows,
  deleteAllKittyImages,
  deleteKittyImage,
  detectCapabilities,
  encodeITerm2,
  encodeKitty,
  getCapabilities,
  getCellDimensions,
  getGifDimensions,
  getImageDimensions,
  getJpegDimensions,
  getPngDimensions,
  getWebpDimensions,
  hyperlink,
  type ImageDimensions,
  type ImageProtocol,
  type ImageRenderOptions,
  imageFallback,
  renderImage,
  resetCapabilitiesCache,
  setCapabilities,
  setCellDimensions,
  type TerminalCapabilities,
} from "./terminal-image.ts";
export {
  type Component,
  Container,
  CURSOR_MARKER,
  type Focusable,
  isFocusable,
  type OverlayAnchor,
  type OverlayHandle,
  type OverlayMargin,
  type OverlayOptions,
  type OverlayUnfocusOptions,
  type SizeValue,
  TUI,
  type TuiPerformanceSnapshot,
} from "./tui.ts";
export {
  concatVirtualizedLines,
  mapVirtualizedLines,
  virtualizedLinesFromArray,
} from "./virtualized-lines.ts";
export {
  getGraphemeSegmenter,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "./utils.ts";

/** Clamp rendered lines to terminal columns, preserving a safe narrow-width path. */
export function clampLines(lines: readonly string[], width: number): string[] {
  const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  return lines.map((line) =>
    visibleWidth(line) <= columns ? line : truncateToWidth(line, columns, "…"),
  );
}
