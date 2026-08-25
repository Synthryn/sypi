import type { TUI } from "@synthryn/sypi-tui";
import type { SettingsManager } from "../../../core/settings-manager.ts";
import {
  getAvailableThemes,
  DEFAULT_THEME,
  initTheme,
  parseAutoThemeSetting,
  resolveThemeAppearance,
  setTheme,
  setThemeInstance,
  type AppliedTerminalTheme,
  type TerminalTheme,
  type Theme,
} from "./theme.ts";

type ThemeResult = { success: boolean; error?: string };

export class InteractiveThemeController {
  private readonly ui: TUI;
  private readonly settingsManager: SettingsManager;
  private readonly showError: (message: string) => void;
  private readonly onChanged: () => void;
  private terminalTheme: AppliedTerminalTheme = "dark";
  private activeThemeName: string | undefined;
  private autoSyncEnabled = false;

  constructor(
    ui: TUI,
    settingsManager: SettingsManager,
    showError: (message: string) => void,
    onChanged: () => void,
  ) {
    this.ui = ui;
    this.settingsManager = settingsManager;
    this.showError = showError;
    this.onChanged = onChanged;
    const setting = this.settingsManager.getThemeSetting();
    const paired = parseAutoThemeSetting(setting);
    this.activeThemeName = paired
      ? paired.darkTheme
      : setting === undefined
        ? undefined
        : resolveThemeAppearance(
            setting,
            this.settingsManager.getAppearanceMode(),
            this.terminalTheme,
            getAvailableThemes(),
          );
    initTheme(this.activeThemeName, true);
    this.ui.onTerminalColorSchemeChange((terminalTheme) => this.applyTerminalTheme(terminalTheme));
  }

  async applyFromSettings(): Promise<void> {
    const themeSetting = this.settingsManager.getThemeSetting();
    const autoTheme = parseAutoThemeSetting(themeSetting);
    if (autoTheme) {
      this.setAutoSync(false);
      this.applyThemeName(
        resolveThemeAppearance(
          autoTheme.darkTheme,
          this.settingsManager.getAppearanceMode(),
          this.terminalTheme,
          getAvailableThemes(),
        ) ?? DEFAULT_THEME,
        true,
      );
      return;
    }

    const appearance = this.settingsManager.getAppearanceMode();
    this.setAutoSync(false);
    if (themeSetting !== undefined) {
      const resolved = resolveThemeAppearance(
        themeSetting,
        appearance,
        this.terminalTheme,
        getAvailableThemes(),
      );
      this.applyThemeName(resolved ?? themeSetting, true);
      return;
    }

    this.applyThemeName(DEFAULT_THEME);
  }

  setThemeName(themeName: string, showError = false): ThemeResult {
    this.setAutoSync(false);
    return this.applyThemeName(themeName, showError);
  }

  setThemeInstance(themeInstance: Theme): ThemeResult {
    this.setAutoSync(false);
    setThemeInstance(themeInstance);
    this.activeThemeName = "<in-memory>";
    this.notifyChanged();
    return { success: true };
  }

  preview(themeSettingOrName: string): void {
    const paired = parseAutoThemeSetting(themeSettingOrName);
    const themeName = paired
      ? paired.darkTheme
      : (resolveThemeAppearance(
          themeSettingOrName,
          this.settingsManager.getAppearanceMode(),
          this.terminalTheme,
          getAvailableThemes(),
        ) ?? this.activeThemeName);
    if (!themeName) return;
    if (setTheme(themeName, true).success) {
      // activeThemeName tracks what is painted, not what is saved: without this
      // a terminal-scheme round trip that resolves back to the pre-preview name
      // would see no change and leave the preview on screen.
      this.activeThemeName = themeName;
      this.ui.invalidate();
      this.ui.requestRender();
    }
  }

  disableAutoSync(): void {
    this.setAutoSync(false);
  }

  getTerminalTheme(): AppliedTerminalTheme {
    return this.terminalTheme;
  }

  private applyThemeName(themeName: string, showError = false): ThemeResult {
    const result = setTheme(themeName, true);
    this.activeThemeName = result.success ? themeName : DEFAULT_THEME;
    this.notifyChanged();
    if (!result.success && showError) {
      this.showError(
        `Failed to load theme "${themeName}": ${result.error}\nFell back to ${DEFAULT_THEME}.`,
      );
    }
    return result;
  }

  private notifyChanged(): void {
    this.ui.invalidate();
    this.onChanged();
  }

  private setAutoSync(enabled: boolean): void {
    if (this.autoSyncEnabled === enabled) return;
    this.autoSyncEnabled = enabled;
    this.ui.setTerminalColorSchemeNotifications(enabled);
  }

  private applyTerminalTheme(_terminalTheme: TerminalTheme): void {
    if (!this.autoSyncEnabled) return;
    this.terminalTheme = "dark";
    const setting = this.settingsManager.getThemeSetting();
    const autoTheme = parseAutoThemeSetting(setting);
    const themeName = autoTheme
      ? (resolveThemeAppearance(autoTheme.darkTheme, "dark", "dark", getAvailableThemes()) ??
        DEFAULT_THEME)
      : setting === undefined
        ? DEFAULT_THEME
        : resolveThemeAppearance(setting, "dark", "dark", getAvailableThemes());
    if (themeName === undefined) return;
    if (themeName !== this.activeThemeName) {
      this.applyThemeName(themeName);
    }
  }
}
