import type { ApiKeyAuth, AuthCheck, OAuthAuth } from "@synthryn/sypi-ai";
import {
  type Component,
  Container,
  type Focusable,
  fuzzyFilter,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
  Spacer,
  type TuiInputEvent,
  type TuiInputLayer,
  TruncatedText,
} from "@synthryn/sypi-tui";
import { composeComponent } from "../../../core/tui/interaction.ts";
import { legendComponent } from "../../../core/tui/legend.ts";
import {
  COMMIT_BINDING,
  CURSOR_BINDING,
  type Binding,
  KEY_ESC,
} from "../../../core/tui/list-surface-event.ts";
import { Picker } from "../../../core/tui/picker.ts";
import { TextPrompt } from "../../../core/tui/text-prompt.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";

export type AuthSelectorProvider = {
  id: string;
  name: string;
  authType: "oauth" | "api_key";
  method?: ApiKeyAuth | OAuthAuth;
  status?: AuthCheck;
};

export interface AuthSelectorOptions {
  /** Fullscreen catalog mode: taller list and a legend row for the frame-less board. */
  readonly fullscreen?: boolean;
}

const FILTER_BINDING: Binding = {
  kind: "text",
  capability: "type",
  keys: [],
  keyHint: "type",
  pointers: [],
  pointerHint: "",
  action: "to filter",
};

const CONFIGURE_BINDING: Binding = {
  ...COMMIT_BINDING,
  action: "configure",
};

const CLOSE_BINDING: Binding = {
  kind: "cancel",
  capability: "dismiss",
  keys: [[KEY_ESC, 0]],
  keyHint: "esc",
  pointers: [],
  pointerHint: "",
  action: "close",
};

const FULLSCREEN_BINDINGS = [
  CURSOR_BINDING,
  FILTER_BINDING,
  CONFIGURE_BINDING,
  CLOSE_BINDING,
] as const;

export interface AuthMethodSelectorOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

function providerKey(provider: AuthSelectorProvider): string {
  return `${provider.id}:${provider.authType}`;
}

const AUTH_METHOD_COMPACT_WIDTH = 40;

