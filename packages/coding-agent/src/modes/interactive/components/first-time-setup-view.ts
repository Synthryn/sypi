import {
  getKeybindings,
  type RenderContext,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";
import { APP_NAME } from "../../../config.ts";
import { spinnerFrame } from "../../../core/tui/index.ts";
import { theme } from "../theme/theme.ts";
import {
  ANALYTICS_OPTIONS,
  EXIT_OPTIONS,
  PROVIDER_OPTIONS,
  SETUP_STEPS,
  STEP_DOTS_MIN_COLUMNS,
  THEME_OPTIONS,
} from "./first-time-setup-constants.ts";
import {
  firstRunExtensionLabel,
  firstRunExtensionRequirements,
} from "./first-time-setup-search.ts";
import type { FirstRunProvider } from "../../../core/first-run-provider-route.ts";
import {
  RULE_MAX_COLUMNS,
  SETUP_TOP_PADDING,
  type RenderEntry,
} from "./first-time-setup-layout.ts";
import { FirstTimeSetupState } from "./first-time-setup-state.ts";

export abstract class FirstTimeSetupView extends FirstTimeSetupState {
  render(width: number, context?: RenderContext): string[] {
    const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
    const viewportRows = Math.max(8, this.options.viewportRows?.() ?? process.stdout.rows ?? 40);
    this.lastViewportRows = viewportRows;
    const body = this.renderBody(columns);
    const lines = this.layoutScene(body, columns, viewportRows);
    this.publishRegions(context, columns);
    return lines;
  }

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

  private windowOptionEntries(
    entries: readonly RenderEntry[],
    contentRows: number,
    availableRows: number,
  ): RenderEntry[] | undefined {
    const optionCount = entries.reduce(
      (count, entry) => (entry.option === undefined ? count : count + 1),
      0,
    );
    const maxVisible = Math.max(1, availableRows - (contentRows - optionCount) - 1);
    if (optionCount <= maxVisible) return undefined;
    const selection = this.currentSelection();
    const start = Math.max(
      0,
      Math.min(selection - Math.floor(maxVisible / 2), optionCount - maxVisible),
    );
    const end = start + maxVisible;
    const windowed = entries.filter(
      (entry) => entry.option === undefined || (entry.option >= start && entry.option < end),
    );
    while (windowed.at(-1)?.text === "") windowed.pop();
    windowed.push({
      text: theme.fg("dim", `  (${selection + 1}/${optionCount})`),
      fit: true,
    });
    return windowed;
  }

  private shiftPointerRows(offset: number): void {
    if (offset <= 0) return;
    const shifted = new Map<number, number>();
    for (const [row, option] of this.pointerRows) shifted.set(row + offset, option);
    this.pointerRows.clear();
    for (const [row, option] of shifted) this.pointerRows.set(row, option);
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

  private publishRegions(context: RenderContext | undefined, columns: number): void {
    if (context === undefined) return;
    if (this.scene === "intro") {
      context.publish({
        id: "setup-intro",
        column: 0,
        row: 0,
        width: columns,
        height: this.lastViewportRows,
        clickOnly: true,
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
        activateOnRelease: true,
        handlePointer: (intent) => this.handleOptionPointer(scene, option, intent),
      });
    }
  }

  private renderBody(width: number): RenderEntry[] {
    if (this.scene === "intro") {
      return [
        ...this.logo
          .render(width, this.motion.gemFrame())
          .map((text) => ({ text, center: true, fit: true })),
        ...this.motion.intro.render(width).map((text) => ({ text, center: true })),
      ];
    }
    if (this.scene === "theme") {
      return this.choiceBody(
        "setup · theme",
        "choose the palette that should be used by SyPi",
        THEME_OPTIONS.map((option) => option.label),
        "up/down/wheel move  enter/click continue  esc back  q setup options",
        width,
      );
    }
    if (this.scene === "analytics") {
      return this.choiceBody(
        "setup · diagnostics",
        "optional and off by default; change it later in /settings",
        ANALYTICS_OPTIONS.map((option) => option.label),
        "up/down/wheel move  enter/click continue  esc back  q setup options",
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
        "up/down/wheel move  enter/click choose  r retry catalog  o offline  esc back  q setup options",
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
        "up/down/wheel move  enter/click choose  / search  esc back",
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
        "up/down/wheel move  enter/click choose  / search  esc back",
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
        "up/down/wheel move  space/click toggle  enter continue  / search  esc back",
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
      "up/down/wheel move  enter/click choose  esc back",
      width,
    );
  }

  private choiceBody(
    title: string,
    detail: string,
    labels: readonly string[],
    hint: string,
    columns: number,
    search?: { readonly query: string; readonly active: boolean; readonly alignLeft?: boolean },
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
      if (columns >= 40 && labels.length <= 8 && index < labels.length - 1)
        entries.push({ text: "" });
    });
    if (labels.length > 0) entries.push({ text: "" });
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

  private compactHint(hint: string, columns: number): string {
    if (columns > 20) return hint;
    if (hint.includes("setup options")) {
      if (hint.includes("continue")) return "enter continue esc";
      return "enter choose  esc back";
    }
    if (hint.includes("begin")) return "enter begin  esc";
    if (hint.includes("continue")) return "enter continue  esc";
    if (hint.includes("submit")) return "enter submit  esc";
    if (hint.includes("/ search")) return "/ search  esc back";
    if (hint.includes("choose")) return "enter choose  esc";
    return "enter  esc";
  }

  private stepIndicator(columns: number): string {
    const scene = this.scene === "exit" ? this.sceneBeforeExit : this.scene;
    const steps =
      this.extensionOptions.length === 0 ? SETUP_STEPS : [...SETUP_STEPS, "extensions" as const];
    const index = steps.indexOf(scene);
    if (index === -1) return "";
    const step = index + 1;
    const total = steps.length;
    if (columns < STEP_DOTS_MIN_COLUMNS) return `${step}/${total}`;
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
        text: theme.fg(
          "dim",
          this.compactHint("up/down/wheel move  enter/click choose  esc close", width),
        ),
        center: true,
        footer: true,
      });
      return entries;
    }
    if (prompt !== undefined) {
      entries.push({ text: theme.fg("text", prompt.message), center: true, detail: true });
      if (prompt.placeholder)
        entries.push({ text: theme.fg("muted", prompt.placeholder), center: true });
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
    return index === selectedIndex
      ? theme.bold(theme.fg("accent", `> ${label}`))
      : theme.fg("muted", `  ${label}`);
  }

  protected selectionDelta(keyData: string): -1 | 0 | 1 {
    const keybindings = getKeybindings();
    if (keybindings.matches(keyData, "tui.select.up") || keyData === "k") return -1;
    if (keybindings.matches(keyData, "tui.select.down") || keyData === "j") return 1;
    return 0;
  }

  protected selectionCount(): number {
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

  protected setSelection(index: number): void {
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

  protected currentSelection(): number {
    return this.scene === "auth" ? this.authorization.selectedIndex : this.selectionIndex;
  }

  protected moveSelection(delta: -1 | 1): void {
    this.setSelection(this.currentSelection() + delta);
  }
}
