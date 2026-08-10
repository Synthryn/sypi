import {
  Container,
  getKeybindings,
  Spacer,
  Text,
  truncateToWidth,
  type Component,
  type PointerIntent,
  type RenderContext,
  type SettingItem,
} from "@synthryn/sypi-tui";
import type { PackageSource } from "../../../core/settings-manager.ts";
import type { ExtensionSummary } from "../../../core/extensions/runner.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { ExtensionEditorComponent } from "./extension-editor.ts";
import { keyHint, rawKeyHint } from "./keybinding-hints.ts";
import type { SettingsConfig } from "./settings-config.ts";

/** One registry row that publishes its own pointer region when rendered. */
class InstalledExtensionRow extends Text {
  private readonly regionId: string;
  private readonly onPointer: (intent: PointerIntent) => void;
  private readonly summary: ExtensionSummary;
  private readonly selected: boolean;

  constructor(
    summary: ExtensionSummary,
    selected: boolean,
    regionId: string,
    onPointer: (intent: PointerIntent) => void,
  ) {
    super("", 1, 0);
    this.summary = summary;
    this.selected = selected;
    this.regionId = regionId;
    this.onPointer = onPointer;
  }

  override render(width: number, context?: RenderContext): string[] {
    const arrow = this.selected ? theme.fg("accent", "→ ") : "  ";
    const name = this.selected
      ? theme.fg("accent", theme.bold(this.summary.name))
      : theme.fg("text", this.summary.name);
    const detailParts: string[] = [];
    if (this.summary.description !== "") detailParts.push(this.summary.description);
    if (this.summary.source !== "") detailParts.push(this.summary.source);
    const detail =
      detailParts.length === 0
        ? ""
        : `  ${theme.fg("dim", truncateToWidth(detailParts.join(" · "), Math.max(1, width - 2), ""))}`;
    this.setText(detail === "" ? `${arrow}${name}` : `${arrow}${name}\n${detail}`);
    const lines = super.render(width);
    context?.publish({
      id: this.regionId,
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: Math.max(1, lines.length),
      handlePointer: this.onPointer,
    });
    return lines;
  }
}

/** Registry view of the extensions loaded in this session. */
class InstalledExtensionsSubmenu extends Container {
  /** Narrow frames drop the spacers and clamp title/hint to one line each. */
  private static readonly COMPACT_MIN_WIDTH = 40;

  private readonly items: readonly ExtensionSummary[];
  private readonly done: () => void;
  private selectedIndex = 0;
  private readonly listContainer: Container;
  private readonly titleText: Text;
  private readonly hintText: Text;
  private readonly topBorder: DynamicBorder;
  private readonly bottomBorder: DynamicBorder;

  constructor(installed: readonly ExtensionSummary[], done: () => void) {
    super();
    this.items = installed;
    this.done = done;

    this.topBorder = new DynamicBorder();
    this.bottomBorder = new DynamicBorder();
    this.addChild(this.topBorder);
    this.addChild(new Spacer(1));
    this.titleText = new Text(theme.fg("accent", theme.bold("loaded extensions")), 1, 0);
    this.addChild(this.titleText);
    this.addChild(new Spacer(1));
    this.listContainer = new Container();
    this.addChild(this.listContainer);
    this.addChild(new Spacer(1));
    this.hintText = new Text(
      rawKeyHint("↑↓", "navigate") +
        "  " +
        keyHint("tui.select.confirm", "close") +
        "  " +
        keyHint("tui.select.cancel", "close"),
      1,
      0,
    );
    this.addChild(this.hintText);
    this.addChild(new Spacer(1));
    this.addChild(this.bottomBorder);
    this.updateList();
  }

  override render(width: number, context?: RenderContext): string[] {
    return width < InstalledExtensionsSubmenu.COMPACT_MIN_WIDTH
      ? this.renderCompact(width, context)
      : super.render(width, context);
  }

  private renderCompact(width: number, context?: RenderContext): string[] {
    const lines: string[] = [];
    const push = (child: Component): void => {
      const childLines = child.render(width, context?.offset(lines.length));
      for (const line of childLines) lines.push(line);
    };
    push(this.topBorder);
    const titleLines = this.titleText.render(width);
    const firstTitleLine = titleLines[0];
    if (firstTitleLine !== undefined) lines.push(firstTitleLine);
    for (const line of this.listContainer.render(width, context?.offset(lines.length)))
      lines.push(line);
    const hintLines = this.hintText.render(width);
    const firstHintLine = hintLines[0];
    if (firstHintLine !== undefined) lines.push(firstHintLine);
    push(this.bottomBorder);
    return lines;
  }

