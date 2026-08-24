export {
  MAX_COMPOSITE_KEY_LENGTH,
  MAX_COMPOSITE_KEYS,
  MAX_COMPOSITE_TIMEOUT_MS,
  DEFAULT_COMPOSITE_TIMEOUT_MS,
  MAX_ESCAPE_ENTRIES,
  MAX_FOCUS_SCOPES,
  MAX_INTERACTION_BINDINGS,
  MAX_INTERACTION_COMMANDS,
  MAX_INTERACTION_DEPTH,
  MAX_INTERACTION_TARGETS,
} from "./interaction-shared.ts";
export { CommandRegistry, normalizeKeyStroke } from "./interaction-commands.ts";
export {
  compileKeymap,
  formatKeySequence,
  MAX_KEYMAP_LAYERS,
  MAX_KEYMAP_SOURCE_LENGTH,
  MAX_KEYMAP_TOKEN_LENGTH,
  parseKeySequence,
} from "./interaction-keymap-authoring.ts";
export { defineKeymap, formatCanonicalKeySequence } from "./keymap-definition.ts";
export { formatCommandConflict, formatKeySignature } from "./interaction-keymap.ts";
export { CompositeKeyRouter, KeyboardRouter } from "./interaction-keyboard.ts";
export { EventDispatcher, SyntheticInteractionEvent } from "./interaction-events.ts";
export { FocusManager } from "./interaction-focus.ts";
export {
  HitTester,
  PointerRouter,
  quantizeInteractionRect,
  visualLayerRank,
} from "./interaction-pointer.ts";

export type {
  CommandArgumentField,
  CommandArgumentSchema,
  CommandArgumentValue,
  CommandConflictDiagnostic,
  CommandContext,
  CommandDefinition,
  CommandInput,
  CommandInvocation,
  CommandRegistration,
  CommandSource,
  InteractionError,
  InteractionErrorCode,
  InteractionResult,
  KeyBinding,
  KeyModifier,
  KeyStroke,
  PointerBinding,
  PointerButton,
  PointerContactPolicy,
  PointerDevice,
  PointerEventMetadata,
  PointerPhase,
  PointerGesture,
} from "./interaction-shared.ts";
export type {
  CommandKeymapBinding,
  CommandKeymapLayer,
  CommandKeymapInspection,
  CommandLegendMetadata,
  CommandLegendRoute,
  KeymapInspection,
  KeymapLayer,
} from "./interaction-keymap.ts";
export type {
  CompiledKeymap,
  KeymapDocument,
  KeymapInput,
  KeymapCommandSpec,
  KeymapCompileOptions,
  KeymapLayerSpec,
} from "./interaction-keymap-authoring.ts";
export type { CanonicalKeySequence, KeySequenceInput } from "./keymap-definition.ts";
export type {
  CompositeKeyConflictDiagnostic,
  CompositeKeyContract,
  CompositeKeyClock,
  CompositeKeyDiagnostics,
  CompositeKeyContractInspection,
  CompositeKeyInspection,
  CompositeKeyResolution,
  CompositeKeyRouterOptions,
  KeyboardOutcome,
} from "./interaction-keyboard.ts";
export type {
  EventDispatchResult,
  InteractionEventKind,
  InteractionEventPhase,
  InteractionInput,
  InteractionListener,
  InteractionTarget,
  SyntheticEventSnapshot,
} from "./interaction-events.ts";
export type {
  EscapeEntry,
  EscapeEntryKind,
  EscapeOutcome,
  FocusDirection,
  FocusScopeDefinition,
  FocusState,
} from "./interaction-focus.ts";
export type {
  HitRegion,
  HitTestResult,
  InteractionRect,
  PointerOutcome,
  VisualLayer,
} from "./interaction-pointer.ts";
