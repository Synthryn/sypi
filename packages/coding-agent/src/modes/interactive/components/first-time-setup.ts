import {
  type Component,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import { APP_NAME } from "../../../config.ts";
import {
  firstRunProviderAuthorizations,
  type FirstRunProvider,
  type FirstRunProviderCatalog,
  type FirstRunProviderModel,
  type FirstRunProviderRoute,
} from "../../../core/first-run-provider-route.ts";
import type { FirstRunModelSelection } from "../../../core/settings-manager.ts";
import { spinnerFrame, type MotionLevel } from "../../../core/tui/index.ts";
import { theme } from "../theme/theme.ts";
import { authorizationFailedNotice, authorizedNotice, conciseError } from "./first-run-notices.ts";
import { FirstTimeSetupAuthorization } from "./first-time-setup-auth.ts";
import { FirstTimeSetupMotion, type MotionSchedule } from "./first-time-setup-motion.ts";
import {
  ANALYTICS_OPTIONS,
  DEFAULT_ANALYTICS_INDEX,
  EXIT_OPTIONS,
  PROVIDER_OPTIONS,
  SETUP_STEPS,
  STEP_DOTS_MIN_COLUMNS,
  THEME_OPTIONS,
  type ProviderListKind,
  type SetupScene,
} from "./first-time-setup-constants.ts";
import {
  filterFirstRunExtensions,
  filterFirstRunModels,
  filterFirstRunProviders,
  firstRunExtensionLabel,
  firstRunExtensionRequirements,
  FirstTimeSetupSearch,
  searchableSetupScene,
  type FirstRunExtension,
  type SearchScene,
} from "./first-time-setup-search.ts";
import {
  RULE_MAX_COLUMNS,
  SETUP_TOP_PADDING,
  type RenderEntry,
} from "./first-time-setup-layout.ts";
import { SyPiLogoComponent } from "./sypi-logo.ts";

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

function unavailableRoute(): FirstRunProviderRoute {
  return {
    catalog: async () => ({ providers: [] }),
    authorize: async () => Promise.reject(new Error("provider: authorization is unavailable")),
  };
}

/** Package-owned first-run flow with a credentialless provider and model route. */
export class FirstTimeSetupComponent implements Component {
  private readonly options: FirstTimeSetupOptions;
  private readonly providerRoute: FirstRunProviderRoute;
  private readonly providerRouteEnabled: boolean;
  private readonly extensionOptions: readonly FirstRunExtension[];
  private scene: SetupScene = "intro";
  private sceneBeforeExit: Exclude<SetupScene, "exit"> = "intro";
  private selectionBeforeExit = 0;
  private themeIndex: number;
  private analyticsIndex = DEFAULT_ANALYTICS_INDEX;
  private selectionIndex = 0;
  private exitIndex = 0;
  private readonly motion: FirstTimeSetupMotion;
  private readonly authorization: FirstTimeSetupAuthorization;
  private disposed = false;
  private catalog: FirstRunProviderCatalog = { providers: [] };
  private catalogLoaded = false;
  private catalogLoading = false;
  private providerListKind: ProviderListKind = "available";
  private providerCandidates: readonly FirstRunProvider[] = [];
  private modelCandidates: readonly FirstRunProviderModel[] = [];
  private notice: string | undefined;
  private readonly pointerRows = new Map<number, number>();
  private readonly logo = new SyPiLogoComponent({ useImage: false, canvas: "mark" });
  private readonly search = new FirstTimeSetupSearch();
  private providerSourceCandidates: readonly FirstRunProvider[] = [];
  private modelSourceCandidates: readonly FirstRunProviderModel[] = [];
  private extensionCandidates: readonly FirstRunExtension[] = [];
  private readonly selectedExtensions = new Set<string>();
  private selectedModel: FirstRunProviderModel | undefined;
  private modelReturnScene: "provider" | "providers" = "provider";
  private modelReturnSelection = 0;
  /** Viewport height from the last render; intro hit region covers the full screen. */
  private lastViewportRows = 40;

  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "click-only",
    directPointer: true,
    handleInput: (event) => this.handleTuiInput(event),
  };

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

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    const viewportRows = Math.max(8, this.options.viewportRows?.() ?? process.stdout.rows ?? 40);
    this.lastViewportRows = viewportRows;
    const body = this.renderBody(columns);
    const lines = this.layoutScene(body, columns, viewportRows);
    this.publishRegions(context, columns);
    return lines;
  }

  /**
   * Compose one fullscreen frame with the legend attached to the scene. A
   * wrapped detail that would overflow a short terminal collapses to a single
   * truncated line instead.
   */
  private layoutScene(body: RenderEntry[], columns: number, viewportRows: number): string[] {
    this.pointerRows.clear();
    let contentEntries: RenderEntry[] = [];
    const footerEntries: RenderEntry[] = [];
    for (const entry of body) {
      (entry.footer === true ? footerEntries : contentEntries).push(entry);
    }
    let content = this.renderEntries(contentEntries, columns);
    const footer = this.renderEntries(footerEntries, columns);
    if (
      content.length + footer.length > viewportRows &&
      contentEntries.some((entry) => entry.detail === true)
    ) {
      this.pointerRows.clear();
      contentEntries = contentEntries.map((entry) =>
        entry.detail === true
          ? { text: theme.fg("muted", truncateToWidth(entry.text, columns - 2, "…")) }
          : entry,
      );
      content = this.renderEntries(contentEntries, columns);
    }
    if (content.length + footer.length > viewportRows) {
      const windowed = this.windowOptionEntries(
        contentEntries,
        content.length,
        viewportRows - footer.length,
      );
      if (windowed !== undefined) {
        this.pointerRows.clear();
        content = this.renderEntries(windowed, columns);
      }
    }
    const contentRows = content.length + footer.length;
    const remainingRows = Math.max(0, viewportRows - contentRows);
    const padTop =
      this.scene === "extensions"
        ? Math.min(SETUP_TOP_PADDING, remainingRows)
        : Math.max(Math.min(SETUP_TOP_PADDING, remainingRows), Math.floor(remainingRows / 2));
    const bottomPad = Math.max(0, viewportRows - padTop - contentRows);
    this.shiftPointerRows(padTop);
    return [
      ...Array.from({ length: padTop }, () => ""),
      ...content,
      ...footer,
      ...Array.from({ length: bottomPad }, () => ""),
    ];
  }

  /**
   * A choice list too tall for the viewport windows around the selection so
   * the legend and step indicator stay on screen; a scroll indicator marks
   * the hidden remainder. Option entries render one row each (fit), so the
   * surrounding chrome is contentRows minus the option count. Returns
   * undefined when windowing cannot help (no list, or the chrome alone
   * overflows).
   */
  private windowOptionEntries(
    entries: readonly RenderEntry[],
    contentRows: number,
    availableRows: number,
  ): RenderEntry[] | undefined {
    const optionCount = entries.reduce(
      (count, entry) => (entry.option === undefined ? count : count + 1),
      0,
    );
    // One row is reserved for the scroll indicator.
    const maxVisible = Math.max(1, availableRows - (contentRows - optionCount) - 1);
    if (optionCount <= maxVisible) return undefined;
    const start = Math.max(
      0,
      Math.min(this.selectionIndex - Math.floor(maxVisible / 2), optionCount - maxVisible),
    );
    const end = start + maxVisible;
    const windowed = entries.filter(
      (entry) => entry.option === undefined || (entry.option >= start && entry.option < end),
    );
    windowed.push({
      text: theme.fg("dim", `  (${this.selectionIndex + 1}/${optionCount})`),
      fit: true,
    });
    return windowed;
  }

  /** Move published pointer rows into the padded frame so hits stay on the drawn options. */
  private shiftPointerRows(offset: number): void {
    if (offset <= 0) return;
    const shifted = new Map<number, number>();
    for (const [row, option] of this.pointerRows) {
      shifted.set(row + offset, option);
    }
    this.pointerRows.clear();
    for (const [row, option] of shifted) {
      this.pointerRows.set(row, option);
    }
  }

  private renderEntries(entries: RenderEntry[], columns: number): string[] {
    const lines: string[] = [];
    let row = 0;
    for (const entry of entries) {
      if (entry.fit === true) {
        const fitted = truncateToWidth(entry.text, columns, "");
        lines.push(entry.center === true ? this.centerLine(fitted, columns) : fitted);
        if (entry.option !== undefined) this.pointerRows.set(row, entry.option);
        row += 1;
        continue;
      }
      const wrapped =
        entry.text === "" ? [""] : wrapTextWithAnsi(entry.text, Math.max(1, columns - 2));
      for (const line of wrapped) {
        lines.push(
          entry.center === true
            ? this.centerLine(line, columns)
            : truncateToWidth(line, columns, ""),
        );
        if (entry.option !== undefined) this.pointerRows.set(row, entry.option);
        row += 1;
      }
    }
    return lines;
  }

  private centerLine(text: string, columns: number): string {
    const shown = truncateToWidth(text, columns, "");
    const width = visibleWidth(shown);
    if (width === 0) return shown;
    const pad = Math.max(0, Math.floor((columns - width) / 2));
    return " ".repeat(pad) + shown;
  }

  /** Publish hit regions for the rendered frame. Intro accepts any press; choice rows activate their option. */
  private publishRegions(context: RenderContext | undefined, columns: number): void {
    if (context === undefined) return;
    if (this.scene === "intro") {
      // The intro is a fullscreen moment: the whole viewport advances.
      context.publish({
        id: "setup-intro",
        column: 0,
        row: 0,
        width: columns,
        height: this.lastViewportRows,
        handlePointer: (intent) => this.handleIntroPointer(intent),
      });
      return;
    }
    const scene = this.scene;
    for (const [row, option] of this.pointerRows) {
      context.publish({
        id: `setup-option-${option}`,
        column: 0,
        row,
        width: columns,
        height: 1,
        handlePointer: (intent) => this.handleOptionPointer(scene, option, intent),
      });
    }
  }

  private handleIntroPointer(intent: PointerIntent): void {
    if (intent.kind !== "activate" || this.scene !== "intro") return;
    if (!this.isReady()) {
      this.requestRender();
      return;
    }
    this.motion.settleIntro();
    this.enterScene("theme");
    this.selectionIndex = this.themeIndex;
    this.requestRender();
  }

  private handleOptionPointer(scene: SetupScene, option: number, intent: PointerIntent): void {
    if (intent.kind !== "activate" || scene !== this.scene) return;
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
      if (wasMoving) {
        this.motion.settleIntro();
      }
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

  private renderBody(width: number): RenderEntry[] {
    if (this.scene === "intro") {
      return [
        ...this.logo.render(width, this.motion.gemFrame()).map((text) => ({
          text,
          center: true,
          fit: true,
        })),
        ...this.motion.intro.render(width).map((text) => ({ text, center: true })),
      ];
    }
    if (this.scene === "theme") {
      return this.choiceBody(
        "setup · theme",
        "choose the palette that should be used by SyPi",
        THEME_OPTIONS.map((option) => option.label),
        "up/down move  enter continue  esc back  q setup options",
        width,
      );
    }
    if (this.scene === "analytics") {
      return this.choiceBody(
        "setup · diagnostics",
        "optional and off by default; change it later in /settings",
        ANALYTICS_OPTIONS.map((option) => option.label),
        "up/down move  enter continue  esc back  q setup options",
        width,
      );
    }
    if (this.scene === "provider") {
      const activityFrame = this.motion.activityFrame();
      return this.choiceBody(
        "setup · model access",
        this.catalogLoading
          ? activityFrame === undefined
            ? "loading provider choices"
            : `${spinnerFrame(activityFrame)} loading provider choices`
          : (this.notice ??
              "choose configured access, add an API key, pick a model, or start offline"),
        PROVIDER_OPTIONS,
        "up/down move  enter choose  r retry catalog  o offline  esc back  q setup options",
        width,
      );
    }
    if (this.scene === "providers") {
      const title =
        this.providerListKind === "available"
          ? "setup · configured providers"
          : "setup · connect a provider";
      const detail =
        this.providerCandidates.length === 0 && this.search.query("providers") !== ""
          ? `no providers match "${this.search.query("providers")}"`
          : this.providerListKind === "available"
            ? "select access already configured for this machine"
            : "choose a browser sign-in or add a provider API key";
      return this.choiceBody(
        title,
        detail,
        this.providerCandidates.map((provider) => this.providerLabel(provider)),
        "up/down move  enter choose  / search  esc back",
        width,
        { query: this.search.query("providers"), active: this.search.isActive("providers") },
      );
    }
    if (this.scene === "models") {
      return this.choiceBody(
        "setup · known models",
        this.modelCandidates.length === 0 && this.search.query("models") !== ""
          ? `no models match "${this.search.query("models")}"`
          : (this.notice ?? "select a model to save as the default for new sessions"),
        this.modelCandidates.map((model) => `${model.provider}/${model.model}`),
        "up/down move  enter choose  / search  esc back",
        width,
        { query: this.search.query("models"), active: this.search.isActive("models") },
      );
    }
    if (this.scene === "extensions") {
      const selected = this.extensionCandidates[this.selectionIndex];
      const selectedCount = this.selectedExtensions.size;
      const detail =
        selected === undefined
          ? `${selectedCount} selected · optional; enter continues without adding extensions`
          : `${selected.summary} · ${firstRunExtensionRequirements(selected)} · selected choices are saved for first launch`;
      return this.choiceBody(
        "setup · official extensions",
        detail,
        this.extensionCandidates.map((extension) =>
          firstRunExtensionLabel(extension, this.selectedExtensions.has(extension.source)),
        ),
        "space toggle  enter continue  / search  esc back",
        width,
        {
          query: this.search.query("extensions"),
          active: this.search.isActive("extensions"),
          alignLeft: true,
        },
      );
    }
    if (this.scene === "auth") return this.authBody(width);
    return this.choiceBody(
      "setup options",
      "skip saves this choice; leave asks again on the next start",
      EXIT_OPTIONS,
      "up/down move  enter choose  esc back",
      width,
    );
  }

  private choiceBody(
    title: string,
    detail: string,
    labels: readonly string[],
    hint: string,
    columns: number,
    search?: {
      readonly query: string;
      readonly active: boolean;
      readonly alignLeft?: boolean;
    },
  ): RenderEntry[] {
    const alignLeft = search?.alignLeft === true;
    const indicator = this.stepIndicator(columns);
    const entries: RenderEntry[] = [
      {
        text: theme.fg("dim", `${APP_NAME}  ·  setup${indicator === "" ? "" : `  ${indicator}`}`),
        center: !alignLeft,
        fit: true,
      },
      { text: this.renderTitle(title), center: !alignLeft, fit: true },
      { text: this.renderSceneRule(columns), center: !alignLeft, fit: true },
      { text: theme.fg("muted", detail), center: !alignLeft, detail: true },
      { text: "" },
    ];
    if (search !== undefined) {
      entries.push({
        text: theme.fg(
          search.active ? "accent" : "dim",
          search.query === "" ? "search  / to filter" : `search  ${search.query}`,
        ),
        center: !alignLeft,
        fit: true,
      });
      entries.push({ text: "" });
    }
    labels.forEach((label, index) => {
      entries.push({
        text: this.optionLine(label, index),
        center: !alignLeft,
        option: index,
        fit: true,
      });
      if (columns >= 40 && labels.length <= 8 && index < labels.length - 1) {
        entries.push({ text: "" });
      }
    });
    if (labels.length > 0) {
      entries.push({ text: "" });
    }
    entries.push({
      text: theme.fg("dim", this.compactHint(hint, columns)),
      center: !alignLeft,
      footer: true,
    });
    return entries;
  }

  private renderTitle(title: string): string {
    return theme.bold(theme.fg("accent", title));
  }

  private renderSceneRule(columns: number): string {
    const width = Math.min(RULE_MAX_COLUMNS, Math.max(8, columns - 8));
    const frame = this.motion.sceneFrame();
    const accentWidth = frame === undefined ? width : Math.min(width, 4 + frame * 5);
    return `${theme.fg("borderAccent", "─".repeat(accentWidth))}${theme.fg(
      "borderMuted",
      "─".repeat(width - accentWidth),
    )}`;
  }

  private providerLabel(provider: FirstRunProvider): string {
    if (this.providerListKind !== "authorization") return provider.name;
    if (provider.authorization === "api_key") return `${provider.name} · API key`;
    if (provider.authorization === "oauth") return `${provider.name} · browser sign-in`;
    return provider.name;
  }

  /** Preserve the primary action in the eight-row recovery viewport. */
  private compactHint(hint: string, columns: number): string {
    if (columns > 20) return hint;
    if (hint.includes("setup options")) {
      if (hint.includes("continue")) return "enter continue  esc back";
      return "enter choose  esc back";
    }
    if (hint.includes("begin")) return "enter begin  esc";
    if (hint.includes("continue")) return "enter continue  esc";
    if (hint.includes("submit")) return "enter submit  esc";
    if (hint.includes("/ search")) return "/ search  esc back";
    if (hint.includes("choose")) return "enter choose  esc";
    return "enter  esc";
  }

  /** Which position in the choice sequence the current scene holds; the exit menu reports the scene it overlays. */
  private stepIndicator(columns: number): string {
    const scene = this.scene === "exit" ? this.sceneBeforeExit : this.scene;
    const steps =
      this.extensionOptions.length === 0 ? SETUP_STEPS : [...SETUP_STEPS, "extensions" as const];
    const index = steps.indexOf(scene);
    if (index === -1) return "";
    const step = index + 1;
    const total = steps.length;
    if (columns < STEP_DOTS_MIN_COLUMNS) {
      return `${step}/${total}`;
    }
    return steps
      .map((_, dotIndex) => {
        if (dotIndex === index) return theme.bold(theme.fg("accent", "●"));
        return dotIndex < index ? theme.fg("accent", "●") : theme.fg("dim", "○");
      })
      .join(" ");
  }

  private authBody(width: number): RenderEntry[] {
    const prompt = this.authorization.prompt;
    const indicator = this.stepIndicator(width);
    const provider = this.authorization.provider;
    const title =
      provider?.authorization === "api_key"
        ? `setup · add API key · ${provider.name}`
        : `setup · connect ${provider?.name ?? "provider"}`;
    const entries: RenderEntry[] = [
      {
        text: theme.fg("dim", `${APP_NAME}  ·  setup${indicator === "" ? "" : `  ${indicator}`}`),
        center: true,
        fit: true,
      },
      { text: this.renderTitle(title), center: true, fit: true },
      { text: this.renderSceneRule(width), center: true, fit: true },
      {
        text: theme.fg("muted", this.authorization.notice ?? "waiting for provider authorization"),
        center: true,
        detail: true,
      },
    ];
    if (this.authorization.url !== undefined)
      entries.push({ text: theme.fg("text", this.authorization.url), center: true, detail: true });
    if (this.authorization.deviceCode !== undefined)
      entries.push({
        text: theme.fg("warning", `code: ${this.authorization.deviceCode}`),
        center: true,
      });
    if (prompt?.type === "select") {
      entries.push(
        ...prompt.options.map((option, index) => ({
          text: this.optionLine(option.label, index, this.authorization.selectedIndex),
          option: index,
          fit: true,
          center: true,
        })),
      );
      entries.push({ text: "" });
      entries.push({
        text: theme.fg("dim", this.compactHint("up/down move  enter choose  esc close", width)),
        center: true,
        footer: true,
      });
      return entries;
    }
    if (prompt !== undefined) {
      entries.push({ text: theme.fg("text", prompt.message), center: true, detail: true });
      if (prompt.placeholder)
        entries.push({ text: theme.fg("muted", prompt.placeholder), center: true });
      // Secrets (API keys) never reach the frame verbatim; scrollback and
      // captures would retain them.
      const shown =
        prompt.type === "secret"
          ? "•".repeat(Array.from(this.authorization.input).length)
          : this.authorization.input;
      entries.push({ text: theme.fg("accent", `> ${shown}`), center: true });
      entries.push({ text: "" });
      entries.push({
        text: theme.fg(
          "dim",
          this.compactHint(
            this.authorization.url === undefined
              ? "enter submit  esc close"
              : "ctrl+c copy URL  enter submit  esc close",
            width,
          ),
        ),
        center: true,
        footer: true,
      });
      return entries;
    }
    entries.push({ text: "" });
    entries.push({
      text: theme.fg("dim", this.compactHint("b open browser  c copy URL  esc close", width)),
      center: true,
      footer: true,
    });
    return entries;
  }

  private optionLine(label: string, index: number, selectedIndex = this.selectionIndex): string {
    if (index === selectedIndex) {
      return theme.bold(theme.fg("accent", `> ${label}`));
    }
    return theme.fg("muted", `  ${label}`);
  }

  private selectionDelta(keyData: string): -1 | 0 | 1 {
    const keybindings = getKeybindings();
    if (keybindings.matches(keyData, "tui.select.up") || keyData === "k") return -1;
    if (keybindings.matches(keyData, "tui.select.down") || keyData === "j") return 1;
    return 0;
  }

  private selectionCount(): number {
    switch (this.scene) {
      case "theme":
        return THEME_OPTIONS.length;
      case "analytics":
        return ANALYTICS_OPTIONS.length;
      case "provider":
        return PROVIDER_OPTIONS.length;
      case "providers":
        return this.providerCandidates.length;
      case "models":
        return this.modelCandidates.length;
      case "extensions":
        return this.extensionCandidates.length;
      case "exit":
        return EXIT_OPTIONS.length;
      case "auth":
        return this.authorization.selectionCount();
      default:
        return 0;
    }
  }

  private setSelection(index: number): void {
    if (this.scene === "auth") {
      this.authorization.setSelection(index);
      this.requestRender();
      return;
    }
    const count = this.selectionCount();
    if (count === 0) return;
    this.selectionIndex = Math.max(0, Math.min(count - 1, index));
    if (this.scene === "theme") {
      const selectedTheme = THEME_OPTIONS[this.selectionIndex];
      if (selectedTheme !== undefined) this.options.onThemePreview(selectedTheme.value);
    }
    this.requestRender();
  }

  private moveSelection(delta: -1 | 1): void {
    this.setSelection(this.selectionIndex + delta);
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
    if (this.scene === "auth") {
      this.authorization.confirmSelection();
    }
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

  private async finishAuthorization(provider: FirstRunProvider): Promise<void> {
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

  private failAuthorization(error: unknown): void {
    if (this.disposed || this.scene !== "auth") return;
    this.enterScene("provider");
    this.selectionIndex = 0;
    this.notice = authorizationFailedNotice(error);
    this.requestRender();
  }

  private cancelAuthorization(notice: string): void {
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

  private requestRender(): void {
    this.options.onRequestRender?.();
  }

  private isReady(): boolean {
    return this.options.isReady?.() ?? true;
  }
}