export class AuthMethodSelectorComponent implements Component {
  readonly pointerPolicy = "full" as const;
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };
  private readonly title: string;
  private readonly options: readonly AuthMethodSelectorOption[];
  private readonly onSelect: (id: string) => void;
  private readonly onCancel: () => void;
  private selectedIndex = 0;
  private picker: Picker<AuthMethodSelectorOption>;

  constructor(
    title: string,
    options: readonly AuthMethodSelectorOption[],
    onSelect: (id: string) => void,
    onCancel: () => void,
  ) {
    this.title = title;
    this.options = options;
    this.onSelect = onSelect;
    this.onCancel = onCancel;
    this.picker = this.createPicker();
  }

  render(width: number, context?: RenderContext): string[] {
    return this.renderWithin(width, Number.POSITIVE_INFINITY, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.renderWithin(width, Math.max(1, rows), context);
  }

  invalidate(): void {}

  handleInput(keyData: string): void {
    const keybindings = getKeybindings();
    if (keybindings.matches(keyData, "tui.select.up") || keyData === "k") {
      if (this.selectedIndex === 0) return;
      if (keyData === "k") this.setSelectedIndex(this.selectedIndex - 1);
      else this.picker.handleInput(keyData);
    } else if (keybindings.matches(keyData, "tui.select.down") || keyData === "j") {
      if (this.selectedIndex >= this.options.length - 1) return;
      if (keyData === "j") this.setSelectedIndex(this.selectedIndex + 1);
      else this.picker.handleInput(keyData);
    } else if (keybindings.matches(keyData, "tui.select.confirm") || keyData === "\n") {
      if (keyData === "\n") {
        const selected = this.options[this.selectedIndex];
        if (selected !== undefined) this.onSelect(selected.id);
      } else {
        this.picker.handleInput(keyData);
      }
    } else if (keybindings.matches(keyData, "tui.select.cancel")) {
      this.picker.handleInput(keyData);
    }
  }

  private renderWithin(width: number, rows: number, context?: RenderContext): string[] {
    const compact = width < AUTH_METHOD_COMPACT_WIDTH;
    const lines = [
      new TruncatedText(theme.fg("accent", theme.bold(this.title)), 0, 0).render(width)[0] ?? "",
    ];
    if (!compact && lines.length < rows) lines.push("");

    const availableRows = Math.max(0, rows - lines.length);
    if (this.options.length === 0) {
      if (availableRows > 0) {
        lines.push(
          new TruncatedText(
            theme.fg("muted", "  no authentication methods available"),
            0,
            0,
          ).render(width)[0] ?? "",
        );
      }
      return lines.slice(0, rows);
    }

    const { startIndex, endIndex, showPosition } = this.visibleOptionRange(availableRows);
    for (let index = startIndex; index < endIndex; index += 1) {
      const option = this.options[index];
      if (option === undefined) continue;
      const row = lines.length;
      const selected = index === this.selectedIndex;
      const prefix = selected ? theme.fg("accent", "→ ") : "  ";
      const label = theme.fg(selected ? "accent" : "text", option.label);
      const description =
        compact || option.description === undefined
          ? ""
          : theme.fg("muted", ` - ${option.description}`);
      lines.push(new TruncatedText(prefix + label + description, 0, 0).render(width)[0] ?? "");
      context?.publish({
        id: `auth-method:${option.id}`,
        column: 0,
        row,
        width: Math.max(1, width),
        height: 1,
        activateOnRelease: true,
        handlePointer: (intent) => this.handleOptionPointer(option.id, intent),
      });
    }
    if (showPosition && lines.length < rows) {
      lines.push(theme.fg("muted", `  (${this.selectedIndex + 1}/${this.options.length})`));
    }
    return lines.slice(0, rows);
  }

  private visibleOptionRange(maxRows: number): {
    readonly startIndex: number;
    readonly endIndex: number;
    readonly showPosition: boolean;
  } {
    if (maxRows <= 0) return { startIndex: 0, endIndex: 0, showPosition: false };
    const showPosition = this.options.length > maxRows && maxRows > 1;
    const visibleCount = Math.min(
      this.options.length,
      Math.max(1, maxRows - (showPosition ? 1 : 0)),
    );
    const startIndex = Math.max(
      0,
      Math.min(
        this.selectedIndex - Math.floor(visibleCount / 2),
        this.options.length - visibleCount,
      ),
    );
    return {
      startIndex,
      endIndex: Math.min(this.options.length, startIndex + visibleCount),
      showPosition,
    };
  }

  private setSelectedIndex(index: number): void {
    this.selectedIndex = Math.max(0, Math.min(index, Math.max(0, this.options.length - 1)));
    this.picker = this.createPicker();
  }

  private createPicker(): Picker<AuthMethodSelectorOption> {
    return new Picker<AuthMethodSelectorOption>({
      items: this.options.map((option) => ({ value: option, label: option.label })),
      selectedIndex: this.selectedIndex,
      legend: false,
      maxVisibleRows: Math.max(1, this.options.length),
      onSelect: ({ value }) => this.onSelect(value.id),
      onCancel: this.onCancel,
      onSelectionChange: ({ index }) => {
        this.selectedIndex = index;
      },
    });
  }

  private handleOptionPointer(optionId: string, intent: PointerIntent): void {
    if (intent.kind === "dismiss") {
      this.onCancel();
      return;
    }
    if (intent.kind === "scroll") {
      this.setSelectedIndex(this.selectedIndex + intent.delta);
      return;
    }
    if (intent.kind === "drag") return;
    const index = this.options.findIndex((option) => option.id === optionId);
    if (index === -1) return;
    this.setSelectedIndex(index);
    if (intent.kind === "activate") {
      const selected = this.options[this.selectedIndex];
      if (selected !== undefined) this.onSelect(selected.id);
    }
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }
}

export function formatAuthSelectorProviderType(authType: AuthSelectorProvider["authType"]): string {
  return authType === "oauth" ? "subscription" : "API key";
}

/**
 * Component that renders an auth provider selector
 */
export class OAuthSelectorComponent extends Container implements Focusable {
  private searchInput: TextPrompt;

  // Focusable implementation - propagate to search input for IME cursor positioning
  private isFocused = false;
  get focused(): boolean {
    return this.isFocused;
  }
  set focused(value: boolean) {
    this.isFocused = value;
    this.searchInput.focused = value;
  }

