import type { AuthEvent, AuthInteraction, AuthPrompt } from "@synthryn/sypi-ai";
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
import type { FirstRunModelSelection } from "../../../core/settings-manager.ts";
import { Intro, type MotionLevel } from "../../../core/tui/index.ts";
import { type TerminalTheme, theme } from "../theme/theme.ts";
import { SynthrynLogoComponent } from "./synthryn-logo.ts";

// Control characters via their char codes so none appear literally in the
// regex source (no-control-regex); built once, not per keystroke.
const PRINTABLE_INPUT = new RegExp(
  `^[^${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]+$`,
  "u",
);

export type FirstTimeSetupResult =
  | {
      readonly kind: "completed";
      readonly theme: TerminalTheme;
      readonly shareAnalytics: boolean;
      readonly modelSelection?: FirstRunModelSelection;
    }
  | { readonly kind: "skipped" };

export type MotionSchedule = (periodMs: number, callback: () => void) => () => void;

export type FirstRunAuthorization = "oauth" | "api_key";

export interface FirstRunProviderModel {
  readonly provider: string;
  readonly model: string;
}

export interface FirstRunProvider {
  readonly id: string;
  readonly name: string;
  readonly configured: boolean;
  readonly authorization?: FirstRunAuthorization;
  readonly models: readonly FirstRunProviderModel[];
}

export interface FirstRunProviderCatalog {
  readonly providers: readonly FirstRunProvider[];
}

/** Provider catalog and login boundary used by first-run setup. */
export interface FirstRunProviderRoute {
  catalog(allowNetwork: boolean): Promise<FirstRunProviderCatalog>;
  authorize(provider: string, interaction: AuthInteraction): Promise<void>;
}

export interface FirstTimeSetupOptions {
  readonly detectedTheme: TerminalTheme;
  readonly motionLevel?: MotionLevel;
  readonly now?: () => number;
  readonly schedule?: MotionSchedule;
  readonly providerRoute?: FirstRunProviderRoute;
  readonly copyText?: (text: string) => Promise<void>;
  readonly openUrl?: (url: string) => Promise<void>;
  readonly onThemePreview: (themeName: TerminalTheme) => void;
  readonly onRequestRender?: () => void;
  readonly onSubmit: (result: FirstTimeSetupResult) => void;
  readonly onCancel: () => void;
}

const THEME_OPTIONS: ReadonlyArray<{ value: TerminalTheme; label: string }> = [
  { value: "dark", label: "dark terminal palette" },
  { value: "light", label: "light terminal palette" },
];

const ANALYTICS_OPTIONS: ReadonlyArray<{ value: boolean; label: string }> = [
  { value: false, label: "keep diagnostics local" },
  { value: true, label: "share anonymous diagnostics" },
];

const PROVIDER_OPTIONS = [
  "use configured provider",
  "connect a provider",
  "choose a known model",
  "continue offline",
] as const;

const EXIT_OPTIONS = ["resume setup", "skip future setup", "leave setup pending"] as const;

type SetupScene =
  | "intro"
  | "theme"
  | "analytics"
  | "provider"
  | "providers"
  | "models"
  | "auth"
  | "exit";
type ProviderListKind = "available" | "authorization";

/** The choice scenes in flow order; the step indicator tracks position in this sequence. */
const SETUP_STEPS: readonly SetupScene[] = [
  "theme",
  "analytics",
  "provider",
  "providers",
  "auth",
  "models",
];

/** Below this width the step indicator collapses from dots to "n/N". */
const STEP_DOTS_MIN_COLUMNS = 28;

interface RenderEntry {
  readonly text: string;
  readonly option?: number;
  /** Pinned to the bottom of the fullscreen surface as a legend. */
  readonly footer?: boolean;
  /** Detail paragraph; collapsed to one truncated line when the scene overflows. */
  readonly detail?: boolean;
  /** Centered horizontally in the intro hero when it fits on one line. */
  readonly center?: boolean;
  /** One unbroken line, truncated to the surface width. */
  readonly fit?: boolean;
  /** Full-width dim rule under the scene title. */
  readonly rule?: boolean;
}

interface PendingAuthPrompt {
  readonly prompt: AuthPrompt;
  resolve(value: string): void;
  reject(error: Error): void;
}

function scheduleInterval(periodMs: number, callback: () => void): () => void {
  const interval = setInterval(callback, periodMs);
  interval.unref();
  return () => clearInterval(interval);
}

