import { type SetupLifecycle, type SetupProgress } from "./setup-lifecycle.ts";

export type SetupConnectionInput =
  | { readonly kind: "keyboard"; readonly key: "enter" | "escape" | "o" | "r" | "?" }
  | {
      readonly kind: "pointer";
      readonly target: "confirm" | "cancel" | "offline" | "retry" | "help";
    };

export type SetupConnectionAction = "confirm" | "cancel" | "offline" | "retry" | "help";
export type SetupConnectionColorDepth = "truecolor" | "256color" | "16color" | "none";
export type SetupConnectionMotion = "full" | "reduced" | "none";

export const SETUP_CONNECTION_PRESENTATION_MATRIX = {
  widths: [20, 80, 160] as const,
  motion: ["full", "reduced", "none"] as const,
  colorDepth: ["truecolor", "256color", "16color", "none"] as const,
};

export interface SetupProviderModel {
  readonly id: string;
  readonly label: string;
}

export interface SetupProviderCapability {
  readonly id: string;
  readonly label: string;
  readonly configured: boolean;
  readonly canAuthorize: boolean;
  readonly models: readonly SetupProviderModel[];
}

export interface SetupProviderDiscovery {
  discover(options: {
    readonly allowNetwork: boolean;
    readonly signal: AbortSignal;
  }): Promise<readonly SetupProviderCapability[]>;
  authorize(providerId: string, options: { readonly signal: AbortSignal }): Promise<void>;
}

export type SetupConnectionState =
  | { readonly kind: "choice" }
  | { readonly kind: "discovering"; readonly allowNetwork: boolean }
  | { readonly kind: "providers"; readonly providers: readonly SetupProviderCapability[] }
  | {
      readonly kind: "models";
      readonly provider: SetupProviderCapability;
      readonly models: readonly SetupProviderModel[];
    }
  | { readonly kind: "authorizing"; readonly provider: SetupProviderCapability }
  | { readonly kind: "empty"; readonly message: string }
  | { readonly kind: "error"; readonly message: string; readonly allowNetwork: boolean }
  | { readonly kind: "offline"; readonly progress: SetupProgress }
  | { readonly kind: "cancelled" }
  | {
      readonly kind: "configured";
      readonly provider: SetupProviderCapability;
      readonly model: SetupProviderModel;
      readonly progress: SetupProgress;
    };

export interface SetupConnectionPresentation {
  readonly width: number;
  readonly motion: SetupConnectionMotion;
  readonly colorDepth: SetupConnectionColorDepth;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbort(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && "name" in error && error.name === "AbortError"
  );
}

function completeThrough(
  lifecycle: SetupLifecycle,
  last: "authentication" | "model",
): SetupProgress {
  let progress = lifecycle.resume();
  for (const step of ["connection", "authentication", "model"] as const) {
    if (!progress.completed.includes(step)) progress = lifecycle.complete(step);
    if (step === last) break;
  }
  return progress;
}

function modelFacts(provider: SetupProviderCapability): readonly SetupProviderModel[] {
  return provider.models.filter((model) => model.id.trim() !== "" && model.label.trim() !== "");
}

/** Async connection/auth/model state with provider facts injected by the runtime. */
export class SetupConnectionController {
  private readonly lifecycle: SetupLifecycle;
  private readonly discovery: SetupProviderDiscovery;
  private abort: AbortController | undefined;
  private stateValue: SetupConnectionState = { kind: "choice" };

  constructor(lifecycle: SetupLifecycle, discovery: SetupProviderDiscovery) {
    this.lifecycle = lifecycle;
    this.discovery = discovery;
  }

  state(): SetupConnectionState {
    return this.stateValue;
  }

  async discoverOffline(): Promise<SetupConnectionState> {
    return this.discover(false);
  }

  async connectNow(): Promise<SetupConnectionState> {
    return this.discover(true);
  }

  cancel(): SetupConnectionState {
    this.abort?.abort();
    this.abort = undefined;
    this.stateValue = { kind: "cancelled" };
    return this.stateValue;
  }

  configureLater(): SetupConnectionState {
    this.cancel();
    this.stateValue = { kind: "offline", progress: completeThrough(this.lifecycle, "model") };
    return this.stateValue;
  }

