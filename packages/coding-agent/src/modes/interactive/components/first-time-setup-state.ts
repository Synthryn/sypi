import { type PointerIntent } from "@synthryn/sypi-tui";
import {
  type FirstRunProvider,
  type FirstRunProviderCatalog,
  type FirstRunProviderModel,
  type FirstRunProviderRoute,
} from "../../../core/first-run-provider-route.ts";
import { theme } from "../theme/theme.ts";
import { FirstTimeSetupAuthorization } from "./first-time-setup-auth.ts";
import { FirstTimeSetupMotion } from "./first-time-setup-motion.ts";
import {
  DEFAULT_ANALYTICS_INDEX,
  type ProviderListKind,
  type SetupScene,
} from "./first-time-setup-constants.ts";
import { type FirstRunExtension, FirstTimeSetupSearch } from "./first-time-setup-search.ts";
import { SyPiLogoComponent } from "./sypi-logo.ts";
import type { FirstTimeSetupOptions } from "./first-time-setup.ts";

function unavailableRoute(): FirstRunProviderRoute {
  return {
    catalog: async () => ({ providers: [] }),
    authorize: async () => Promise.reject(new Error("provider: authorization is unavailable")),
  };
}

export abstract class FirstTimeSetupState {
  protected readonly options: FirstTimeSetupOptions;
  protected readonly providerRoute: FirstRunProviderRoute;
  protected readonly providerRouteEnabled: boolean;
  protected readonly extensionOptions: readonly FirstRunExtension[];
  protected scene: SetupScene = "intro";
  protected sceneBeforeExit: Exclude<SetupScene, "exit"> = "intro";
  protected selectionBeforeExit = 0;
  protected themeIndex: number;
  protected analyticsIndex = DEFAULT_ANALYTICS_INDEX;
  protected selectionIndex = 0;
  protected exitIndex = 0;
  protected readonly motion: FirstTimeSetupMotion;
  protected readonly authorization: FirstTimeSetupAuthorization;
  protected disposed = false;
  protected catalog: FirstRunProviderCatalog = { providers: [] };
  protected catalogLoaded = false;
  protected catalogLoading = false;
  protected providerListKind: ProviderListKind = "available";
  protected providerCandidates: readonly FirstRunProvider[] = [];
  protected modelCandidates: readonly FirstRunProviderModel[] = [];
  protected notice: string | undefined;
  protected readonly pointerRows = new Map<number, number>();
  protected readonly logo = new SyPiLogoComponent({ useImage: false, canvas: "mark" });
  protected readonly search = new FirstTimeSetupSearch();
  protected providerSourceCandidates: readonly FirstRunProvider[] = [];
  protected modelSourceCandidates: readonly FirstRunProviderModel[] = [];
  protected extensionCandidates: readonly FirstRunExtension[] = [];
  protected readonly selectedExtensions = new Set<string>();
  protected selectedModel: FirstRunProviderModel | undefined;
  protected modelReturnScene: "provider" | "providers" = "provider";
  protected modelReturnSelection = 0;
  protected lastViewportRows = 40;

  constructor(options: FirstTimeSetupOptions) {
    this.options = options;
    this.providerRoute = options.providerRoute ?? unavailableRoute();
    this.providerRouteEnabled = options.providerRoute !== undefined;
    this.extensionOptions = (options.extensions ?? []).filter(
      (extension) => extension.source.trim() !== "",
    );
    this.extensionCandidates = [...this.extensionOptions];
    this.themeIndex = 0;
    this.motion = new FirstTimeSetupMotion({
      level: options.motionLevel ?? "full",
      foreground: (color, text) => theme.fg(color, text),
      now: options.now ?? Date.now,
      schedule: options.schedule,
      onRequestRender: options.onRequestRender,
    });
    this.authorization = new FirstTimeSetupAuthorization({
      providerRoute: this.providerRoute,
      copyText: options.copyText,
      openUrl: options.openUrl,
      onAuthorized: (provider) => this.finishAuthorization(provider),
      onFailed: (error) => this.failAuthorization(error),
      onCancelled: (notice) => this.cancelAuthorization(notice),
      onRequestRender: () => this.requestRender(),
    });
    this.motion.start();
  }

  protected abstract finishAuthorization(provider: FirstRunProvider): Promise<void>;

  protected abstract failAuthorization(error: unknown): void;

  protected abstract cancelAuthorization(notice: string): void;

  protected abstract requestRender(): void;

  protected abstract handleIntroPointer(intent: PointerIntent): void;

  protected abstract handleOptionPointer(
    scene: SetupScene,
    option: number,
    intent: PointerIntent,
  ): void;
}