function unavailableRoute(): FirstRunProviderRoute {
  return {
    catalog: async () => ({ providers: [] }),
    authorize: async () => Promise.reject(new Error("provider: authorization is unavailable")),
  };
}

function conciseError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Package-owned first-run flow with a credentialless provider and model route. */
export class FirstTimeSetupComponent implements Component {
  private readonly options: FirstTimeSetupOptions;
  private readonly providerRoute: FirstRunProviderRoute;
  private readonly providerRouteEnabled: boolean;
  private scene: SetupScene = "intro";
  private sceneBeforeExit: Exclude<SetupScene, "exit"> = "intro";
  private selectionBeforeExit = 0;
  private themeIndex: number;
  private analyticsIndex = 0;
  private selectionIndex = 0;
  private exitIndex = 0;
  private readonly intro: Intro;
  private readonly logo = new SynthrynLogoComponent();
  private stopMotion: (() => void) | undefined;
  private disposed = false;
  private catalog: FirstRunProviderCatalog = { providers: [] };
  private catalogLoaded = false;
  private providerListKind: ProviderListKind = "available";
  private providerCandidates: readonly FirstRunProvider[] = [];
  private modelCandidates: readonly FirstRunProviderModel[] = [];
  private activeProvider: FirstRunProvider | undefined;
  private notice: string | undefined;
  private authUrl: string | undefined;
  private authDeviceCode: string | undefined;
  private authInput = "";
  private pendingAuthPrompt: PendingAuthPrompt | undefined;
  private authAbort: AbortController | undefined;
  private readonly pointerRows = new Map<number, number>();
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
    this.themeIndex = Math.max(
      0,
      THEME_OPTIONS.findIndex((option) => option.value === options.detectedTheme),
    );
    this.intro = new Intro({
      level: options.motionLevel ?? "full",
      foreground: (color, text) => theme.fg(color, text),
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    this.intro.start();
    const periodMs = this.intro.periodMs;
    if (periodMs > 0) {
      this.stopMotion = (options.schedule ?? scheduleInterval)(periodMs, () => {
        if (this.disposed) return;
        if (this.intro.done) this.stopIntroMotion();
        this.requestRender();
      });
    }
  }

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    const viewportRows = Math.max(8, process.stdout.rows ?? 40);
    this.lastViewportRows = viewportRows;
    const body = this.renderBody(columns);
    const lines = this.layoutScene(body, columns, viewportRows);
    this.publishRegions(context, columns);
    return lines;
  }

  /**
   * Compose one fullscreen frame: scene content centered in the space above
   * the legend, the legend pinned to the bottom, and the gap padded so the
   * surface fills the viewport. A wrapped detail that would push the legend
   * off a short terminal collapses to a single truncated line instead.
   */
  private layoutScene(body: RenderEntry[], columns: number, viewportRows: number): string[] {
    this.pointerRows.clear();
    let contentEntries: RenderEntry[] = [];
    const footerEntries: RenderEntry[] = [];
    for (const entry of body) {
      (entry.footer === true ? footerEntries : contentEntries).push(entry);
    }
    // The gem mark leads the intro scene; image-capable terminals draw the
    // PNG mark, others the ASCII gem, so the brand moment never depends on
    // image support. Surfaces narrower than the mark keep their text frame.
    const leading = this.scene === "intro" ? this.logo.render(columns) : [];
    let content = this.renderEntries(contentEntries, columns, leading);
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
      content = this.renderEntries(contentEntries, columns, leading);
    }
    if (content.length + footer.length > viewportRows) {
      const windowed = this.windowOptionEntries(
        contentEntries,
        content.length,
        viewportRows - footer.length,
      );
      if (windowed !== undefined) {
        this.pointerRows.clear();
        content = this.renderEntries(windowed, columns, leading);
      }
    }
    if (content.length + footer.length < viewportRows) {
      // Every scene reads as a centered moment above the pinned legend,
      // the intro splash and the choice scenes alike. The frame still
      // fills the viewport (legend last), so the full-screen hit region
      // never shifts off the pointer rows.
      const available = Math.max(0, viewportRows - footer.length);
      const padTop = Math.max(0, Math.floor((available - content.length) / 2));
      const midPad = Math.max(0, viewportRows - padTop - content.length - footer.length);
      this.shiftPointerRows(padTop);
      return [
        ...Array.from({ length: padTop }, () => ""),
        ...content,
        ...Array.from({ length: midPad }, () => ""),
        ...footer,
      ];
    }
    return [...content, ...footer];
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

