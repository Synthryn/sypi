/**
 * Login/logout flows for interactive mode: provider pickers, auth-type
 * selection, OAuth/API-key dialogs, and post-login model selection.
 * Extracted from interactive-mode.ts; talks back through LoginFlowHost.
 */

import type { AuthEvent, AuthPrompt } from "@synthryn/sypi-ai";
import type { Api, Model } from "@synthryn/sypi-ai/compat";
import type { Component, TUI } from "@synthryn/sypi-tui";
import type { ModelRuntime } from "../../core/model-runtime.ts";
import { defaultModelPerProvider } from "../../core/model-resolver.ts";
import type { AuthStatus } from "../../core/provider-composer.ts";
import { mountFramedOverlay, type OverlayHost } from "../../core/tui/overlay.ts";
import { LoginDialogComponent } from "./components/login-dialog.ts";
import {
  AuthMethodSelectorComponent,
  type AuthMethodSelectorOption,
  type AuthSelectorProvider,
  OAuthSelectorComponent,
} from "./components/oauth-selector.ts";
import { theme } from "./theme/theme.ts";

export function isUnknownModel(model: Model<Api> | undefined): boolean {
  return (
    !!model && model.provider === "unknown" && model.id === "unknown" && model.api === "unknown"
  );
}

/**
 * `AuthStatus.source` is an internal enum; the picker shows whatever it is given,
 * so the snake_case members have to become prose before they reach a row.
 */
const AUTH_SOURCE_LABELS: Readonly<Record<NonNullable<AuthStatus["source"]>, string>> = {
  stored: "stored credential",
  runtime: "session key",
  environment: "environment",
  fallback: "extension key",
  models_json_key: "models.json key",
  models_json_command: "models.json command",
};

function hasDefaultModelProvider(
  providerId: string,
): providerId is keyof typeof defaultModelPerProvider {
  return providerId in defaultModelPerProvider;
}

function loginMethodLegend(width: number): string[] {
  if (width < 28) return ["↑↓ enter esc"];
  if (width < 54) return ["↑↓/wheel · enter/click · esc"];
  return ["↑↓/wheel move · enter/click select · esc close"];
}

/** What the login flows need from interactive mode. All accessors are live. */
export interface LoginFlowHost {
  readonly ui: TUI;
  modelRuntime(): ModelRuntime;
  currentModel(): Model<Api> | undefined;
  setModel(model: Model<Api>): Promise<void>;
  overlay(): OverlayHost;
  showStatus(message: string): void;
  showError(message: string): void;
  /** Swap the composer slot for a dialog surface and focus it. */
  mountEditorSurface(component: Component): void;
  /** Restore the composer editor into its slot and focus it. */
  restoreEditor(): void;
  updateEditorBorderColor(): void;
  updateAvailableProviderCount(): void;
  warnAboutAnthropicSubscriptionAuth(model?: Model<Api>): Promise<void>;
}

export class LoginFlow {
  private readonly host: LoginFlowHost;

  constructor(host: LoginFlowHost) {
    this.host = host;
  }

  getLoginProviderOptions(authType?: "oauth" | "api_key"): AuthSelectorProvider[] {
    const options: AuthSelectorProvider[] = [];
    const modelRuntime = this.host.modelRuntime();
    for (const provider of modelRuntime.getProviders()) {
      const authStatus = modelRuntime.getProviderAuthStatus(provider.id);
      const statusSource =
        authStatus.label ??
        (authStatus.source === undefined ? undefined : AUTH_SOURCE_LABELS[authStatus.source]);
      const status = authStatus.configured
        ? {
            type: modelRuntime.isUsingOAuth(provider.id)
              ? ("oauth" as const)
              : ("api_key" as const),
            ...(statusSource === undefined ? {} : { source: statusSource }),
          }
        : undefined;
      if ((!authType || authType === "oauth") && provider.auth.oauth) {
        options.push({
          id: provider.id,
          name: provider.name,
          authType: "oauth",
          method: provider.auth.oauth,
          ...(status === undefined ? {} : { status }),
        });
      }
      if ((!authType || authType === "api_key") && provider.auth.apiKey) {
        options.push({
          id: provider.id,
          name: provider.name,
          authType: "api_key",
          method: provider.auth.apiKey,
          ...(status === undefined ? {} : { status }),
        });
      }
    }
    return options.toSorted((a, b) => a.name.localeCompare(b.name));
  }

  private async getLogoutProviderOptions(): Promise<AuthSelectorProvider[]> {
    const modelRuntime = this.host.modelRuntime();
    return (await modelRuntime.listCredentials())
      .map(({ providerId, type }) => ({
        id: providerId,
        name: modelRuntime.getProvider(providerId)?.name ?? providerId,
        authType: type,
        status: { type, source: "stored credential" },
      }))
      .toSorted((a, b) => a.name.localeCompare(b.name));
  }

