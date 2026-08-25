import { getKeybindings } from "@synthryn/sypi-tui";
import type { AuthEvent, AuthInteraction, AuthPrompt } from "@synthryn/sypi-ai";
import type {
  FirstRunProvider,
  FirstRunProviderRoute,
} from "../../../core/first-run-provider-route.ts";
import { conciseError } from "./first-run-notices.ts";

// Control characters via their char codes so none appear literally in the
// regex source (no-control-regex); built once, not per keystroke.
const PRINTABLE_INPUT = new RegExp(
  `^[^${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]+$`,
  "u",
);

interface PendingAuthPrompt {
  readonly prompt: AuthPrompt;
  resolve(value: string): void;
  reject(error: Error): void;
}

export interface FirstTimeSetupAuthorizationOptions {
  readonly providerRoute: FirstRunProviderRoute;
  readonly copyText?: (text: string) => Promise<void>;
  readonly openUrl?: (url: string) => Promise<void>;
  readonly onAuthorized: (provider: FirstRunProvider) => Promise<void>;
  readonly onFailed: (error: unknown) => void;
  readonly onCancelled: (notice: string) => void;
  readonly onRequestRender: () => void;
}

/** Owns the interactive provider authorization boundary used by setup. */
export class FirstTimeSetupAuthorization {
  private readonly options: FirstTimeSetupAuthorizationOptions;
  private activeProvider: FirstRunProvider | undefined;
  private authUrl: string | undefined;
  private authDeviceCode: string | undefined;
  private authInput = "";
  private pendingAuthPrompt: PendingAuthPrompt | undefined;
  private authAbort: AbortController | undefined;
  private authNotice: string | undefined;
  private selectionIndex = 0;
  private attempt = 0;
  private activeAttempt: number | undefined;
  private disposed = false;

  constructor(options: FirstTimeSetupAuthorizationOptions) {
    this.options = options;
  }

  get provider(): FirstRunProvider | undefined {
    return this.activeProvider;
  }

  get url(): string | undefined {
    return this.authUrl;
  }

  get deviceCode(): string | undefined {
    return this.authDeviceCode;
  }

  get input(): string {
    return this.authInput;
  }

  get prompt(): AuthPrompt | undefined {
    return this.pendingAuthPrompt?.prompt;
  }

  get notice(): string | undefined {
    return this.authNotice;
  }

  get selectedIndex(): number {
    return this.selectionIndex;
  }

  start(provider: FirstRunProvider, authorization = provider.authorization): void {
    if (this.disposed) return;
    this.stopCurrent();
    const attempt = this.attempt + 1;
    this.attempt = attempt;
    this.activeAttempt = attempt;
    this.activeProvider = provider;
    this.authUrl = undefined;
    this.authDeviceCode = undefined;
    this.authInput = "";
    this.pendingAuthPrompt = undefined;
    this.authAbort = new AbortController();
    this.selectionIndex = 0;
    this.authNotice = "starting provider authorization";
    this.options.onRequestRender();

    const interaction: AuthInteraction = {
      signal: this.authAbort.signal,
      prompt: (prompt) => this.waitForAuthPrompt(prompt, attempt),
      notify: (event) => this.handleAuthEvent(event, attempt),
    };
    void this.options.providerRoute.authorize(provider.id, interaction, authorization).then(
      () => void this.finishAuthorization(provider, attempt),
      (error: unknown) => this.failAuthorization(error, attempt),
    );
  }

  handleInput(keyData: string): void {
    if (!this.isActive()) return;
    const keybindings = getKeybindings();
    if (keybindings.matches(keyData, "tui.select.cancel")) {
      this.cancel("provider: authorization cancelled; choose another route");
      return;
    }
    const prompt = this.pendingAuthPrompt?.prompt;
    if (prompt?.type === "select") {
      const delta = this.selectionDelta(keyData);
      if (delta !== 0) {
        this.setSelection(this.selectionIndex + delta);
        this.options.onRequestRender();
        return;
      }
      if (keybindings.matches(keyData, "tui.select.confirm") || keyData === "\n") {
        this.confirmSelection();
      }
      return;
    }
    if (prompt !== undefined) {
      if (keyData === "\u0003") {
        void this.copyAuthorizationUrl();
        return;
      }
      if (keybindings.matches(keyData, "tui.select.confirm") || keyData === "\n") {
        this.resolveAuthPrompt(this.authInput);
        return;
      }
      if (keyData === "\u007f" || keyData === "\b") {
        this.authInput = this.authInput.slice(0, -1);
        this.options.onRequestRender();
        return;
      }
      if (PRINTABLE_INPUT.test(keyData)) {
        this.authInput += keyData;
        this.options.onRequestRender();
      }
      return;
    }
    if (keyData.toLowerCase() === "b") {
      void this.openAuthorizationBrowser();
      return;
    }
    if (keyData.toLowerCase() === "c") void this.copyAuthorizationUrl();
  }

  setSelection(index: number): void {
    const count = this.selectionCount();
    if (count === 0) return;
    this.selectionIndex = Math.max(0, Math.min(count - 1, index));
  }

  confirmSelection(): void {
    const prompt = this.pendingAuthPrompt?.prompt;
    if (prompt?.type !== "select") return;
    const option = prompt.options[this.selectionIndex];
    if (option !== undefined) this.resolveAuthPrompt(option.id);
  }