  private renderEntries(
    entries: RenderEntry[],
    columns: number,
    prefix: readonly string[] = [],
  ): string[] {
    const lines = [...prefix];
    let row = lines.length;
    for (const entry of entries) {
      if (entry.rule === true) {
        lines.push(theme.fg("dim", "─".repeat(columns)));
        if (entry.option !== undefined) this.pointerRows.set(row, entry.option);
        row += 1;
        continue;
      }
      if (entry.fit === true) {
        lines.push(truncateToWidth(entry.text, columns, ""));
        if (entry.option !== undefined) this.pointerRows.set(row, entry.option);
        row += 1;
        continue;
      }
      const wrapped =
        entry.text === "" ? [""] : wrapTextWithAnsi(entry.text, Math.max(1, columns - 2));
      const centered = entry.center === true && wrapped.length === 1;
      for (const line of wrapped) {
        lines.push(centered ? this.centerLine(line, columns) : truncateToWidth(line, columns, ""));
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
    this.intro.settle();
    this.stopIntroMotion();
    this.scene = "theme";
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
    this.confirmSelection();
  }

  handleInput(keyData: string): void {
    if (this.disposed) return;
    if (this.scene === "auth") {
      this.handleAuthInput(keyData);
      return;
    }
    const keybindings = getKeybindings();
    const cancel = keybindings.matches(keyData, "tui.select.cancel");
    if (this.scene === "exit") {
      this.handleExitInput(keyData, cancel);
      return;
    }
    if (cancel) {
      if (this.scene === "providers" || this.scene === "models") {
        // Sub-lists return to the model-access hub, as their "esc back"
        // hint promises; only hub scenes open the setup options menu.
        this.scene = "provider";
        this.selectionIndex = 0;
        this.notice = undefined;
        this.requestRender();
        return;
      }
      this.sceneBeforeExit = this.scene;
      this.selectionBeforeExit = this.selectionIndex;
      this.scene = "exit";
      this.exitIndex = 0;
      this.selectionIndex = 0;
      this.requestRender();
      return;
    }
    if (this.scene === "intro") {
      const wasMoving = !this.intro.done;
      if (wasMoving) {
        this.intro.settle();
        this.stopIntroMotion();
      }
      if (keybindings.matches(keyData, "tui.select.confirm") || keyData === "\n") {
        this.scene = "theme";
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

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopIntroMotion();
    this.cancelAuthorization();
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
        ...this.intro.render(width).map((text) => ({ text, center: true })),
        { text: "" },
        { text: theme.bold(theme.fg("text", `welcome to ${APP_NAME}`)), center: true },
        {
          text:
            width >= 28 ? theme.fg("muted", "your code stays yours; choices stay reversible") : "",
          center: true,
        },
        {
          text:
            width >= 44
              ? theme.fg("muted", "edit choices in /settings; replay with sypi --setup")
              : "",
          center: true,
        },
        { text: theme.fg("dim", "enter begin  esc setup options"), center: true, footer: true },
      ];
    }
    if (this.scene === "theme") {
      return this.choiceBody(
        "setup · appearance",
        `start with ${this.options.detectedTheme}; change it later in /settings`,
        THEME_OPTIONS.map((option) => option.label),
        "up/down move  enter continue  esc setup options",
        width,
      );
    }
    if (this.scene === "analytics") {
      return this.choiceBody(
        "setup · diagnostics",
        "optional and off by default; change it later in /settings",
        ANALYTICS_OPTIONS.map((option) => option.label),
        "up/down move  enter continue  esc setup options",
        width,
      );
    }
    if (this.scene === "provider") {
      return this.choiceBody(
        "setup · model access",
        this.notice ??
          "choose a provider, a known model, or an offline start; /model and /login stay available",
        PROVIDER_OPTIONS,
        "up/down move  enter choose  r retry catalog  o offline  esc setup options",
        width,
      );
    }
    if (this.scene === "providers") {
      const title =
        this.providerListKind === "available"
          ? "setup · configured providers"
          : "setup · connect a provider";
      const detail =
        this.providerListKind === "available"
          ? "select access already configured for this machine"
          : "credentials come from the provider's own credential store";
      return this.choiceBody(
        title,
        detail,
        this.providerCandidates.map((provider) => provider.name),
        "up/down move  enter choose  esc back",
        width,
      );
    }
    if (this.scene === "models") {
      return this.choiceBody(
        "setup · known models",
        this.notice ?? "select a model to save as the default for new sessions",
        this.modelCandidates.map((model) => `${model.provider}/${model.model}`),
        "up/down move  enter choose  esc back",
        width,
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
  ): RenderEntry[] {
    const indicator = this.stepIndicator(columns);
    const entries: RenderEntry[] = [
      { text: theme.bold(theme.fg("accent", title)), fit: true },
      { text: "", rule: true },
      { text: theme.fg("muted", detail), detail: true },
      ...labels.map((label, index) => ({
        text: this.optionLine(label, index),
        option: index,
        fit: true,
      })),
    ];
    // The step indicator pins just above the legend so the position in the
    // flow is legible without crowding the key hint.
    if (indicator !== "") entries.push({ text: theme.fg("dim", indicator), footer: true });
    entries.push({ text: theme.fg("dim", hint), footer: true });
    return entries;
  }

  /** Which position in the choice sequence the current scene holds; the exit menu reports the scene it overlays. */
  private stepIndicator(columns: number): string {
    const scene = this.scene === "exit" ? this.sceneBeforeExit : this.scene;
    const index = SETUP_STEPS.indexOf(scene);
    if (index === -1) return "";
    const step = index + 1;
    const total = SETUP_STEPS.length;
    if (columns < STEP_DOTS_MIN_COLUMNS) {
      return `${step}/${total}`;
    }
    return SETUP_STEPS.map((_, dotIndex) => {
      if (dotIndex === index) return theme.bold(theme.fg("accent", "●"));
      return dotIndex < index ? theme.fg("accent", "●") : theme.fg("dim", "○");
    }).join(" ");
  }

  private authBody(width: number): RenderEntry[] {
    const prompt = this.pendingAuthPrompt?.prompt;
    const indicator = this.stepIndicator(width);
    const entries: RenderEntry[] = [
      {
        text: theme.bold(
          theme.fg("accent", `setup · connect ${this.activeProvider?.name ?? "provider"}`),
        ),
        fit: true,
      },
      { text: "", rule: true },
      {
        text: theme.fg("muted", this.notice ?? "waiting for provider authorization"),
        detail: true,
      },
    ];
    if (this.authUrl !== undefined)
      entries.push({ text: theme.fg("text", this.authUrl), detail: true });
    if (this.authDeviceCode !== undefined)
      entries.push({ text: theme.fg("warning", `code: ${this.authDeviceCode}`) });
    if (prompt?.type === "select") {
      entries.push(
        ...prompt.options.map((option, index) => ({
          text: this.optionLine(option.label, index),
          option: index,
          fit: true,
        })),
      );
      if (indicator !== "") entries.push({ text: theme.fg("dim", indicator), footer: true });
      entries.push({
        text: theme.fg("dim", "up/down move  enter choose  esc cancel"),
        footer: true,
      });
      return entries;
    }
    if (prompt !== undefined) {
      entries.push({ text: theme.fg("text", prompt.message), detail: true });
      if (prompt.placeholder) entries.push({ text: theme.fg("muted", prompt.placeholder) });
      // Secrets (API keys) never reach the frame verbatim; scrollback and
      // captures would retain them.
      const shown =
        prompt.type === "secret" ? "•".repeat([...this.authInput].length) : this.authInput;
      entries.push({ text: theme.fg("accent", `> ${shown}`) });
      if (indicator !== "") entries.push({ text: theme.fg("dim", indicator), footer: true });
      entries.push({
        text: theme.fg(
          "dim",
          this.authUrl === undefined
            ? "enter submit  esc cancel"
            : "ctrl+c copy URL  enter submit  esc cancel",
        ),
        footer: true,
      });
      return entries;
    }
    if (indicator !== "") entries.push({ text: theme.fg("dim", indicator), footer: true });
    entries.push({
      text: theme.fg("dim", "b open browser  c copy URL  m manual code  esc cancel"),
      footer: true,
    });
    return entries;
  }

  private optionLine(label: string, index: number): string {
    if (index === this.selectionIndex) {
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
      case "exit":
        return EXIT_OPTIONS.length;
      case "auth":
        return this.pendingAuthPrompt?.prompt.type === "select"
          ? this.pendingAuthPrompt.prompt.options.length
          : 0;
      default:
        return 0;
    }
  }

  private setSelection(index: number): void {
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
      this.scene = "analytics";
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
      this.scene = "provider";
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
        this.showModels(provider.models, `using ${provider.name}`);
      }
      return;
    }
    if (this.scene === "models") {
      const selection = this.modelCandidates[this.selectionIndex];
      if (selection !== undefined && this.isKnownModel(selection)) this.complete(selection);
      return;
    }
    if (this.scene === "auth" && this.pendingAuthPrompt?.prompt.type === "select") {
      const option = this.pendingAuthPrompt.prompt.options[this.selectionIndex];
      if (option !== undefined) this.resolveAuthPrompt(option.id);
    }
  }

  private confirmProviderRoute(): void {
    switch (this.selectionIndex) {
      case 0:
        this.providerListKind = "available";
        this.providerCandidates = this.catalog.providers.filter(
          (provider) => provider.configured && provider.models.length > 0,
        );
        if (this.providerCandidates.length === 0) {
          this.notice =
            "provider: no configured providers; authorize one, choose a known model, or continue offline";
          this.requestRender();
          return;
        }
        this.scene = "providers";
        this.selectionIndex = 0;
        this.requestRender();
        return;
      case 1:
        this.providerListKind = "authorization";
        this.providerCandidates = this.catalog.providers.filter(
          (provider) => provider.authorization !== undefined && provider.models.length > 0,
        );
        if (this.providerCandidates.length === 0) {
          this.notice =
            "provider: no supported authorization is available; choose a known model or continue offline";
          this.requestRender();
          return;
        }
        this.scene = "providers";
        this.selectionIndex = 0;
        this.requestRender();
        return;
      case 2:
        this.showModels(
          this.catalog.providers.flatMap((provider) => provider.models),
          "bundled catalog; no credential written",
        );
        return;
      case 3:
        this.complete(undefined);
        return;
    }
  }

  private showModels(models: readonly FirstRunProviderModel[], notice: string): void {
    this.modelCandidates = models.filter((model) => this.isKnownModel(model));
    if (this.modelCandidates.length === 0) {
      this.scene = "provider";
      this.selectionIndex = 0;
      this.notice =
        "provider: no bundled models for this choice; retry catalog or continue offline";
      this.requestRender();
      return;
    }
    this.scene = "models";
    this.selectionIndex = 0;
    this.notice = notice;
    this.requestRender();
  }

  private isKnownModel(selection: FirstRunProviderModel): boolean {
    return this.catalog.providers.some(
      (provider) =>
        provider.id === selection.provider &&
        provider.models.some((model) => model.model === selection.model),
    );
  }

  private async loadCatalog(allowNetwork: boolean): Promise<void> {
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
    }
    this.requestRender();
  }

  private startAuthorization(provider: FirstRunProvider): void {
    this.activeProvider = provider;
    this.authUrl = undefined;
    this.authDeviceCode = undefined;
    this.authInput = "";
    this.pendingAuthPrompt = undefined;
    this.authAbort = new AbortController();
    this.scene = "auth";
    this.selectionIndex = 0;
    this.notice = "starting provider authorization";
    this.requestRender();
    const interaction: AuthInteraction = {
      signal: this.authAbort.signal,
      prompt: (prompt) => this.waitForAuthPrompt(prompt),
      notify: (event) => this.handleAuthEvent(event),
    };
    void this.providerRoute.authorize(provider.id, interaction).then(
      () => void this.finishAuthorization(provider),
      (error: unknown) => this.failAuthorization(error),
    );
  }

  private async finishAuthorization(provider: FirstRunProvider): Promise<void> {
    if (this.disposed || this.scene !== "auth") return;
    this.pendingAuthPrompt = undefined;
    this.authAbort = undefined;
    try {
      await this.loadCatalog(false);
      const updated =
        this.catalog.providers.find((candidate) => candidate.id === provider.id) ?? provider;
      this.showModels(updated.models, `provider: ${updated.name} connected; select a model`);
    } catch (error) {
      this.failAuthorization(error);
    }
  }

  private failAuthorization(error: unknown): void {
    if (this.disposed || this.scene !== "auth") return;
    this.rejectAuthPrompt(new Error("provider: authorization cancelled"));
    this.authAbort = undefined;
    this.scene = "provider";
    this.selectionIndex = 0;
    this.notice = `provider: authorization returned without a default model: ${conciseError(error)}; choose another route`;
    this.requestRender();
  }

  private handleAuthEvent(event: AuthEvent): void {
    if (this.disposed || this.scene !== "auth") return;
    switch (event.type) {
      case "auth_url":
        this.authUrl = event.url;
        this.notice =
          event.instructions ?? "open or copy this full URL, then use manual code if needed";
        break;
      case "device_code":
        this.authUrl = event.verificationUri;
        this.authDeviceCode = event.userCode;
        this.notice = "open or copy this full URL, then enter the displayed code";
        break;
      case "info":
        this.notice = event.message;
        break;
      case "progress":
        this.notice = event.message;
        break;
    }
    this.requestRender();
  }

  private waitForAuthPrompt(prompt: AuthPrompt): Promise<string> {
    return new Promise((resolve, reject) => {
      if (this.disposed || this.scene !== "auth") {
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
      this.requestRender();
    });
  }

  private handleAuthInput(keyData: string): void {
    const keybindings = getKeybindings();
    if (keybindings.matches(keyData, "tui.select.cancel")) {
      this.cancelAuthorization();
      this.scene = "provider";
      this.selectionIndex = 0;
      this.notice = "provider: authorization cancelled; choose another route";
      this.requestRender();
      return;
    }
    const prompt = this.pendingAuthPrompt?.prompt;
    if (prompt?.type === "select") {
      const delta = this.selectionDelta(keyData);
      if (delta !== 0) {
        this.moveSelection(delta);
        return;
      }
      if (keybindings.matches(keyData, "tui.select.confirm") || keyData === "\n")
        this.confirmSelection();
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
        this.requestRender();
        return;
      }
      if (PRINTABLE_INPUT.test(keyData)) {
        this.authInput += keyData;
        this.requestRender();
      }
      return;
    }
    if (keyData.toLowerCase() === "b") {
      void this.openAuthorizationBrowser();
      return;
    }
    if (keyData.toLowerCase() === "c") {
      void this.copyAuthorizationUrl();
      return;
    }
    if (keyData.toLowerCase() === "m") {
      this.notice = "provider: manual code becomes available when this provider requests it";
      this.requestRender();
    }
  }

  private async openAuthorizationBrowser(): Promise<void> {
    if (this.authUrl === undefined || this.options.openUrl === undefined) {
      this.notice = "provider: browser unavailable; copy the URL or use manual code";
      this.requestRender();
      return;
    }
    try {
      await this.options.openUrl(this.authUrl);
      this.notice = "provider: browser opened; return here to finish authorization";
    } catch (error) {
      this.cancelAuthorization();
      this.scene = "provider";
      this.selectionIndex = 0;
      this.notice = `provider: browser unavailable: ${conciseError(error)}; copy the URL or use manual code`;
    }
    this.requestRender();
  }

  private async copyAuthorizationUrl(): Promise<void> {
    if (this.authUrl === undefined || this.options.copyText === undefined) {
      this.notice = "provider: copy unavailable; URL remains visible for manual use";
      this.requestRender();
      return;
    }
    try {
      await this.options.copyText(this.authUrl);
      this.notice = "provider: URL copied; complete authorization, then return here";
    } catch (error) {
      this.notice = `provider: copy failed: ${conciseError(error)}; URL remains visible for manual use`;
    }
    this.requestRender();
  }

  private resolveAuthPrompt(value: string): void {
    const pending = this.pendingAuthPrompt;
    this.pendingAuthPrompt = undefined;
    this.authInput = "";
    pending?.resolve(value);
    this.requestRender();
  }

  private rejectAuthPrompt(error: Error): void {
    const pending = this.pendingAuthPrompt;
    this.pendingAuthPrompt = undefined;
    pending?.reject(error);
  }

  private cancelAuthorization(): void {
    this.rejectAuthPrompt(new Error("provider: authorization cancelled"));
    this.authAbort?.abort();
    this.authAbort = undefined;
  }

  private handleExitInput(keyData: string, cancel: boolean): void {
    if (cancel) {
      this.scene = this.sceneBeforeExit;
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
      this.scene = this.sceneBeforeExit;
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
    this.options.onSubmit({
      kind: "completed",
      theme: selectedTheme.value,
      shareAnalytics: selectedAnalytics.value,
      ...(selection === undefined
        ? {}
        : { modelSelection: { provider: selection.provider, model: selection.model } }),
    });
  }

  private requestRender(): void {
    this.options.onRequestRender?.();
  }

  private stopIntroMotion(): void {
    const stop = this.stopMotion;
    this.stopMotion = undefined;
    stop?.();
  }
}