  private findLoginProviderOptions(providerRef: string): AuthSelectorProvider[] {
    const normalizedProviderRef = providerRef.trim().toLowerCase();
    if (!normalizedProviderRef) {
      return [];
    }

    return this.getLoginProviderOptions().filter(
      (provider) =>
        provider.id.toLowerCase() === normalizedProviderRef ||
        provider.name.toLowerCase() === normalizedProviderRef,
    );
  }

  async handleLoginCommand(providerRef?: string): Promise<void> {
    await this.host.modelRuntime().getAvailable();
    if (!providerRef) {
      this.showLoginAuthTypeSelector();
      return;
    }

    const providerOptions = this.findLoginProviderOptions(providerRef);
    if (providerOptions.length === 1) {
      const providerOption = providerOptions[0];
      if (providerOption !== undefined) {
        await this.startProviderLogin(providerOption);
      }
      return;
    }

    if (providerOptions.length > 1) {
      const providerIds = new Set(providerOptions.map((provider) => provider.id));
      if (providerIds.size === 1) {
        this.showLoginAuthTypeSelector(providerOptions);
        return;
      }
    }

    this.showLoginProviderSelector(undefined, providerRef);
  }

  private async startProviderLogin(providerOption: AuthSelectorProvider): Promise<void> {
    if (providerOption.authType === "oauth") {
      await this.showLoginDialog(providerOption.id, providerOption.name);
    } else if (providerOption.method?.login) {
      await this.showApiKeyLoginDialog(providerOption.id, providerOption.name);
    } else {
      this.showAmbientAuthDialog(providerOption);
    }
  }

  private showLoginAuthTypeSelector(providerOptions?: AuthSelectorProvider[]): void {
    const availableProviders = providerOptions ?? this.getLoginProviderOptions();
    const oauthProvider = providerOptions?.find((provider) => provider.authType === "oauth");
    const apiKeyProvider = providerOptions?.find((provider) => provider.authType === "api_key");
    const oauthLoginLabel =
      oauthProvider?.method && "loginLabel" in oauthProvider.method
        ? oauthProvider.method.loginLabel
        : undefined;
    const subscriptionLabel = oauthLoginLabel ?? "sign in with an account";
    const apiKeyLabel = "sign in with an API key";
    const availableAuthTypes = new Set(availableProviders.map((provider) => provider.authType));
    const options: AuthMethodSelectorOption[] = [];
    if (availableAuthTypes.has("oauth")) {
      options.push({
        id: "oauth",
        label: subscriptionLabel,
        description: oauthProvider?.method?.name ?? "use a provider account or subscription",
      });
    }
    if (availableAuthTypes.has("api_key")) {
      options.push({
        id: "api_key",
        label: apiKeyLabel,
        description: apiKeyProvider?.method?.name ?? "use an API key or provider credentials",
      });
    }

    if (options.length === 0) {
      this.host.showStatus("no login methods available");
      return;
    }

    if (providerOptions && options.length === 1) {
      const providerOption = providerOptions[0];
      if (providerOption) {
        void this.startProviderLogin(providerOption);
      }
      return;
    }

    const title = providerOptions?.[0]
      ? `select authentication method for ${providerOptions[0].name}`
      : "select authentication method";
    const controller = mountFramedOverlay<undefined>(
      this.host.overlay(),
      (_tui, _theme, _keybindings, done) =>
        new AuthMethodSelectorComponent(
          title,
          options,
          (authType) => {
            if (authType !== "oauth" && authType !== "api_key") return;
            done(undefined);
            if (providerOptions) {
              const providerOption = providerOptions.find(
                (provider) => provider.authType === authType,
              );
              if (providerOption) {
                void this.startProviderLogin(providerOption);
              }
              return;
            }
            this.showLoginProviderSelector(authType);
          },
          () => done(undefined),
        ),
      {
        title: "login",
        size: "normal",
        legend: loginMethodLegend,
        cancelValue: () => undefined,
      },
    );
    void controller.result.catch((error: unknown) => {
      this.host.showError(error instanceof Error ? error.message : String(error));
    });
  }

