import { SYTUI_CORE_REVISION, type ResourceProfile } from "@sytui/spec";
import type { DeclarativePackageLimits } from "./declarative-types.ts";

export const MANIFEST_REVISION = "0.1";
export const CONTRACT_ID = "sytui.core";
export const CONTRACT_REVISION = SYTUI_CORE_REVISION;
export const CONTRACT_SEMANTIC_HASH =
  "181dd5aee83d75b6c36b63d25e9ac338220f7262b02f6d31e8b591826e2fed26";
export const MAX_STRING_LENGTH = 4_096;
export const MAX_PACKAGE_BYTES = 1_048_576;
export const MAX_THEMES = 32;
export const MAX_TOKEN_SETS = 64;
export const MAX_TOKEN_VALUES = 512;
export const MAX_KEYMAPS = 64;
export const MAX_KEY_BINDINGS = 512;
export const MAX_KEY_SEQUENCE = 8;
export const MAX_RECIPES = 256;
export const MAX_RECIPE_VARIANTS = 32;
export const MAX_ICONS = 512;
export const MAX_ICON_SETS = 64;
export const MAX_SCENE_TEMPLATES = 128;
export const MAX_SCENE_NODES = 1_024;
export const MAX_SCENE_DEPTH = 64;
export const MAX_CAPABILITIES = 256;
export const MAX_PLATFORMS = 64;
export const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
export const VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
export const LICENSE_TOKEN_PATTERN = /^(?:[A-Z][A-Za-z0-9.+-]*|LicenseRef-[A-Za-z0-9.-]+)$/u;
export const RESOURCE_FIELDS = [
  "memoryBytes",
  "stackBytes",
  "executionMicros",
  "hostCallMicros",
  "messageBytes",
  "sceneNodes",
  "sceneDepth",
  "pendingTasks",
  "eventsPerSecond",
  "outputBytes",
  "terminalOperations",
  "writeBoundaries",
  "persistentStateBytes",
  "restartsPerMinute",
] as const satisfies readonly (keyof ResourceProfile)[];
export const PACKAGE_LIMIT_FIELDS = [
  "packageBytes",
  "themes",
  "tokenSets",
  "tokenValues",
  "keymaps",
  "keyBindings",
  "recipes",
  "recipeVariants",
  "iconSets",
  "icons",
  "sceneTemplates",
  "sceneNodes",
] as const;
export const LOADER_OPTION_KEYS = [
  "capabilities",
  "contractRange",
  "devMode",
  "expectedSemanticHash",
  "platform",
  "profile",
  "resourceLimits",
  "supportedContractRange",
] as const;

export const DEFAULT_DECLARATIVE_PACKAGE_LIMITS: DeclarativePackageLimits = Object.freeze({
  packageBytes: MAX_PACKAGE_BYTES,
  themes: MAX_THEMES,
  tokenSets: MAX_TOKEN_SETS,
  tokenValues: MAX_TOKEN_VALUES,
  keymaps: MAX_KEYMAPS,
  keyBindings: MAX_KEY_BINDINGS,
  recipes: MAX_RECIPES,
  recipeVariants: MAX_RECIPE_VARIANTS,
  iconSets: MAX_ICON_SETS,
  icons: MAX_ICONS,
  sceneTemplates: MAX_SCENE_TEMPLATES,
  sceneNodes: MAX_SCENE_NODES,
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 8 * 1024 * 1024,
  executionMicros: 5_000_000,
  hostCallMicros: 1_000_000,
  messageBytes: 1_048_576,
  sceneDepth: MAX_SCENE_DEPTH,
  pendingTasks: 1_024,
  eventsPerSecond: 10_000,
  outputBytes: 4 * 1024 * 1024,
  terminalOperations: 16_384,
  writeBoundaries: 16_384,
  persistentStateBytes: 16 * 1024 * 1024,
  restartsPerMinute: 60,
});