  async authorize(providerId: string): Promise<SetupConnectionState> {
    const provider = this.provider(providerId);
    if (provider === undefined)
      return this.fail("provider: selected provider is unavailable", false);
    if (!provider.canAuthorize) return this.fail("provider: authorization is unavailable", false);
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    this.stateValue = { kind: "authorizing", provider };
    try {
      await this.discovery.authorize(provider.id, { signal: abort.signal });
      if (this.abort !== abort) return this.stateValue;
      this.abort = undefined;
      completeThrough(this.lifecycle, "authentication");
      return this.showModels(provider);
    } catch (error) {
      if (this.abort !== abort || isAbort(error)) return this.stateValue;
      this.abort = undefined;
      return this.fail(`provider: authorization failed: ${message(error)}`, false);
    }
  }

  selectConfigured(providerId: string): SetupConnectionState {
    const provider = this.provider(providerId);
    if (provider === undefined || !provider.configured) {
      return this.fail("provider: configured access is unavailable", false);
    }
    completeThrough(this.lifecycle, "authentication");
    return this.showModels(provider);
  }

  selectModel(modelId: string): SetupConnectionState {
    if (this.stateValue.kind !== "models")
      return this.fail("provider: choose a provider before selecting a model", false);
    const model = this.stateValue.models.find((candidate) => candidate.id === modelId);
    if (model === undefined) return this.fail("provider: selected model is unavailable", false);
    const progress = this.lifecycle.complete("model");
    this.stateValue = { kind: "configured", provider: this.stateValue.provider, model, progress };
    return this.stateValue;
  }

  private async discover(allowNetwork: boolean): Promise<SetupConnectionState> {
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    this.stateValue = { kind: "discovering", allowNetwork };
    try {
      const providers = await this.discovery.discover({ allowNetwork, signal: abort.signal });
      if (this.abort !== abort) return this.stateValue;
      this.abort = undefined;
      const available = providers.filter(
        (provider) => provider.id.trim() !== "" && provider.label.trim() !== "",
      );
      this.stateValue =
        available.length === 0
          ? {
              kind: "empty",
              message: allowNetwork
                ? "provider: no providers available; configure later or retry"
                : "provider: no local providers available; connect now or configure later",
            }
          : { kind: "providers", providers: available };
      return this.stateValue;
    } catch (error) {
      if (this.abort !== abort || isAbort(error)) return this.stateValue;
      this.abort = undefined;
      return this.fail(`provider: discovery failed: ${message(error)}`, allowNetwork);
    }
  }

  private provider(providerId: string): SetupProviderCapability | undefined {
    return this.stateValue.kind === "providers"
      ? this.stateValue.providers.find((provider) => provider.id === providerId)
      : undefined;
  }

  private showModels(provider: SetupProviderCapability): SetupConnectionState {
    const models = modelFacts(provider);
    this.stateValue =
      models.length === 0
        ? {
            kind: "empty",
            message:
              "provider: no runtime models available; configure later or choose another provider",
          }
        : { kind: "models", provider, models };
    return this.stateValue;
  }

  private fail(text: string, allowNetwork: boolean): SetupConnectionState {
    this.stateValue = { kind: "error", message: text, allowNetwork };
    return this.stateValue;
  }
}

export function setupConnectionActionForInput(input: SetupConnectionInput): SetupConnectionAction {
  if (input.kind === "pointer") return input.target;
  switch (input.key) {
    case "enter":
      return "confirm";
    case "escape":
      return "cancel";
    case "o":
      return "offline";
    case "r":
      return "retry";
    case "?":
      return "help";
  }
}

/** Compact presentation intentionally has no ANSI when color output is disabled. */
export function renderSetupConnection(
  state: SetupConnectionState,
  presentation: SetupConnectionPresentation,
): readonly string[] {
  const compact = presentation.width < 40;
  const detail = compact ? [] : ["enter/click choose  o later  esc cancel  ? help"];
  switch (state.kind) {
    case "choice":
      return compact
        ? ["model setup", "enter/click begin"]
        : ["model setup", "discover local providers first; connecting is explicit", ...detail];
    case "discovering":
      return [`${state.allowNetwork ? "connecting" : "checking local"} providers`, ...detail];
    case "providers":
      return ["providers", ...state.providers.map((provider) => provider.label), ...detail];
    case "models":
      return ["models", ...state.models.map((model) => model.label), ...detail];
    case "authorizing":
      return [`connecting ${state.provider.label}`, ...detail];
    case "empty":
      return [state.message, ...detail];
    case "error":
      return [state.message, ...detail];
    case "offline":
      return ["model setup deferred", ...detail];
    case "cancelled":
      return ["model setup cancelled", ...detail];
    case "configured":
      return [`model ${state.model.label} selected`, ...detail];
  }
}