  private showLoginProviderSelector(
    authType?: AuthSelectorProvider["authType"],
    initialSearchInput?: string,
  ): void {
    const providerOptions = this.getLoginProviderOptions(authType);
    if (providerOptions.length === 0) {
      const message =
        authType === "oauth"
          ? "no subscription providers available"
          : authType === "api_key"
            ? "no API key providers available"
            : "no login providers available";
      this.host.showStatus(message);
      return;
    }

    // Fullscreen catalog over the transcript: every provider/auth-type row with
    // search, badges and configured markers. Selecting a row starts that
    // provider's login directly; escape closes back to the editor (or the
    // auth-type step when this picker was entered from it).
    const controller = mountFramedOverlay<undefined>(
      this.host.overlay(),
      (_tui, _theme, _keybindings, done) =>
        new OAuthSelectorComponent(
          "login",
          providerOptions,
          async (providerId, selectedAuthType) => {
            done(undefined);

            const providerOption = providerOptions.find(
              (provider) => provider.id === providerId && provider.authType === selectedAuthType,
            );
            if (!providerOption) {
              return;
            }

            await this.startProviderLogin(providerOption);
          },
          () => {
            done(undefined);
            if (authType) {
              this.showLoginAuthTypeSelector();
            } else {
              this.host.ui.requestRender();
            }
          },
          initialSearchInput,
          { fullscreen: true },
        ),
      {
        title: "login",
        size: "fullscreen",
        legend: () => ["↑↓/wheel move · type to filter · enter/click configure · esc close"],
        cancelValue: () => undefined,
      },
    );
    void controller.result.catch((error: unknown) => {
      this.host.showError(error instanceof Error ? error.message : String(error));
    });
  }

