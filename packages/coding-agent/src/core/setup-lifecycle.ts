import { statSync } from "node:fs";
import { join } from "node:path";
import { readAtomicStateObject, updateAtomicStateObject, type JsonObject } from "./atomic-state.ts";

export const SETUP_LIFECYCLE_VERSION = 1;
export const SETUP_STEPS = [
  "connection",
  "authentication",
  "model",
  "appearance",
  "defaults",
  "receipt",
] as const;

export type SetupStep = (typeof SETUP_STEPS)[number];
export type SetupAction = "confirm" | "cancel" | "help";
export type SetupInput =
  | { readonly kind: "keyboard"; readonly key: "enter" | "escape" | "?" }
  | { readonly kind: "pointer"; readonly target: "confirm" | "cancel" | "help" };

export interface SetupInteractionContract {
  readonly action: SetupAction;
  readonly keyboard: string;
  readonly pointer: string;
}

export const SETUP_INTERACTION_CONTRACT: readonly SetupInteractionContract[] = [
  { action: "confirm", keyboard: "enter", pointer: "confirm" },
  { action: "cancel", keyboard: "escape", pointer: "cancel" },
  { action: "help", keyboard: "?", pointer: "help" },
];

export const SETUP_SURFACE_TEST_MATRIX = {
  widths: [20, 80, 160] as const,
  motion: ["full", "reduced", "none"] as const,
  colorDepth: ["none", "ansi16", "ansi256", "truecolor"] as const,
};

export interface SetupDraft {
  readonly version: typeof SETUP_LIFECYCLE_VERSION;
  readonly completed: readonly SetupStep[];
}

export interface SetupLifecycleState {
  readonly version: typeof SETUP_LIFECYCLE_VERSION;
  readonly dismissedVersion?: typeof SETUP_LIFECYCLE_VERSION;
  readonly draft?: SetupDraft;
}

export type SetupLifecycleRead =
  | { readonly kind: "missing" }
  | { readonly kind: "ready"; readonly state: SetupLifecycleState }
  | { readonly kind: "invalid"; readonly error: Error };

export interface SetupProgress {
  readonly completed: readonly SetupStep[];
  readonly next: SetupStep | undefined;
  readonly dismissed: boolean;
}

function isSetupStep(value: unknown): value is SetupStep {
  return typeof value === "string" && (SETUP_STEPS as readonly string[]).includes(value);
}

function uniqueSteps(value: readonly SetupStep[]): SetupStep[] {
  return SETUP_STEPS.filter((step) => value.includes(step));
}

function parseState(value: JsonObject): SetupLifecycleState {
  if (value["version"] === 0) {
    const completed = value["completed"];
    if (completed !== undefined && (!Array.isArray(completed) || !completed.every(isSetupStep))) {
      throw new Error("setup lifecycle state has invalid legacy completed steps");
    }
    if (value["dismissed"] !== undefined && typeof value["dismissed"] !== "boolean") {
      throw new Error("setup lifecycle state has an invalid legacy dismissal");
    }
    const draft: SetupDraft | undefined =
      completed === undefined
        ? undefined
        : {
            version: SETUP_LIFECYCLE_VERSION,
            completed: uniqueSteps(completed),
          };
    return value["dismissed"] === true
      ? {
          version: SETUP_LIFECYCLE_VERSION,
          dismissedVersion: SETUP_LIFECYCLE_VERSION,
          ...(draft === undefined ? {} : { draft }),
        }
      : draft === undefined
        ? { version: SETUP_LIFECYCLE_VERSION }
        : { version: SETUP_LIFECYCLE_VERSION, draft };
  }
  if (value["version"] !== SETUP_LIFECYCLE_VERSION) {
    throw new Error("setup lifecycle state has an unsupported version");
  }
  const dismissedVersion = value["dismissedVersion"];
  if (dismissedVersion !== undefined && dismissedVersion !== SETUP_LIFECYCLE_VERSION) {
    throw new Error("setup lifecycle state has an invalid dismissed version");
  }
  const draftValue = value["draft"];
  if (draftValue === undefined) {
    return dismissedVersion === undefined
      ? { version: SETUP_LIFECYCLE_VERSION }
      : { version: SETUP_LIFECYCLE_VERSION, dismissedVersion: SETUP_LIFECYCLE_VERSION };
  }
  if (typeof draftValue !== "object" || draftValue === null || Array.isArray(draftValue)) {
    throw new Error("setup lifecycle state has an invalid draft");
  }
  const draft = draftValue as JsonObject;
  if (
    draft["version"] !== SETUP_LIFECYCLE_VERSION ||
    !Array.isArray(draft["completed"]) ||
    !draft["completed"].every(isSetupStep)
  ) {
    throw new Error("setup lifecycle state has invalid completed steps");
  }
  const normalizedDraft: SetupDraft = {
    version: SETUP_LIFECYCLE_VERSION,
    completed: uniqueSteps(draft["completed"]),
  };
  return dismissedVersion === undefined
    ? { version: SETUP_LIFECYCLE_VERSION, draft: normalizedDraft }
    : {
        version: SETUP_LIFECYCLE_VERSION,
        dismissedVersion: SETUP_LIFECYCLE_VERSION,
        draft: normalizedDraft,
      };
}

