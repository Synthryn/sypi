export const THEME_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "synthryn", label: "Synthryn (default)" },
  { value: "dracula", label: "Dracula" },
  { value: "one-dark", label: "One Dark" },
  { value: "maple", label: "Maple" },
];

export const ANALYTICS_OPTIONS: ReadonlyArray<{ value: boolean; label: string }> = [
  { value: true, label: "share anonymous diagnostics" },
  { value: false, label: "keep diagnostics local" },
];
export const DEFAULT_ANALYTICS_INDEX = 0;

export const PROVIDER_OPTIONS = [
  "use configured provider",
  "connect with API key or browser",
  "choose a known model",
  "continue offline",
] as const;

export const EXIT_OPTIONS = ["resume setup", "skip future setup", "leave setup pending"] as const;

export type SetupScene =
  | "intro"
  | "theme"
  | "analytics"
  | "provider"
  | "providers"
  | "models"
  | "extensions"
  | "auth"
  | "exit";
export type ProviderListKind = "available" | "authorization";

/** The choice scenes in flow order; the step indicator tracks position in this sequence. */
export const SETUP_STEPS: readonly SetupScene[] = [
  "theme",
  "analytics",
  "provider",
  "providers",
  "auth",
  "models",
];

/** Below this width the step indicator collapses from dots to "n/N". */
export const STEP_DOTS_MIN_COLUMNS = 28;
