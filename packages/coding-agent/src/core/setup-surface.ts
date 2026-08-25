import {
  type SetupLifecycle,
  type SetupProgress,
  SETUP_STEPS,
  type SetupStep,
} from "./setup-lifecycle.ts";

export type SetupSurfaceColorDepth = "truecolor" | "256color" | "16color" | "none";
export type SetupSurfaceMotion = "full" | "reduced" | "none";
export type SetupSurfaceAction =
  | "confirm"
  | "back"
  | "skip"
  | "help"
  | "retry"
  | "next"
  | "previous"
  | "none";
export type SetupSurfaceInput =
  | {
      readonly kind: "keyboard";
      readonly key: "enter" | "escape" | "s" | "?" | "r" | "up" | "down" | "j" | "k";
    }
  | {
      readonly kind: "pointer";
      readonly action: "press" | "wheel" | "move";
      readonly target?: SetupSurfaceAction;
      readonly delta?: -1 | 1;
      readonly shiftKey?: boolean;
    };

export const SETUP_SURFACE_PRESENTATION_MATRIX = {
  widths: [20, 80, 160] as const,
  motion: ["full", "reduced", "none"] as const,
  colorDepth: ["truecolor", "256color", "16color", "none"] as const,
};

const SCENE_TITLE: Readonly<Record<SetupStep, string>> = {
  connection: "Connection",
  authentication: "Authentication",
  model: "Model",
  appearance: "Appearance",
  defaults: "Defaults",
  receipt: "Receipt",
};

export interface SetupSurfacePresentation {
  readonly width: number;
  readonly motion: SetupSurfaceMotion;
  readonly colorDepth: SetupSurfaceColorDepth;
}

export interface SetupSurfaceOptions {
  readonly lifecycle: SetupLifecycle;
  readonly onConfirm?: (scene: SetupStep) => SetupProgress;
  readonly onRetry?: (scene: SetupStep) => void;
}

export interface SetupSurfaceSnapshot {
  readonly scene: SetupStep;
  readonly skipConfirmation: boolean;
  readonly helpOpen: boolean;
  readonly completed: readonly SetupStep[];
}

/** Package-owned setup scene navigator. It has no alternate-screen or extension dependency. */
export class SetupSurface {
  private readonly lifecycle: SetupLifecycle;
  private readonly onConfirm: (scene: SetupStep) => SetupProgress;
  private readonly onRetry: ((scene: SetupStep) => void) | undefined;
  private sceneIndex = 0;
  private skipConfirmation = false;
  private helpOpen = false;

  constructor(options: SetupSurfaceOptions) {
    this.lifecycle = options.lifecycle;
    this.onConfirm = options.onConfirm ?? ((scene) => this.lifecycle.complete(scene));
    this.onRetry = options.onRetry;
    const progress = this.lifecycle.resume();
    this.sceneIndex = Math.max(
      0,
      progress.next === undefined ? SETUP_STEPS.length - 1 : SETUP_STEPS.indexOf(progress.next),
    );
  }

  snapshot(): SetupSurfaceSnapshot {
    const progress = this.lifecycle.resume();
    return {
      scene: SETUP_STEPS[this.sceneIndex] ?? "receipt",
      skipConfirmation: this.skipConfirmation,
      helpOpen: this.helpOpen,
      completed: progress.completed,
    };
  }

  handle(input: SetupSurfaceInput): SetupSurfaceAction {
    const action = setupSurfaceActionForInput(input);
    this.apply(action);
    return action;
  }

  apply(action: SetupSurfaceAction): void {
    if (action === "none") return;
    if (action === "help") {
      this.helpOpen = !this.helpOpen;
      return;
    }
    if (action === "skip") {
      this.skipConfirmation = true;
      return;
    }
    if (action === "back") {
      if (this.skipConfirmation) {
        this.skipConfirmation = false;
        return;
      }
      this.sceneIndex = Math.max(0, this.sceneIndex - 1);
      return;
    }
    if (action === "previous") {
      this.sceneIndex = Math.max(0, this.sceneIndex - 1);
      return;
    }
    if (action === "next") {
      this.sceneIndex = Math.min(SETUP_STEPS.length - 1, this.sceneIndex + 1);
      return;
    }
    const scene = SETUP_STEPS[this.sceneIndex] ?? "receipt";
    if (action === "retry") {
      this.onRetry?.(scene);
      return;
    }
    if (this.skipConfirmation) {
      this.lifecycle.skip();
      this.skipConfirmation = false;
      return;
    }
    const progress = this.onConfirm(scene);
    if (progress.next !== undefined) this.sceneIndex = SETUP_STEPS.indexOf(progress.next);
  }
}

export function setupSurfaceActionForInput(input: SetupSurfaceInput): SetupSurfaceAction {
  if (input.kind === "keyboard") {
    switch (input.key) {
      case "enter":
        return "confirm";
      case "escape":
        return "back";
      case "s":
        return "skip";
      case "?":
        return "help";
      case "r":
        return "retry";
      case "up":
      case "k":
        return "previous";
      case "down":
      case "j":
        return "next";
    }
  }
  if (input.shiftKey === true) return "none";
  if (input.action === "wheel") return input.delta === -1 ? "previous" : "next";
  return input.target ?? "none";
}

export function renderSetupSurface(
  snapshot: SetupSurfaceSnapshot,
  presentation: SetupSurfacePresentation,
): readonly string[] {
  const scene = snapshot.scene;
  const title = SCENE_TITLE[scene];
  const compact = presentation.width < 40;
  if (snapshot.skipConfirmation) {
    return compact
      ? ["skip setup?", "enter skip  esc back"]
      : ["skip setup?", "this records dismissal; settings stay unchanged", "enter skip  esc back"];
  }
  if (snapshot.helpOpen) {
    return compact
      ? ["setup help", "enter confirm  esc back"]
      : [
          "setup help",
          "arrows/jk move  enter/click confirm  r retry  s skip",
          "esc/back returns  shift-click selects terminal text",
        ];
  }
  const status = `step ${SETUP_STEPS.indexOf(scene) + 1}/${SETUP_STEPS.length}`;
  if (compact) return [title, status, "back  skip  confirm"];
  const detail =
    scene === "connection"
      ? "check local providers first; connecting is explicit"
      : scene === "authentication"
        ? "connect a provider or configure later"
        : scene === "model"
          ? "choose only a runtime-reported model"
          : scene === "appearance"
            ? "preview SyPi glyphs; your terminal controls its font"
            : scene === "defaults"
              ? "review global defaults; change them later in settings"
              : "setup receipt";
  return presentation.width < 120
    ? [title, status, detail, "arrows/jk move  enter/click confirm  esc/back  s skip  ? help"]
    : [
        title,
        status,
        detail,
        "wheel navigates; hover follows focus; shift-click keeps terminal selection",
        "enter/click confirm  r retry  esc/back  s skip  ? help",
      ];
}
