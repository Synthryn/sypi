import {
  Container,
  type SelectItem,
  type SelectListLayoutOptions,
  type SettingItem,
  SettingsList,
  Spacer,
  Text,
} from "@synthryn/sypi-tui";
import type { AppearanceMode } from "../../../core/appearance.ts";
import type { WarningSettings } from "../../../core/settings-manager.ts";
import {
  Form,
  legendComponent,
  Picker,
  type PickerSelection,
  type TextFormField,
} from "../../../core/tui/index.ts";
import {
  CURSOR_BINDING,
  type Binding,
  KEY_ENTER,
  KEY_ESC,
} from "../../../core/tui/list-surface-event.ts";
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
import type { SettingsCallbacks } from "./settings-config.ts";

export const SETTINGS_SUBMENU_SELECT_LIST_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
};

const BACK_BINDING: Binding = {
  kind: "cancel",
  capability: "dismiss",
  keys: [[KEY_ESC, 0]],
  keyHint: "esc",
  pointers: [],
  pointerHint: "",
  action: "back",
};

const SELECT_BINDING: Binding = {
  kind: "activate",
  capability: "commit",
  keys: [[KEY_ENTER, 0]],
  keyHint: "enter",
  pointers: ["click"],
  pointerHint: "click",
  action: "select",
};

const CHANGE_BINDING: Binding = {
  ...SELECT_BINDING,
  keys: [
    [KEY_ENTER, 0],
    [" ", 0],
  ],
  keyHint: "enter/space",
  action: "change",
};

const SELECT_LEGEND_BINDINGS = [CURSOR_BINDING, SELECT_BINDING, BACK_BINDING] as const;
const CHANGE_LEGEND_BINDINGS = [CURSOR_BINDING, CHANGE_BINDING, BACK_BINDING] as const;

function submenuLegend(bindings: readonly Binding[]) {
  return legendComponent({
    bindings,
    style: (text) => theme.fg("dim", `  ${text}`),
  });
}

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
  private readonly title: string;
  private readonly description: string;
  private readonly onSubmitValue: (value: string) => void;
  private readonly onCancel: () => void;
  private form: Form<readonly [TextFormField<"value">]>;

  constructor(
    title: string,
    description: string,
    initialValue: string,
    onSubmit: (value: string) => void,
    onCancel: () => void,
  ) {
    super();
    this.title = title;
    this.description = description;
    this.onSubmitValue = onSubmit;
    this.onCancel = onCancel;
    this.form = this.createForm(initialValue);
    this.addChild(this.form);
  }

  handleInput(data: string): void {
    this.form.handleInput(data);
  }

  private createForm(initialValue: string): Form<readonly [TextFormField<"value">]> {
    const fields: readonly [TextFormField<"value">] = [
      {
        kind: "text",
        key: "value",
        label: this.title,
        ...(this.description === "" ? {} : { description: this.description }),
        initialValue,
      },
    ];
    return new Form({
      fields,
      onSubmit: ({ value }): void => {
        this.onSubmitValue(value);
        this.replaceForm(value);
      },
      onCancel: this.onCancel,
    });
  }

  private replaceForm(value: string): void {
    const previous = this.form;
    this.form = this.createForm(value);
    this.removeChild(previous);
    previous.dispose();
    this.addChild(this.form);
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
    this.addChild(submenuLegend(CHANGE_LEGEND_BINDINGS));
  }

  handleInput(data: string): void {
    this.settingsList.handleInput(data);
  }
}

export class SelectSubmenu extends Container {
  private readonly picker: Picker<string>;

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

    this.addChild(new Text(theme.bold(theme.fg("accent", title)), 0, 0));

    if (description) {
      this.addChild(new Spacer(1));
      this.addChild(new Text(theme.fg("muted", description), 0, 0));
    }

    this.addChild(new Spacer(1));

    let initialized = false;
    const common = {
      items: options,
      theme: getSelectListTheme(),
      maxVisibleRows: Math.min(Math.max(options.length, 1), 10),
      layout: { ...SETTINGS_SUBMENU_SELECT_LIST_LAYOUT, regionIdPrefix: "select-item" },
      legend: false as const,
      onSelect: (selection: PickerSelection<string>): void => onSelect(selection.value),
      onCancel,
      ...(onSelectionChange === undefined
        ? {}
        : {
            onSelectionChange: (selection: PickerSelection<string>): void => {
              if (initialized) onSelectionChange(selection.value);
            },
          }),
    };
    this.picker = options.some((option) => option.value === currentValue)
      ? new Picker({ ...common, selectedValue: currentValue })
      : new Picker({ ...common, selectedIndex: 0 });
    initialized = true;
    this.addChild(this.picker);

    this.addChild(new Spacer(1));
    this.addChild(submenuLegend(SELECT_LEGEND_BINDINGS));
  }

  handleInput(data: string): void {
    this.picker.handleInput(data);
  }
}

export class ThemeSubmenu extends Container {
  private readonly gallery: ThemeGalleryComponent;

  constructor(
    currentThemeSetting: string,
    appearance: AppearanceMode,
    _terminalTheme: TerminalTheme,
    availableThemes: string[],
    callbacks: SettingsCallbacks,
    onDone: (selectedValue?: string) => void,
  ) {
    super();
    const autoTheme = parseAutoThemeSetting(currentThemeSetting);
    const currentTheme = autoTheme ? autoTheme.darkTheme : currentThemeSetting;
    const pathsByName = new Map(
      getAvailableThemesWithPaths().map((themeInfo) => [themeInfo.name, themeInfo]),
    );
    this.gallery = new ThemeGalleryComponent({
      currentTheme: themeIdentityName(currentTheme),
      appearance,
      availableThemes: availableThemes.map(
        (name) => pathsByName.get(name) ?? { name, path: undefined },
      ),
      onSelect: (value, _selectedAppearance) => {
        callbacks.onAppearanceChange("dark");
        onDone(value);
      },
      onCancel: () => {
        callbacks.onThemePreview?.(currentThemeSetting);
        onDone();
      },
      onPreview: (value, _selectedAppearance) =>
        callbacks.onThemePreview?.(
          resolveThemeAppearance(value, "dark", "dark", availableThemes) ?? value,
        ),
    });
    this.addChild(this.gallery);
  }

  handleInput(data: string): void {
    this.gallery.handleInput(data);
  }
}