  private listContainer: Container;
  private allProviders: AuthSelectorProvider[];
  private filteredProviders: AuthSelectorProvider[];
  private selectedIndex: number = 0;
  private mode: "login" | "logout";
  private fullscreen: boolean = false;
  private onSelectCallback: (
    providerId: string,
    authType: AuthSelectorProvider["authType"],
  ) => void | Promise<void>;
  private onCancelCallback: () => void;
  private showAuthTypeLabels: boolean;
  private providerPicker: Picker<AuthSelectorProvider> | undefined;
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };

  constructor(
    mode: "login" | "logout",
    providers: AuthSelectorProvider[],
    onSelect: (
      providerId: string,
      authType: AuthSelectorProvider["authType"],
    ) => void | Promise<void>,
    onCancel: () => void,
    initialSearchInput?: string,
    options?: AuthSelectorOptions,
  ) {
    super();

    this.mode = mode;
    this.allProviders = providers;
    this.filteredProviders = providers;
    this.fullscreen = options?.fullscreen === true;
    this.showAuthTypeLabels = new Set(providers.map((provider) => provider.authType)).size > 1;
    this.onSelectCallback = onSelect;
    this.onCancelCallback = onCancel;

    // Add top border
    this.addChild(new DynamicBorder());
    this.addChild(new Spacer(1));

    // Add title
    const title = mode === "login" ? "select provider to configure:" : "select provider to logout:";
    this.addChild(new TruncatedText(theme.fg("accent", theme.bold(title)), 1, 0));
    this.addChild(new Spacer(1));

    this.searchInput = new TextPrompt({
      theme,
      ...(initialSearchInput === undefined ? {} : { initialValue: initialSearchInput }),
      onSubmit: () => {
        const selectedProvider = this.filteredProviders[this.selectedIndex];
        if (selectedProvider !== undefined) {
          void this.onSelectCallback(selectedProvider.id, selectedProvider.authType);
        }
      },
      onCancel: this.onCancelCallback,
    });
    this.searchInput.focused = this.isFocused;
    this.addChild(
      composeComponent(this.searchInput, {
        childOwnership: "borrowed",
        render: (prompt, width, context) => prompt.renderViewport(width, 1, context),
      }),
    );
    this.addChild(new Spacer(1));

    // Create list container
    this.listContainer = new Container();
    this.addChild(this.listContainer);

    this.addChild(new Spacer(1));

    // Add bottom border
    this.addChild(new DynamicBorder());

    // Fullscreen boards own their chrome: the framed overlay draws no legend
    // for fullscreen, so the key legend lives inside the component.
    if (this.fullscreen) {
      this.addChild(new Spacer(1));
      this.addChild(
        legendComponent({
          bindings: FULLSCREEN_BINDINGS,
          style: (text) => theme.fg("muted", ` ${text}`),
        }),
      );
    }

    // Initial render
    this.filterProviders(initialSearchInput ?? "");
  }

  private filterProviders(query: string): void {
    this.filteredProviders = query
      ? fuzzyFilter(
          this.allProviders,
          query,
          (provider) =>
            `${provider.name} ${provider.id} ${provider.authType} ${provider.method?.name ?? ""}`,
        )
      : this.allProviders;
    this.selectedIndex = Math.max(
      0,
      Math.min(this.selectedIndex, Math.max(0, this.filteredProviders.length - 1)),
    );
    this.rebuildProviderPicker();
    this.updateList();
  }

  private updateList(): void {
    this.listContainer.clear();

    const { startIndex, endIndex } = this.visibleProviderRange();

    for (let i = startIndex; i < endIndex; i++) {
      const provider = this.filteredProviders[i];
      if (!provider) continue;

      const isSelected = i === this.selectedIndex;

      const statusIndicator = this.formatStatusIndicator(provider);
      const authTypeLabel = this.showAuthTypeLabels
        ? theme.fg("muted", ` [${formatAuthSelectorProviderType(provider.authType)}]`)
        : "";
      let line = "";
      if (isSelected) {
        const prefix = theme.fg("accent", "→ ");
        const text = theme.fg("accent", provider.name);
        line = prefix + text + authTypeLabel + statusIndicator;
      } else {
        const text = `  ${theme.fg("text", provider.name)}`;
        line = text + authTypeLabel + statusIndicator;
      }

      this.listContainer.addChild(new TruncatedText(line, 1, 0));
    }

    if (startIndex > 0 || endIndex < this.filteredProviders.length) {
      const scrollInfo = theme.fg(
        "muted",
        `  (${this.selectedIndex + 1}/${this.filteredProviders.length})`,
      );
      this.listContainer.addChild(new TruncatedText(scrollInfo, 1, 0));
    }

    // Show "no providers" if empty
    if (this.filteredProviders.length === 0) {
      const message =
        this.allProviders.length === 0
          ? this.mode === "login"
            ? "no providers available"
            : "no providers logged in; use /login first"
          : "no matching providers";
      this.listContainer.addChild(new TruncatedText(theme.fg("muted", `  ${message}`), 1, 0));
    }
  }

  override render(width: number, context?: RenderContext): string[] {
    const lines = super.render(width, context);
    const { startIndex, endIndex } = this.visibleProviderRange();
    for (let index = startIndex; index < endIndex; index += 1) {
      const provider = this.filteredProviders[index];
      if (provider === undefined) continue;
      context?.publish({
        id: `oauth-provider:${provider.id}:${provider.authType}`,
        column: 0,
        row: index - startIndex + 6,
        width: Math.max(1, width),
        height: 1,
        activateOnRelease: true,
        handlePointer: (intent) => this.handleProviderPointer(providerKey(provider), intent),
      });
    }
    return lines;
  }

  private formatStatusIndicator(provider: AuthSelectorProvider): string {
    if (!provider.status) return theme.fg("muted", " • unconfigured");
    if (provider.status.type !== provider.authType) {
      const label =
        provider.status.type === "oauth" ? "subscription configured" : "API key configured";
      return theme.fg("muted", " • ") + theme.fg("warning", label);
    }
    if (
      !provider.status.source ||
      provider.status.source === "OAuth" ||
      provider.status.source === "stored credential"
    ) {
      return theme.fg("success", " ✓ configured");
    }
    const source = /^[A-Z][A-Z0-9_]*(?:, [A-Z][A-Z0-9_]*)*$/.test(provider.status.source)
      ? `env: ${provider.status.source}`
      : provider.status.source;
    return theme.fg("success", ` ✓ ${source}`);
  }

  handleInput(keyData: string): void {
    const kb = getKeybindings();
    // Up arrow
    if (kb.matches(keyData, "tui.select.up")) {
      if (this.filteredProviders.length === 0) return;
      if (this.selectedIndex === 0) return;
      this.providerPicker?.handleInput(keyData);
    }
    // Down arrow
    else if (kb.matches(keyData, "tui.select.down")) {
      if (this.filteredProviders.length === 0) return;
      if (this.selectedIndex >= this.filteredProviders.length - 1) return;
      this.providerPicker?.handleInput(keyData);
    }
    // Enter
    else if (kb.matches(keyData, "tui.select.confirm")) {
      this.providerPicker?.handleInput(keyData);
    }
    // Escape or Ctrl+C
    else if (kb.matches(keyData, "tui.select.cancel")) {
      this.providerPicker?.handleInput(keyData);
    }
    // Pass everything else to search input
    else {
      if (keyData === "\t" || keyData === "\u001b[Z") return;
      this.searchInput.handleInput(keyData);
      this.filterProviders(this.searchInput.getValue());
    }
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private visibleProviderRange(): { readonly startIndex: number; readonly endIndex: number } {
    const maxVisible = this.fullscreen ? 20 : 8;
    const startIndex = Math.max(
      0,
      Math.min(
        this.selectedIndex - Math.floor(maxVisible / 2),
        this.filteredProviders.length - maxVisible,
      ),
    );
    return {
      startIndex,
      endIndex: Math.min(startIndex + maxVisible, this.filteredProviders.length),
    };
  }

  private handleProviderPointer(providerId: string, intent: PointerIntent): void {
    if (intent.kind === "dismiss") {
      this.onCancelCallback();
      return;
    }
    if (intent.kind === "scroll") {
      this.selectedIndex = Math.max(
        0,
        Math.min(this.filteredProviders.length - 1, this.selectedIndex + intent.delta),
      );
      this.rebuildProviderPicker();
      this.updateList();
      return;
    }
    const index = this.filteredProviders.findIndex(
      (provider) => providerKey(provider) === providerId,
    );
    if (index === -1) return;
    this.selectedIndex = index;
    this.rebuildProviderPicker();
    this.updateList();
    if (intent.kind !== "activate") return;
    const provider = this.filteredProviders[this.selectedIndex];
    if (provider !== undefined) void this.onSelectCallback(provider.id, provider.authType);
  }

  private rebuildProviderPicker(): void {
    this.providerPicker = new Picker<AuthSelectorProvider>({
      items: this.filteredProviders.map((provider) => ({
        value: provider,
        label: provider.name,
      })),
      selectedIndex: this.selectedIndex,
      legend: false,
      maxVisibleRows: this.fullscreen ? 20 : 8,
      onSelect: ({ value }) => void this.onSelectCallback(value.id, value.authType),
      onCancel: this.onCancelCallback,
      onSelectionChange: ({ index }) => {
        this.selectedIndex = index;
        this.updateList();
      },
    });
  }
}