function asStoredState(state: SetupLifecycleState): JsonObject {
  return state.draft === undefined
    ? state.dismissedVersion === undefined
      ? { version: SETUP_LIFECYCLE_VERSION }
      : { version: SETUP_LIFECYCLE_VERSION, dismissedVersion: SETUP_LIFECYCLE_VERSION }
    : state.dismissedVersion === undefined
      ? { version: SETUP_LIFECYCLE_VERSION, draft: state.draft }
      : {
          version: SETUP_LIFECYCLE_VERSION,
          dismissedVersion: SETUP_LIFECYCLE_VERSION,
          draft: state.draft,
        };
}

function defaultDraft(): SetupDraft {
  return { version: SETUP_LIFECYCLE_VERSION, completed: [] };
}

function progress(state: SetupLifecycleState): SetupProgress {
  const completed = state.draft?.completed ?? [];
  return {
    completed,
    next: SETUP_STEPS.find((step) => !completed.includes(step)),
    dismissed: state.dismissedVersion === SETUP_LIFECYCLE_VERSION,
  };
}

function readState(path: string): SetupLifecycleRead {
  try {
    const stored = readAtomicStateObject(path);
    return stored === undefined
      ? { kind: "missing" }
      : { kind: "ready", state: parseState(stored) };
  } catch (error) {
    return { kind: "invalid", error: error instanceof Error ? error : new Error(String(error)) };
  }
}

function updateState(
  path: string,
  update: (state: SetupLifecycleState) => SetupLifecycleState,
): SetupLifecycleState {
  const stored = updateAtomicStateObject(path, (current) => {
    const state: SetupLifecycleState =
      current === undefined ? { version: SETUP_LIFECYCLE_VERSION } : parseState(current);
    return asStoredState(update(state));
  });
  return parseState(stored);
}

/** Durable, credential-free setup progress. UI scenes own their individual choice values. */
export class SetupLifecycle {
  readonly path: string;

  constructor(agentDir: string) {
    this.path = join(agentDir, "setup.json");
  }

  read(): SetupLifecycleRead {
    return readState(this.path);
  }

  /** Startup is read-only so resumed and non-TTY sessions can never be blocked by setup. */
  startup(options: {
    readonly isTty: boolean;
    readonly resumed: boolean;
  }): SetupProgress | undefined {
    if (!options.isTty || options.resumed) return undefined;
    const state = this.read();
    if (state.kind === "invalid") return undefined;
    if (state.kind === "missing") return progress({ version: SETUP_LIFECYCLE_VERSION });
    const result = progress(state.state);
    return result.dismissed || result.next === undefined ? undefined : result;
  }

  /** Explicit `/setup` resumes a draft and clears only its prior dismissal marker. */
  resume(): SetupProgress {
    return progress(
      updateState(this.path, (state) => ({
        version: SETUP_LIFECYCLE_VERSION,
        draft: state.draft ?? defaultDraft(),
      })),
    );
  }

  complete(step: SetupStep): SetupProgress {
    return progress(
      updateState(this.path, (state) => {
        const draft = state.draft ?? defaultDraft();
        const next = SETUP_STEPS.find((candidate) => !draft.completed.includes(candidate));
        if (next !== step) throw new Error(`setup lifecycle expected ${next ?? "no further"} step`);
        return {
          version: SETUP_LIFECYCLE_VERSION,
          draft: { version: SETUP_LIFECYCLE_VERSION, completed: [...draft.completed, step] },
        };
      }),
    );
  }

  /** `/setup skip` records dismissal only; it never changes defaults or scene-owned choices. */
  skip(): SetupProgress {
    return progress(
      updateState(this.path, (state) => ({
        version: SETUP_LIFECYCLE_VERSION,
        dismissedVersion: SETUP_LIFECYCLE_VERSION,
        ...(state.draft === undefined ? {} : { draft: state.draft }),
      })),
    );
  }

  /** `/setup restart` requires an explicit confirmation and removes only a valid owned draft. */
  restart(confirmed: boolean): SetupProgress | undefined {
    if (!confirmed) return undefined;
    return progress(updateState(this.path, () => ({ version: SETUP_LIFECYCLE_VERSION })));
  }

  fileMode(): number | undefined {
    try {
      return statSync(this.path).mode & 0o777;
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
        return undefined;
      throw error;
    }
  }
}

export function setupActionForInput(input: SetupInput): SetupAction {
  if (input.kind === "keyboard") {
    return input.key === "enter" ? "confirm" : input.key === "escape" ? "cancel" : "help";
  }
  return input.target;
}