  private updateList(): void {
    this.listContainer.clear();
    if (this.items.length === 0) {
      this.listContainer.addChild(new Text(theme.fg("dim", "no extensions loaded"), 1, 0));
      return;
    }
    this.items.forEach((summary, index) => {
      const isSelected = index === this.selectedIndex;
      const indexAt = index;
      this.listContainer.addChild(
        new InstalledExtensionRow(summary, isSelected, `installed-extension-${index}`, (intent) =>
          this.handleRowPointer(indexAt, intent),
        ),
      );
    });
  }

  private handleRowPointer(index: number, intent: PointerIntent): void {
    switch (intent.kind) {
      case "hover":
        this.setSelectedIndex(index);
        return;
      case "activate":
        this.setSelectedIndex(index);
        this.done();
        return;
      case "dismiss":
        this.done();
        return;
      case "scroll":
        this.setSelectedIndex(this.selectedIndex + intent.delta);
        return;
      case "drag":
        return;
    }
  }

  private setSelectedIndex(index: number): void {
    this.selectedIndex = Math.max(0, Math.min(index, Math.max(0, this.items.length - 1)));
    this.updateList();
  }

  handleInput(data: string): void {
    const kb = getKeybindings();
    if (kb.matches(data, "tui.select.up") || data === "k") {
      this.setSelectedIndex(this.selectedIndex - 1);
    } else if (kb.matches(data, "tui.select.down") || data === "j") {
      this.setSelectedIndex(this.selectedIndex + 1);
    } else if (kb.matches(data, "tui.select.confirm") || data === "\n") {
      this.done();
    } else if (kb.matches(data, "tui.select.cancel")) {
      this.done();
    }
  }
}

function isPackageSourceList(value: unknown): value is PackageSource[] {
  if (!Array.isArray(value)) return false;
  return value.every((entry) => {
    if (typeof entry === "string") return entry.trim() !== "";
    if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
      const source = (entry as { source?: unknown }).source;
      return typeof source === "string" && source.trim() !== "";
    }
    return false;
  });
}

/**
 * JSON document editor for the package sources that install extensions.
 * Submitting parses and validates the document, then persists it through the
 * host seam so the next reload picks the new package set up.
 */
class ExtensionPackagesSubmenu extends Container {
  private readonly editor: ExtensionEditorComponent;

  constructor(extensions: NonNullable<SettingsConfig["extensions"]>, done: () => void) {
    super();
    this.editor = new ExtensionEditorComponent(
      extensions.tui,
      extensions.keybindings,
      "extension packages (JSON)",
      JSON.stringify(extensions.packages(), null, 2),
      (value) => {
        try {
          const parsed: unknown = JSON.parse(value);
          if (!isPackageSourceList(parsed)) {
            throw new Error("expected a JSON array of package sources");
          }
          extensions.setPackages(parsed);
          extensions.onNotice("extensions: package sources saved - run /reload to apply", "info");
          done();
        } catch (error) {
          extensions.onNotice(error instanceof Error ? error.message : String(error), "error");
        }
      },
      done,
      undefined,
      extensions.externalEditorCommand,
    );
    this.addChild(
      new Text(
        theme.fg(
          "dim",
          'array of strings or objects: "npm:…", "git:…", or a local path; save, then run /reload',
        ),
        1,
        0,
      ),
    );
    this.addChild(new Spacer(1));
    this.addChild(this.editor);
  }

  handleInput(data: string): void {
    this.editor.handleInput(data);
  }
}

/**
 * Registry and package-source rows. Re-derived on every rebuild so the
 * installed and package counts stay current while the pane is open.
 */
export function extensionSettingRows(
  extensions: NonNullable<SettingsConfig["extensions"]>,
): SettingItem[] {
  return [
    {
      id: "installed-extensions",
      label: "loaded extensions",
      description: "extension packages loaded in this session, including bundled core packages",
      currentValue: `${extensions.installed.length} loaded`,
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new InstalledExtensionsSubmenu(extensions.installed, () => done()),
    },
    {
      id: "extension-packages",
      label: "extension packages",
      description: "package sources that install extensions, as a JSON document",
      currentValue: `${extensions.packages().length} package${extensions.packages().length === 1 ? "" : "s"}`,
      submenu: (_currentValue: string, done: (selectedValue?: string) => void) =>
        new ExtensionPackagesSubmenu(extensions, () => done()),
    },
  ];
}