  selectionCount(): number {
    const prompt = this.pendingAuthPrompt?.prompt;
    return prompt?.type === "select" ? prompt.options.length : 0;
  }

  cancel(notice: string): void {
    if (!this.isActive()) return;
    this.stopCurrent();
    this.options.onCancelled(notice);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopCurrent();
  }

  private async finishAuthorization(provider: FirstRunProvider, attempt: number): Promise<void> {
    if (!this.isActive(provider, attempt)) return;
    this.pendingAuthPrompt = undefined;
    this.authAbort = undefined;
    try {
      await this.options.onAuthorized(provider);
    } catch (error) {
      if (this.isActive(provider, attempt)) this.failAuthorization(error, attempt);
      return;
    }
    if (this.isActive(provider, attempt)) this.clearCurrent();
  }

  private failAuthorization(error: unknown, attempt: number): void {
    if (!this.isActive(this.activeProvider, attempt)) return;
    this.stopCurrent();
    this.options.onFailed(error);
  }

  private handleAuthEvent(event: AuthEvent, attempt: number): void {
    if (!this.isActive(this.activeProvider, attempt)) return;
    switch (event.type) {
      case "auth_url":
        this.authUrl = event.url;
        this.authNotice =
          event.instructions ?? "open or copy this full URL, then use manual code if needed";
        break;
      case "device_code":
        this.authUrl = event.verificationUri;
        this.authDeviceCode = event.userCode;
        this.authNotice = "open or copy this full URL, then enter the displayed code";
        break;
      case "info": {
        this.authNotice = event.message;
        const link = event.links?.[0];
        if (link !== undefined) this.authUrl = link.url;
        break;
      }
      case "progress":
        this.authNotice = event.message;
        break;
    }
    this.options.onRequestRender();
  }

  private waitForAuthPrompt(prompt: AuthPrompt, attempt: number): Promise<string> {
    return new Promise((resolve, reject) => {
      if (!this.isActive(this.activeProvider, attempt)) {
        reject(new Error("provider: authorization cancelled"));
        return;
      }
      const rejectCancelled = (): void => reject(new Error("provider: authorization cancelled"));
      if (prompt.signal?.aborted) {
        rejectCancelled();
        return;
      }
      const signal = prompt.signal;
      const onAbort = (): void => rejectCancelled();
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pendingAuthPrompt = {
        prompt,
        resolve: (value) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(value);
        },
        reject: (error) => {
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
      };
      this.selectionIndex = 0;
      this.authInput = "";
      this.options.onRequestRender();
    });
  }

  private selectionDelta(keyData: string): -1 | 0 | 1 {
    const keybindings = getKeybindings();
    if (keybindings.matches(keyData, "tui.select.up") || keyData === "k") return -1;
    if (keybindings.matches(keyData, "tui.select.down") || keyData === "j") return 1;
    return 0;
  }

  private async openAuthorizationBrowser(): Promise<void> {
    if (this.authUrl === undefined || this.options.openUrl === undefined) {
      this.authNotice = "provider: browser unavailable; copy the URL or use manual code";
      this.options.onRequestRender();
      return;
    }
    try {
      await this.options.openUrl(this.authUrl);
      if (!this.isActive()) return;
      this.authNotice = "provider: browser opened; return here to finish authorization";
    } catch (error) {
      if (!this.isActive()) return;
      this.stopCurrent();
      this.options.onCancelled(
        `provider: browser unavailable: ${conciseError(error)}; copy the URL or use manual code`,
      );
      return;
    }
    this.options.onRequestRender();
  }

  private async copyAuthorizationUrl(): Promise<void> {
    if (this.authUrl === undefined || this.options.copyText === undefined) {
      this.authNotice = "provider: copy unavailable; URL remains visible for manual use";
      this.options.onRequestRender();
      return;
    }
    try {
      await this.options.copyText(this.authUrl);
      if (!this.isActive()) return;
      this.authNotice = "provider: URL copied; complete authorization, then return here";
    } catch (error) {
      if (!this.isActive()) return;
      this.authNotice = `provider: copy failed: ${conciseError(error)}; URL remains visible for manual use`;
    }
    this.options.onRequestRender();
  }

  private resolveAuthPrompt(value: string): void {
    const pending = this.pendingAuthPrompt;
    this.pendingAuthPrompt = undefined;
    this.authInput = "";
    pending?.resolve(value);
    this.options.onRequestRender();
  }

  private isActive(
    provider: FirstRunProvider | undefined = this.activeProvider,
    attempt: number | undefined = this.activeAttempt,
  ): boolean {
    return (
      !this.disposed &&
      provider !== undefined &&
      provider === this.activeProvider &&
      attempt !== undefined &&
      attempt === this.activeAttempt
    );
  }

  private stopCurrent(): void {
    this.rejectAuthPrompt(new Error("provider: authorization cancelled"));
    this.authAbort?.abort();
    this.authAbort = undefined;
    this.clearCurrent();
  }

  private clearCurrent(): void {
    this.activeProvider = undefined;
    this.activeAttempt = undefined;
  }

  private rejectAuthPrompt(error: Error): void {
    const pending = this.pendingAuthPrompt;
    this.pendingAuthPrompt = undefined;
    pending?.reject(error);
  }
}
