import {
  type Component,
  getKeybindings,
  type PointerIntent,
  type TuiInputEvent,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import {
  firstRunProviderAuthorizations,
  type FirstRunProvider,
  type FirstRunProviderModel,
  type FirstRunProviderRoute,
} from "../../../core/first-run-provider-route.ts";
import type { FirstRunModelSelection } from "../../../core/settings-manager.ts";
import { type MotionLevel } from "../../../core/tui/index.ts";
import { authorizationFailedNotice, authorizedNotice, conciseError } from "./first-run-notices.ts";
import type { MotionSchedule } from "./first-time-setup-motion.ts";
import {
  ANALYTICS_OPTIONS,
  EXIT_OPTIONS,
  THEME_OPTIONS,
  type SetupScene,
} from "./first-time-setup-constants.ts";
import {
  filterFirstRunExtensions,
  filterFirstRunModels,
  filterFirstRunProviders,
  searchableSetupScene,
  type FirstRunExtension,
  type SearchScene,
} from "./first-time-setup-search.ts";
import { FirstTimeSetupView } from "./first-time-setup-view.ts";

export type FirstTimeSetupResult =
  | {
      readonly kind: "completed";
      readonly theme: string;
      readonly shareAnalytics: boolean;
      readonly modelSelection?: FirstRunModelSelection;
      readonly extensionSources?: readonly string[];
    }
  | { readonly kind: "skipped" };

export type { FirstRunExtension } from "./first-time-setup-search.ts";
export type { MotionSchedule } from "./first-time-setup-motion.ts";
export type {
  FirstRunAuthorization,
  FirstRunProvider,
  FirstRunProviderCatalog,
  FirstRunProviderModel,
  FirstRunProviderRoute,
} from "../../../core/first-run-provider-route.ts";

export interface FirstTimeSetupOptions {
  readonly detectedTheme: string;
  readonly motionLevel?: MotionLevel;
  readonly now?: () => number;
  readonly schedule?: MotionSchedule;
  /** Optional host-owned readiness gate used while settings are being restored. */
  readonly isReady?: () => boolean;
  /** Status shown on the intro while the host-owned readiness gate is closed. */
  readonly readinessMessage?: () => string | undefined;
  /** Live terminal height; injected so fullscreen centering follows the TUI viewport. */
  readonly viewportRows?: () => number;
  readonly providerRoute?: FirstRunProviderRoute;
  /** Optional catalog of installable add-ons shown as a final, skippable step. */
  readonly extensions?: readonly FirstRunExtension[];
  readonly copyText?: (text: string) => Promise<void>;
  readonly openUrl?: (url: string) => Promise<void>;
  readonly onThemePreview: (themeName: string) => void;
  readonly onRequestRender?: () => void;
  readonly onSubmit: (result: FirstTimeSetupResult) => void;
  readonly onCancel: () => void;
}

/** Package-owned first-run flow with a credentialless provider and model route. */
export class FirstTimeSetupComponent extends FirstTimeSetupView implements Component {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };

  invalidate(): void {}

  protected handleIntroPointer(intent: PointerIntent): void {
    if (this.scene !== "intro") return;
    if (intent.kind === "dismiss") {
      this.dismissPointer();
      return;
    }
    if (intent.kind !== "activate") return;
    if (!this.isReady()) {
      this.requestRender();
      return;
    }
    this.motion.settleIntro();
    this.enterScene("theme");
    this.selectionIndex = this.themeIndex;
    this.requestRender();
  }

  protected handleOptionPointer(scene: SetupScene, option: number, intent: PointerIntent): void {
    if (scene !== this.scene) return;
    if (intent.kind === "dismiss") {
      this.dismissPointer();
      return;
    }
    if (intent.kind === "scroll") {
      this.setSelection(this.currentSelection() + intent.delta);
      return;
    }
    if (intent.kind === "hover") {
      this.setSelection(option);
      return;
    }
    if (intent.kind !== "activate") return;
    this.setSelection(option);
    if (this.scene === "exit") {
      this.exitIndex = option;
      this.handleExitInput("\n", false);
      return;
    }
    if (this.scene === "extensions") {
      this.toggleExtension();
      return;
    }
    this.confirmSelection();
  }

  private dismissPointer(): void {
    if (this.scene === "auth") {
      this.authorization.handleInput("\u001b");
      return;
    }
    if (this.scene === "exit") {
      this.handleExitInput("\u001b", true);
      return;
    }
    this.goBack();
  }

  handleInput(keyData: string): void {
    if (this.disposed) return;
    const keybindings = getKeybindings();
    const cancel = keybindings.matches(keyData, "tui.select.cancel");
    if (!this.isReady() && !cancel) {
      this.requestRender();
      return;
    }
    if (this.scene === "auth") {
      this.authorization.handleInput(keyData);
      return;
    }
    if (this.scene === "exit") {
      this.handleExitInput(keyData, cancel);
      return;
    }
    if (this.handleSearchInput(keyData, cancel)) return;
    if (this.scene === "extensions" && keyData === " ") {
      this.toggleExtension();
      return;
    }
    if (keyData.toLowerCase() === "q" || keyData === "\u0003") {
      this.openExitMenu();
      return;
    }
    if (cancel) {
      this.goBack();
      return;
    }
    if (this.scene === "intro") {
      const wasMoving = !this.motion.intro.done;
      if (wasMoving) this.motion.settleIntro();
      if (keybindings.matches(keyData, "tui.select.confirm") || keyData === "\n") {
        this.enterScene("theme");
        this.selectionIndex = this.themeIndex;
        this.requestRender();
      } else if (wasMoving) {
        this.requestRender();
      }
      return;
    }
    if (this.scene === "provider" && keyData.toLowerCase() === "r") {
      void this.loadCatalog(true);
      return;
    }
    if (this.scene === "provider" && keyData.toLowerCase() === "o") {
      this.complete(undefined);
      return;
    }
    const delta = this.selectionDelta(keyData);
    if (delta !== 0) {
      this.moveSelection(delta);
      return;
    }
    if (!keybindings.matches(keyData, "tui.select.confirm") && keyData !== "\n") return;
    this.confirmSelection();
  }

  private handleSearchInput(keyData: string, cancel: boolean): boolean {
    return this.search.handleInput(
      keyData,
      cancel,
      searchableSetupScene(this.scene),
      (scene) => this.applySearch(scene),
      () => this.requestRender(),
    );
  }

  private goBack(): void {
    switch (this.scene) {
      case "intro":
        this.openExitMenu();
        return;
      case "theme":
        this.enterScene("intro");
        this.selectionIndex = 0;
        this.requestRender();
        return;
      case "analytics":
        this.enterScene("theme");
        this.selectionIndex = this.themeIndex;
        this.requestRender();
        return;
      case "provider":
        this.enterScene("analytics");
        this.selectionIndex = this.analyticsIndex;
        this.notice = undefined;
        this.requestRender();
        return;
      case "providers":
        this.enterScene("provider");
        this.selectionIndex = 0;
        this.notice = undefined;
        this.requestRender();
        return;
      case "models":
        this.enterScene(this.modelReturnScene);
        this.selectionIndex = this.modelReturnSelection;
        this.notice = undefined;
        if (this.modelReturnScene === "providers") {
          this.search.reset("providers");
          this.applySearch("providers");
        }
        this.requestRender();
        return;
      case "extensions":
        this.search.reset("extensions");
        this.enterScene(this.selectedModel === undefined ? "provider" : "models");
        this.selectionIndex = 0;
        this.requestRender();
        return;
      case "auth":
      case "exit":
        return;
    }
  }

  private openExitMenu(): void {
    if (this.scene === "exit") return;
    this.sceneBeforeExit = this.scene;
    this.selectionBeforeExit = this.selectionIndex;
    this.enterScene("exit");
    this.exitIndex = 0;
    this.selectionIndex = 0;
    this.requestRender();
  }

  private applySearch(scene: SearchScene): void {
    switch (scene) {
      case "providers":
        this.providerCandidates = filterFirstRunProviders(
          this.providerSourceCandidates,
          this.search.query("providers"),
        );
        break;
      case "models":
        this.modelCandidates = filterFirstRunModels(
          this.modelSourceCandidates,
          this.search.query("models"),
        );
        break;
      case "extensions":
        this.extensionCandidates = filterFirstRunExtensions(
          this.extensionOptions,
          this.search.query("extensions"),
        );
        break;
    }
    const count =
      scene === "providers"
        ? this.providerCandidates.length
        : scene === "models"
          ? this.modelCandidates.length
          : this.extensionCandidates.length;
    this.selectionIndex = count === 0 ? 0 : Math.min(this.selectionIndex, count - 1);
  }

  private toggleExtension(): void {
    const extension = this.extensionCandidates[this.selectionIndex];
    if (extension === undefined) return;
    if (this.selectedExtensions.has(extension.source)) {
      this.selectedExtensions.delete(extension.source);
    } else {
      this.selectedExtensions.add(extension.source);
    }
    this.requestRender();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.motion.dispose();
    this.authorization.dispose();
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") {
      this.handleInput(event.data);
      return;
    }
    if (event.action !== "press" || event.button !== 0) return;
    const intent: PointerIntent = { kind: "activate", column: event.column, row: event.row };
    if (this.scene === "intro") {
      this.handleIntroPointer(intent);
      return;
    }
    const option = this.pointerRows.get(event.row);
    if (option === undefined) return;
    this.handleOptionPointer(this.scene, option, intent);
  }

  private confirmSelection(): void {
    if (this.scene === "theme") {
      this.themeIndex = this.selectionIndex;
      this.enterScene("analytics");
      this.selectionIndex = this.analyticsIndex;
      this.requestRender();
      return;
    }
    if (this.scene === "analytics") {
      this.analyticsIndex = this.selectionIndex;
      if (!this.providerRouteEnabled) {
        this.complete(undefined);
        return;
      }
      this.enterScene("provider");
      this.selectionIndex = 0;
      this.notice = undefined;
      void this.loadCatalog(false);
      this.requestRender();
      return;
    }
    if (this.scene === "provider") {
      this.confirmProviderRoute();
      return;
    }
    if (this.scene === "providers") {
      const provider = this.providerCandidates[this.selectionIndex];
      if (provider === undefined) return;
      if (this.providerListKind === "authorization") {
        this.startAuthorization(provider);
      } else {
        this.showModels(
          provider.models,
          `using ${provider.name}`,
          "providers",
          this.selectionIndex,
        );
      }
      return;
    }
    if (this.scene === "models") {
      const selection = this.modelCandidates[this.selectionIndex];
      if (selection !== undefined && this.isKnownModel(selection)) this.complete(selection);
      return;
    }
    if (this.scene === "extensions") {
      this.submitCompletion();
      return;
    }
    if (this.scene === "auth") this.authorization.confirmSelection();
  }

  private confirmProviderRoute(): void {
    switch (this.selectionIndex) {
      case 0:
        this.providerListKind = "available";
        this.prepareProviderCandidates(
          this.catalog.providers.filter(
            (provider) => provider.configured && provider.models.length > 0,
          ),
        );
        if (this.providerCandidates.length === 0) {
          this.notice =
            "provider: no configured providers; authorize one, choose a known model, or continue offline";
          this.requestRender();
          return;
        }
        this.enterScene("providers");
        this.selectionIndex = 0;
        this.requestRender();
        return;
      case 1:
        this.providerListKind = "authorization";
        this.prepareProviderCandidates(
          this.catalog.providers.flatMap((provider) =>
            provider.models.length === 0
              ? []
              : firstRunProviderAuthorizations(provider).map((authorization) => ({
                  ...provider,
                  authorization,
                })),
          ),
        );
        if (this.providerCandidates.length === 0) {
          this.notice =
            "provider: no supported authorization is available; choose a known model or continue offline";
          this.requestRender();
          return;
        }
        this.enterScene("providers");
        this.selectionIndex = 0;
        this.requestRender();
        return;
      case 2:
        this.showModels(
          this.catalog.providers.flatMap((provider) => provider.models),
          "bundled catalog; no credential written",
          "provider",
          this.selectionIndex,
        );
        return;
      case 3:
        this.complete(undefined);
        return;
    }
  }

  private showModels(
    models: readonly FirstRunProviderModel[],
    notice: string,
    returnScene: "provider" | "providers" = "provider",
    returnSelection = 0,
  ): void {
    this.modelSourceCandidates = models.filter((model) => this.isKnownModel(model));
    this.modelReturnScene = returnScene;
    this.modelReturnSelection = returnSelection;
    this.search.reset("models");
    this.applySearch("models");
    if (this.modelCandidates.length === 0) {
      this.enterScene("provider");
      this.selectionIndex = 0;
      this.notice =
        "provider: no bundled models for this choice; retry catalog or continue offline";
      this.requestRender();
      return;
    }
    this.enterScene("models");
    this.selectionIndex = 0;
    this.notice = notice;
    this.requestRender();
  }

  private prepareProviderCandidates(providers: readonly FirstRunProvider[]): void {
    this.providerSourceCandidates = [...providers];
    this.search.reset("providers");
    this.applySearch("providers");
  }

  private isKnownModel(selection: FirstRunProviderModel): boolean {
    return this.catalog.providers.some(
      (provider) =>
        provider.id === selection.provider &&
        provider.models.some((model) => model.model === selection.model),
    );
  }

  private async loadCatalog(allowNetwork: boolean): Promise<void> {
    this.catalogLoading = true;
    this.motion.setActivity(true);
    this.requestRender();
    try {
      const catalog = await this.providerRoute.catalog(allowNetwork);
      if (this.disposed) return;
      this.catalog = catalog;
      this.catalogLoaded = true;
      if (allowNetwork) this.notice = "provider: catalog refreshed";
    } catch (error) {
      if (this.disposed) return;
      const action = this.catalogLoaded ? "retry or continue offline" : "continue offline";
      this.notice = `provider: catalog refresh failed: ${conciseError(error)}; ${action}`;
    } finally {
      this.catalogLoading = false;
      this.motion.setActivity(false);
    }
    this.requestRender();
  }

  private startAuthorization(provider: FirstRunProvider): void {
    this.modelReturnScene = "providers";
    this.modelReturnSelection = this.selectionIndex;
    this.enterScene("auth");
    this.authorization.start(provider, provider.authorization);
  }

  protected async finishAuthorization(provider: FirstRunProvider): Promise<void> {
    if (this.disposed || this.scene !== "auth") return;
    await this.loadCatalog(false);
    const updatedBase =
      this.catalog.providers.find((candidate) => candidate.id === provider.id) ?? provider;
    const updated = { ...updatedBase, authorization: provider.authorization };
    this.showModels(
      updated.models,
      authorizedNotice(updated),
      "providers",
      this.modelReturnSelection,
    );
  }

  protected failAuthorization(error: unknown): void {
    if (this.disposed || this.scene !== "auth") return;
    this.enterScene("provider");
    this.selectionIndex = 0;
    this.notice = authorizationFailedNotice(error);
    this.requestRender();
  }

  protected cancelAuthorization(notice: string): void {
    if (this.disposed) return;
    if (
      notice.includes("authorization cancelled") &&
      this.modelReturnScene === "providers" &&
      this.providerCandidates.length > 0
    ) {
      this.enterScene("providers");
      this.selectionIndex = Math.min(this.modelReturnSelection, this.providerCandidates.length - 1);
      this.notice = undefined;
      this.requestRender();
      return;
    }
    this.enterScene("provider");
    this.selectionIndex = 0;
    this.notice = notice;
    this.requestRender();
  }

  private handleExitInput(keyData: string, cancel: boolean): void {
    if (cancel) {
      this.enterScene(this.sceneBeforeExit);
      this.selectionIndex = this.selectionBeforeExit;
      this.requestRender();
      return;
    }
    const delta = this.selectionDelta(keyData);
    if (delta !== 0) {
      this.exitIndex = Math.max(0, Math.min(EXIT_OPTIONS.length - 1, this.exitIndex + delta));
      this.selectionIndex = this.exitIndex;
      this.requestRender();
      return;
    }
    const keybindings = getKeybindings();
    if (!keybindings.matches(keyData, "tui.select.confirm") && keyData !== "\n") return;
    if (this.exitIndex === 0) {
      this.enterScene(this.sceneBeforeExit);
      this.selectionIndex = this.selectionBeforeExit;
      this.requestRender();
    } else if (this.exitIndex === 1) {
      this.options.onSubmit({ kind: "skipped" });
    } else {
      this.options.onCancel();
    }
  }

  private complete(selection: FirstRunProviderModel | undefined): void {
    const selectedTheme = THEME_OPTIONS[this.themeIndex];
    const selectedAnalytics = ANALYTICS_OPTIONS[this.analyticsIndex];
    if (selectedTheme === undefined || selectedAnalytics === undefined) return;
    this.selectedModel = selection;
    if (this.extensionOptions.length > 0) {
      this.extensionCandidates = [...this.extensionOptions];
      this.search.reset("extensions");
      this.enterScene("extensions");
      this.selectionIndex = 0;
      this.requestRender();
      return;
    }
    this.submitCompletion();
  }

  private submitCompletion(): void {
    const selectedTheme = THEME_OPTIONS[this.themeIndex];
    const selectedAnalytics = ANALYTICS_OPTIONS[this.analyticsIndex];
    if (selectedTheme === undefined || selectedAnalytics === undefined) return;
    const extensionSources = this.extensionOptions
      .filter((extension) => this.selectedExtensions.has(extension.source))
      .map((extension) => extension.source);
    this.options.onSubmit({
      kind: "completed",
      theme: selectedTheme.value,
      shareAnalytics: selectedAnalytics.value,
      ...(this.selectedModel === undefined
        ? {}
        : {
            modelSelection: {
              provider: this.selectedModel.provider,
              model: this.selectedModel.model,
            },
          }),
      ...(extensionSources.length === 0 ? {} : { extensionSources }),
    });
  }

  private enterScene(scene: SetupScene): void {
    this.scene = scene;
    this.motion.enterScene(scene === "intro");
  }

  protected requestRender(): void {
    this.options.onRequestRender?.();
  }

  private isReady(): boolean {
    return this.options.isReady?.() ?? true;
  }
}
