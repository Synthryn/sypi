// Core TUI interfaces and classes

// Autocomplete support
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
// Components
export { Box } from "./components/box.ts";
export { CancellableLoader } from "./components/cancellable-loader.ts";
export { Editor, type EditorOptions, type EditorTheme } from "./components/editor.ts";
export { Image, type ImageOptions, type ImageTheme } from "./components/image.ts";
export { Input } from "./components/input.ts";
export {
  Loader,
  type LoaderIndicatorOptions,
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
  type SettingItem,
  SettingsList,
  type SettingsListTheme,
} from "./components/settings-list.ts";
export { Spacer } from "./components/spacer.ts";
export { Text } from "./components/text.ts";
export { TruncatedText } from "./components/truncated-text.ts";
export { ViewportLayout } from "./components/viewport.ts";
// Editor component interface (for custom editors)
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
// Focused input authority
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
export { type PointerIntent, type RenderContext, type RenderedRegion } from "./pointer-regions.ts";
// Fuzzy matching
export { type FuzzyMatch, fuzzyFilter, fuzzyMatch } from "./fuzzy.ts";
// Keybindings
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
// Keyboard input handling — the legacy parse/matches model; new code should
// use the InputAuthority/Tui* event set above. @deprecated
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
// Input buffering for batch splitting
export { StdinBuffer, type StdinBufferEventMap, type StdinBufferOptions } from "./stdin-buffer.ts";
// Terminal interface and implementations
export { ProcessTerminal, type Terminal } from "./terminal.ts";
// Terminal colors
export {
  parseOsc11BackgroundColor,
  parseTerminalColorSchemeReport,
  type RgbColor,
  type TerminalColorScheme,
} from "./terminal-colors.ts";
// Terminal image support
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
} from "./tui.ts";
// Utilities
export { sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "./utils.ts";
import { truncateToWidth, visibleWidth } from "./utils.ts";

/** Clamp rendered lines to terminal columns, preserving a safe narrow-width path. */
export function clampLines(lines: readonly string[], width: number): string[] {
  const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  return lines.map((line) =>
    visibleWidth(line) <= columns ? line : truncateToWidth(line, columns, "…"),
  );
}
