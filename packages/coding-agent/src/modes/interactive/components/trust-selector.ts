import {
  type Component,
  Container,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
  Spacer,
  Text,
} from "@synthryn/sypi-tui";
import {
  getProjectTrustOptions,
  type ProjectTrustOption,
  type ProjectTrustStoreEntry,
} from "../../../core/trust-manager.ts";
import { theme } from "../theme/theme.ts";
import { keyHint, rawKeyHint } from "./keybinding-hints.ts";

export type TrustSelection = Pick<ProjectTrustOption, "trusted" | "updates">;

export interface TrustSelectorOptions {
  cwd: string;
  savedDecision: ProjectTrustStoreEntry | null;
  projectTrusted: boolean;
  onSelect: (selection: TrustSelection) => void;
  onCancel: () => void;
}

class TrustOptionRow implements Component {
  private readonly text: Text;
  private readonly index: number;
  private readonly onPointer: (index: number, intent: PointerIntent) => void;

  constructor(
    index: number,
    line: string,
    onPointer: (index: number, intent: PointerIntent) => void,
  ) {
    this.index = index;
    this.onPointer = onPointer;
    this.text = new Text(line, 1, 0);
  }

  invalidate(): void {
    this.text.invalidate();
  }

  render(width: number, context?: RenderContext): string[] {
    const lines = this.text.render(width);
    context?.publish({
      id: `trust-option:${this.index}`,
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: Math.max(1, lines.length),
      activateOnRelease: true,
      handlePointer: (intent) => this.onPointer(this.index, intent),
    });
    return lines;
  }
}

function formatDecision(
  trustPath: string | undefined,
  decision: ProjectTrustStoreEntry | null,
): string {
  if (decision === null) {
    return "none";
  }
  const label = decision.decision ? "trusted" : "untrusted";
  if (trustPath !== undefined && decision.path !== trustPath) {
    return `${label} (inherited from ${decision.path})`;
  }
  return `${label} (${decision.path})`;
}

export class TrustSelectorComponent extends Container {
  readonly pointerPolicy = "full" as const;
  private selectedIndex: number;
  private readonly listContainer: Container;
  private readonly trustOptions: ProjectTrustOption[];
  private readonly savedDecision: ProjectTrustStoreEntry | null;
  private readonly onSelectCallback: (selection: TrustSelection) => void;
  private readonly onCancelCallback: () => void;

  constructor(options: TrustSelectorOptions) {
    super();

    this.savedDecision = options.savedDecision;
    this.trustOptions = getProjectTrustOptions(options.cwd);
    this.selectedIndex = Math.max(
      0,
      this.trustOptions.findIndex((option) => this.isSavedOption(option)),
    );
    this.onSelectCallback = options.onSelect;
    this.onCancelCallback = options.onCancel;

    this.addChild(new Spacer(1));
    this.addChild(new Text(theme.fg("muted", "project trust"), 1, 0));
    this.addChild(new Text(theme.fg("muted", options.cwd), 1, 0));
    this.addChild(new Spacer(1));
    this.addChild(
      new Text(
        theme.fg(
          "muted",
          `saved decision: ${formatDecision(this.trustOptions[0]?.savedPath, options.savedDecision)}`,
        ),
        1,
        0,
      ),
    );
    this.addChild(
      new Text(
        theme.fg("muted", `current session: ${options.projectTrusted ? "trusted" : "untrusted"}`),
        1,
        0,
      ),
    );
    this.addChild(new Spacer(1));

    this.listContainer = new Container();
    this.addChild(this.listContainer);
    this.addChild(new Spacer(1));
    this.addChild(
      new Text(
        rawKeyHint("↑↓/wheel", "navigate") +
          "  " +
          rawKeyHint("click", "select") +
          "  " +
          keyHint("tui.select.confirm", "save") +
          "  " +
          keyHint("tui.select.cancel", "close"),
        1,
        0,
      ),
    );
    this.addChild(new Spacer(1));

    this.updateList();
  }

  private isSavedOption(option: ProjectTrustOption): boolean {
    return (
      option.savedPath !== undefined &&
      this.savedDecision?.decision === option.trusted &&
      this.savedDecision.path === option.savedPath
    );
  }

  private updateList(): void {
    this.listContainer.clear();
    for (let i = 0; i < this.trustOptions.length; i++) {
      const option = this.trustOptions[i];
      if (!option) {
        continue;
      }

      const isSelected = i === this.selectedIndex;
      const isCurrent = this.isSavedOption(option);
      const checkmark = isCurrent ? theme.fg("success", " ✓") : "";
      const prefix = isSelected ? theme.fg("accent", "→ ") : "  ";
      const label = isSelected ? theme.fg("accent", option.label) : theme.fg("text", option.label);
      this.listContainer.addChild(
        new TrustOptionRow(i, `${prefix}${label}${checkmark}`, (index, intent) =>
          this.handleOptionPointer(index, intent),
        ),
      );
    }
  }

  handleInput(keyData: string): void {
    const kb = getKeybindings();
    if (kb.matches(keyData, "tui.select.up") || keyData === "k") {
      this.selectedIndex = Math.max(0, this.selectedIndex - 1);
      this.updateList();
    } else if (kb.matches(keyData, "tui.select.down") || keyData === "j") {
      this.selectedIndex = Math.min(this.trustOptions.length - 1, this.selectedIndex + 1);
      this.updateList();
    } else if (kb.matches(keyData, "tui.select.confirm") || keyData === "\n") {
      this.selectCurrent();
    } else if (kb.matches(keyData, "tui.select.cancel")) {
      this.onCancelCallback();
    }
  }

  private handleOptionPointer(index: number, intent: PointerIntent): void {
    if (intent.kind === "dismiss") {
      this.onCancelCallback();
      return;
    }
    if (intent.kind === "scroll") {
      this.selectedIndex = Math.max(
        0,
        Math.min(this.trustOptions.length - 1, this.selectedIndex + intent.delta),
      );
      this.updateList();
      return;
    }
    if (this.trustOptions[index] === undefined) return;
    this.selectedIndex = index;
    this.updateList();
    if (intent.kind === "activate") this.selectCurrent();
  }

  private selectCurrent(): void {
    const selected = this.trustOptions[this.selectedIndex];
    if (selected !== undefined) {
      this.onSelectCallback({ trusted: selected.trusted, updates: selected.updates });
    }
  }
}
