import {
  Container,
  Input,
  type SelectItem,
  SelectList,
  type SelectListLayoutOptions,
  type SettingItem,
  SettingsList,
  Spacer,
  Text,
} from "@synthryn/sypi-tui";
import type { AppearanceMode } from "../../../core/appearance.ts";
import type { WarningSettings } from "../../../core/settings-manager.ts";
import {
  getSelectListTheme,
  getSettingsListTheme,
  getAvailableThemesWithPaths,
  parseAutoThemeSetting,
  resolveThemeAppearance,
  themeIdentityName,
  type TerminalTheme,
  theme,
} from "../theme/theme.ts";
import { ThemeGalleryComponent } from "./theme-gallery.ts";
import { keyHint } from "./keybinding-hints.ts";
import type { SettingsCallbacks } from "./settings-config.ts";

export const SETTINGS_SUBMENU_SELECT_LIST_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
};

/**
 * A submenu component for selecting from a list of options.
 */
export class WarningSettingsSubmenu extends Container {
  private settingsList: SettingsList;
  private state: WarningSettings;

  constructor(
    warnings: WarningSettings,
    onChange: (warnings: WarningSettings) => void,
    onCancel: () => void,
  ) {
    super();

    this.state = { ...warnings };

    const items: SettingItem[] = [
      {
        id: "anthropic-extra-usage",
        label: "Anthropic extra usage",
        description: "warn when Anthropic subscription auth may use paid extra usage",
        currentValue: (this.state.anthropicExtraUsage ?? true) ? "true" : "false",
        values: ["true", "false"],
      },
    ];

    this.settingsList = new SettingsList(
      items,
      Math.min(items.length, 10),
      getSettingsListTheme(),
      (id, newValue) => {
        switch (id) {
          case "anthropic-extra-usage":
            this.state = { ...this.state, anthropicExtraUsage: newValue === "true" };
            onChange({ ...this.state });
            break;
        }
      },
      onCancel,
    );

    this.addChild(this.settingsList);
  }

  handleInput(data: string): void {
    this.settingsList.handleInput(data);
  }
}

/**
 * A single-line text input submenu for free-form settings values. Submitting
 * hands the raw value to `onSubmit`; escape cancels without a change.
 */
export class TextSettingSubmenu extends Container {
  private readonly input: Input;

  constructor(
    title: string,
    description: string,
    initialValue: string,
    onSubmit: (value: string) => void,
    onCancel: () => void,
  ) {
    super();

    this.addChild(new Text(theme.bold(theme.fg("accent", title)), 0, 0));
    if (description !== "") {
      this.addChild(new Spacer(1));
      this.addChild(new Text(theme.fg("muted", description), 0, 0));
    }

    this.addChild(new Spacer(1));

    this.input = new Input();
    this.input.setValue(initialValue);
    this.input.onSubmit = onSubmit;
    this.input.onEscape = onCancel;
    this.addChild(this.input);

    this.addChild(new Spacer(1));
    this.addChild(
      new Text(
        `${keyHint("tui.input.submit", "submit")}  ${keyHint("tui.select.cancel", "cancel")}`,
        0,
        0,
      ),
    );
  }

  handleInput(data: string): void {
    this.input.handleInput(data);
  }
}

/**
 * A submenu holding a short list of related settings rows (e.g. the retry
 * budget). Rows cycle values or open their own text-input submenu.
 */
export class SettingsGroupSubmenu extends Container {
  private readonly settingsList: SettingsList;

  constructor(
    title: string,
    description: string,
    items: SettingItem[],
    onChange: (id: string, newValue: string) => void,
    onCancel: () => void,
  ) {
    super();

    this.addChild(new Text(theme.bold(theme.fg("accent", title)), 0, 0));
    if (description !== "") {
      this.addChild(new Spacer(1));
      this.addChild(new Text(theme.fg("muted", description), 0, 0));
    }

    this.addChild(new Spacer(1));

    this.settingsList = new SettingsList(
      items,
      Math.min(items.length, 10),
      getSettingsListTheme(),
      onChange,
      onCancel,
      { enableSearch: true },
    );
    this.addChild(this.settingsList);

    this.addChild(new Spacer(1));
    this.addChild(new Text(theme.fg("dim", "  enter/space change  esc back"), 0, 0));
  }

  handleInput(data: string): void {
    this.settingsList.handleInput(data);
  }
}

export class SelectSubmenu extends Container {
  private selectList: SelectList;

  constructor(
    title: string,
    description: string,
    options: SelectItem[],
    currentValue: string,
    onSelect: (value: string) => void,
    onCancel: () => void,
    onSelectionChange?: (value: string) => void,
  ) {
    super();

    // Title
    this.addChild(new Text(theme.bold(theme.fg("accent", title)), 0, 0));

    // Description
    if (description) {
      this.addChild(new Spacer(1));
      this.addChild(new Text(theme.fg("muted", description), 0, 0));
    }

    // Spacer
    this.addChild(new Spacer(1));

    // Select list
    this.selectList = new SelectList(
      options,
      Math.min(options.length, 10),
      getSelectListTheme(),
      SETTINGS_SUBMENU_SELECT_LIST_LAYOUT,
    );

    // Pre-select current value
    const currentIndex = options.findIndex((o) => o.value === currentValue);
    if (currentIndex !== -1) {
      this.selectList.setSelectedIndex(currentIndex);
    }

    this.selectList.onSelect = (item) => {
      onSelect(item.value);
    };

    this.selectList.onCancel = onCancel;

    if (onSelectionChange) {
      this.selectList.onSelectionChange = (item) => {
        onSelectionChange(item.value);
      };
    }

    this.addChild(this.selectList);

    // Hint
    this.addChild(new Spacer(1));
    this.addChild(new Text(theme.fg("dim", "  enter select  esc back"), 0, 0));
  }

  handleInput(data: string): void {
    this.selectList.handleInput(data);
  }
}

export class ThemeSubmenu extends Container {
  private readonly gallery: ThemeGalleryComponent;

  constructor(
    currentThemeSetting: string,
    appearance: AppearanceMode,
    terminalTheme: TerminalTheme,
    availableThemes: string[],
    callbacks: SettingsCallbacks,
    onDone: (selectedValue?: string) => void,
  ) {
    super();
    const autoTheme = parseAutoThemeSetting(currentThemeSetting);
    const currentTheme = autoTheme
      ? terminalTheme === "light"
        ? autoTheme.lightTheme
        : autoTheme.darkTheme
      : currentThemeSetting;
    const pathsByName = new Map(
      getAvailableThemesWithPaths().map((themeInfo) => [themeInfo.name, themeInfo]),
    );
    this.gallery = new ThemeGalleryComponent({
      currentTheme: themeIdentityName(currentTheme),
      appearance,
      availableThemes: availableThemes.map(
        (name) => pathsByName.get(name) ?? { name, path: undefined },
      ),
      onSelect: (value, selectedAppearance) => {
        callbacks.onAppearanceChange(selectedAppearance);
        onDone(value);
      },
      onCancel: () => {
        callbacks.onThemePreview?.(currentThemeSetting);
        onDone();
      },
      onPreview: (value, selectedAppearance) =>
        callbacks.onThemePreview?.(
          resolveThemeAppearance(value, selectedAppearance, terminalTheme, availableThemes) ??
            value,
        ),
    });
    this.addChild(this.gallery);
  }

  handleInput(data: string): void {
    this.gallery.handleInput(data);
  }
}