  async showOAuthSelector(mode: "login" | "logout"): Promise<void> {
    if (mode === "login") {
      this.showLoginAuthTypeSelector();
      return;
    }

    const providerOptions = await this.getLogoutProviderOptions();
    if (providerOptions.length === 0) {
      this.host.showStatus(
        "no stored credentials to remove; /logout only removes credentials saved by /login; environment variables and models.json config are unchanged",
      );
      return;
    }

    // Centered card modal, matching the /login picker family.
    const controller = mountFramedOverlay<undefined>(
      this.host.overlay(),
      (_tui, _theme, _keybindings, done) =>
        new OAuthSelectorComponent(
          mode,
          providerOptions,
          async (providerId: string) => {
            done(undefined);

            const providerOption = providerOptions.find((provider) => provider.id === providerId);
            if (!providerOption) {
              return;
            }

            try {
              await this.host.modelRuntime().logout(providerOption.id);
              this.host.updateAvailableProviderCount();
              const message =
                providerOption.authType === "oauth"
                  ? `logged out of ${providerOption.name}`
                  : `removed stored API key for ${providerOption.name}; environment variables and models.json config are unchanged`;
              this.host.showStatus(message);
            } catch (error: unknown) {
              this.host.showError(
                `logout failed: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          },
          () => done(undefined),
        ),
      {
        title: "logout",
        size: "normal",
        legend: () => ["↑↓/wheel move · enter/click remove · esc close"],
        cancelValue: () => undefined,
      },
    );
    void controller.result.catch((error: unknown) => {
      this.host.showError(error instanceof Error ? error.message : String(error));
    });
  }

  private async completeProviderAuthentication(
    providerId: string,
    providerName: string,
    authType: "oauth" | "api_key",
    previousModel: Model<Api> | undefined,
  ): Promise<void> {
    await this.host.modelRuntime().getAvailable();

    const actionLabel =
      authType === "oauth" ? `logged in to ${providerName}` : `saved API key for ${providerName}`;

    let selectedModel: Model<Api> | undefined;
    let selectionError: string | undefined;
    if (isUnknownModel(previousModel)) {
      const availableModels = await this.host.modelRuntime().getAvailable();
      const providerModels = availableModels.filter((model) => model.provider === providerId);
      if (!hasDefaultModelProvider(providerId)) {
        selectionError = `${actionLabel}, but no default model is configured for provider "${providerId}"; use /model to select a model`;
      } else if (providerModels.length === 0) {
        selectionError = `${actionLabel}, but no models are available for that provider; use /model to select a model`;
      } else {
        const defaultModelId = defaultModelPerProvider[providerId];
        selectedModel = providerModels.find((model) => model.id === defaultModelId);
        if (!selectedModel) {
          selectionError = `${actionLabel}, but its default model "${defaultModelId}" is not available; use /model to select a model`;
        } else {
          try {
            await this.host.setModel(selectedModel);
          } catch (error: unknown) {
            selectedModel = undefined;
            const errorMessage = error instanceof Error ? error.message : String(error);
            selectionError = `${actionLabel}, but selecting its default model failed: ${errorMessage}; use /model to select a model`;
          }
        }
      }
    }

    this.host.updateAvailableProviderCount();
    this.host.updateEditorBorderColor();
    if (selectedModel) {
      this.host.showStatus(
        `${actionLabel}; selected ${selectedModel.id}; credentials saved to the active profile`,
      );
      void this.host.warnAboutAnthropicSubscriptionAuth(selectedModel);
    } else {
      this.host.showStatus(`${actionLabel}; credentials saved to the active profile`);
      if (selectionError) {
        this.host.showError(selectionError);
      } else {
        void this.host.warnAboutAnthropicSubscriptionAuth();
      }
    }
  }

  private showAmbientAuthDialog(providerOption: AuthSelectorProvider): void {
    const dialog = new LoginDialogComponent(
      this.host.ui,
      providerOption.id,
      () => this.host.restoreEditor(),
      providerOption.name,
      `${providerOption.name} setup`,
    );
    dialog.showInfo(
      `${providerOption.method?.name ?? "authentication"} is configured outside SyPi`,
      [],
      true,
    );

    this.host.mountEditorSurface(dialog);
  }

  private async showApiKeyLoginDialog(providerId: string, providerName: string): Promise<void> {
    const previousModel = this.host.currentModel();

    const dialog = new LoginDialogComponent(
      this.host.ui,
      providerId,
      (_success, _message) => {
        // Completion handled below
      },
      providerName,
    );

    if (providerId === "amazon-bedrock") {
      dialog.showDetails([
        theme.fg("text", "you can also use an AWS profile, IAM keys, or role-based credentials"),
        theme.fg("muted", "use /login to configure credentials"),
      ]);
    }

    this.host.mountEditorSurface(dialog);

    try {
      await this.loginProvider(dialog, providerId, "api_key");
      this.host.restoreEditor();
      await this.completeProviderAuthentication(providerId, providerName, "api_key", previousModel);
    } catch (error: unknown) {
      this.host.restoreEditor();
      const errorMsg = error instanceof Error ? error.message : String(error);
      if (errorMsg !== "Login cancelled") {
        this.host.showError(`failed to save API key for ${providerName}: ${errorMsg}`);
      }
    }
  }

  private async showAuthSelect(prompt: Extract<AuthPrompt, { type: "select" }>): Promise<string> {
    const options = prompt.options.map(({ id, label, description }) => ({
      id,
      label,
      ...(description === undefined ? {} : { description }),
    }));
    const controller = mountFramedOverlay<string | undefined>(
      this.host.overlay(),
      (_tui, _theme, _keybindings, done) =>
        new AuthMethodSelectorComponent(
          prompt.message,
          options,
          (id) => done(id),
          () => done(undefined),
        ),
      {
        title: "login",
        size: "normal",
        legend: loginMethodLegend,
        cancelValue: () => undefined,
      },
    );
    const cancelOverlay = (): void => controller.cancel();
    prompt.signal?.addEventListener("abort", cancelOverlay, { once: true });
    try {
      const selection = await controller.result;
      if (selection === undefined) throw new Error("Login cancelled");
      return selection;
    } finally {
      prompt.signal?.removeEventListener("abort", cancelOverlay);
    }
  }

  private async showAuthPrompt(dialog: LoginDialogComponent, prompt: AuthPrompt): Promise<string> {
    if (prompt.signal?.aborted) throw new Error("Login cancelled");
    let response: Promise<string>;
    if (prompt.type === "select") {
      return this.showAuthSelect(prompt);
    } else if (prompt.type === "manual_code") {
      response = dialog.showManualInput(prompt.message);
    } else {
      response = dialog.showPrompt(prompt.message, prompt.placeholder);
    }
    if (!prompt.signal) return response;
    const signal = prompt.signal;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<string>((_resolve, reject) => {
      onAbort = () => reject(new Error("Login cancelled"));
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([response, aborted]);
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  private notifyAuthDialog(dialog: LoginDialogComponent, event: AuthEvent): void {
    if (event.type === "auth_url") {
      dialog.showAuth(event.url, event.instructions);
    } else if (event.type === "device_code") {
      dialog.showDeviceCode(event);
      dialog.showWaiting("waiting for authentication …");
    } else if (event.type === "info") {
      dialog.showInfo(event.message, event.links);
    } else {
      dialog.showProgress(event.message);
    }
  }

  private async loginProvider(
    dialog: LoginDialogComponent,
    providerId: string,
    method: "api_key" | "oauth",
  ): Promise<void> {
    await this.host.modelRuntime().login(providerId, method, {
      signal: dialog.signal,
      prompt: (prompt) => this.showAuthPrompt(dialog, prompt),
      notify: (event) => this.notifyAuthDialog(dialog, event),
    });
  }

  private async showLoginDialog(providerId: string, providerName: string): Promise<void> {
    const previousModel = this.host.currentModel();
    const dialog = new LoginDialogComponent(
      this.host.ui,
      providerId,
      (_success, _message) => {},
      providerName,
    );
    this.host.mountEditorSurface(dialog);

    try {
      await this.loginProvider(dialog, providerId, "oauth");
      this.host.restoreEditor();
      await this.completeProviderAuthentication(providerId, providerName, "oauth", previousModel);
    } catch (error: unknown) {
      this.host.restoreEditor();
      const errorMsg = error instanceof Error ? error.message : String(error);
      if (errorMsg !== "Login cancelled") {
        this.host.showError(`failed to login to ${providerName}: ${errorMsg}`);
      }
    }
  }
}
