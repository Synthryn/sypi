import {
  type Component,
  Container,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
  Spacer,
  Text,
  truncateToWidth,
} from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint, rawKeyHint } from "./keybinding-hints.ts";

interface UserMessageItem {
  id: string; // Entry ID in the session
  text: string; // The message text
  timestamp?: string; // Optional timestamp if available
}

/**
 * Custom user message list component with selection
 */
class UserMessageList implements Component {
  readonly pointerPolicy = "full" as const;
  private messages: UserMessageItem[] = [];
  private selectedIndex: number = 0;
  public onSelect?: (entryId: string) => void | Promise<void>;
  public onCancel?: () => void;
  private maxVisible: number = 10; // Max messages visible

  constructor(messages: UserMessageItem[], initialSelectedId?: string) {
    // Store messages in chronological order (oldest to newest)
    this.messages = messages;
    const initialIndex = initialSelectedId
      ? messages.findIndex((message) => message.id === initialSelectedId)
      : -1;
    // Start with selected message if provided, else default to the most recent
    this.selectedIndex = initialIndex >= 0 ? initialIndex : Math.max(0, messages.length - 1);
  }

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    const lines: string[] = [];

    if (this.messages.length === 0) {
      lines.push(theme.fg("muted", "  no user messages"));
      return lines;
    }

    // Calculate visible range with scrolling
    const startIndex = Math.max(
      0,
      Math.min(
        this.selectedIndex - Math.floor(this.maxVisible / 2),
        this.messages.length - this.maxVisible,
      ),
    );
    const endIndex = Math.min(startIndex + this.maxVisible, this.messages.length);

    // Render visible messages (2 lines per message + blank line)
    for (let i = startIndex; i < endIndex; i++) {
      const message = this.messages[i];
      if (message === undefined) continue;
      const isSelected = i === this.selectedIndex;

      // Normalize message to single line
      const normalizedMessage = message.text.replace(/\n/g, " ").trim();

      // First line: cursor + message
      const cursor = isSelected ? theme.fg("accent", "› ") : "  ";
      const maxMsgWidth = width - 2; // Account for cursor (2 chars)
      const truncatedMsg = truncateToWidth(normalizedMessage, maxMsgWidth);
      const messageLine = cursor + (isSelected ? theme.bold(truncatedMsg) : truncatedMsg);

      const row = lines.length;
      lines.push(messageLine);

      // Second line: metadata (position in history)
      const position = i + 1;
      const metadata = `  message ${position} of ${this.messages.length}`;
      const metadataLine = theme.fg("muted", metadata);
      lines.push(metadataLine);
      lines.push(""); // Blank line between messages
      context?.publish({
        id: `user-message:${message.id}`,
        column: 0,
        row,
        width: Math.max(1, width),
        height: 3,
        activateOnRelease: true,
        handlePointer: (intent) => this.handleMessagePointer(message.id, intent),
      });
    }

    // Add scroll indicator if needed
    if (startIndex > 0 || endIndex < this.messages.length) {
      const scrollInfo = theme.fg("muted", `  (${this.selectedIndex + 1}/${this.messages.length})`);
      lines.push(scrollInfo);
    }

    return lines;
  }

  handleInput(keyData: string): void {
    const kb = getKeybindings();
    // Up arrow - go to previous (older) message, wrap to bottom when at top
    if (kb.matches(keyData, "tui.select.up")) {
      this.moveSelection(-1);
    }
    // Down arrow - go to next (newer) message, wrap to top when at bottom
    else if (kb.matches(keyData, "tui.select.down")) {
      this.moveSelection(1);
    } else if (kb.matches(keyData, "tui.select.pageUp")) {
      this.moveSelection(-Math.max(1, this.maxVisible - 1), false);
    } else if (kb.matches(keyData, "tui.select.pageDown")) {
      this.moveSelection(Math.max(1, this.maxVisible - 1), false);
    }
    // Enter - select message and branch
    else if (kb.matches(keyData, "tui.select.confirm")) {
      const selected = this.messages[this.selectedIndex];
      if (selected && this.onSelect) {
        void this.onSelect(selected.id);
      }
    }
    // Escape - cancel
    else if (kb.matches(keyData, "tui.select.cancel")) {
      if (this.onCancel) {
        this.onCancel();
      }
    }
  }

  private moveSelection(delta: number, wrap = true): void {
    if (this.messages.length === 0) return;
    const next = this.selectedIndex + delta;
    this.selectedIndex = wrap
      ? (next + this.messages.length) % this.messages.length
      : Math.max(0, Math.min(this.messages.length - 1, next));
  }

  private handleMessagePointer(messageId: string, intent: PointerIntent): void {
    if (intent.kind === "dismiss") {
      this.onCancel?.();
      return;
    }
    if (intent.kind === "scroll") {
      this.moveSelection(intent.delta, false);
      return;
    }
    const index = this.messages.findIndex((message) => message.id === messageId);
    if (index === -1) return;
    this.selectedIndex = index;
    if (intent.kind !== "activate") return;
    const selected = this.messages[index];
    if (selected !== undefined) void this.onSelect?.(selected.id);
  }
}

/**
 * Component that renders a user message selector for branching
 */
export class UserMessageSelectorComponent extends Container {
  readonly pointerPolicy = "full" as const;
  private messageList: UserMessageList;

  constructor(
    messages: UserMessageItem[],
    onSelect: (entryId: string) => void | Promise<void>,
    onCancel: () => void,
    initialSelectedId?: string,
  ) {
    super();

    // Add header
    this.addChild(new Spacer(1));
    this.addChild(new Text(theme.bold("fork from message"), 1, 0));
    this.addChild(
      new Text(
        theme.fg(
          "muted",
          "select a user message to copy the active path up to that point into a new session",
        ),
        1,
        0,
      ),
    );
    this.addChild(
      new Text(
        `${rawKeyHint("↑↓/wheel/pgup/pgdn", "move")} · ${keyHint("tui.select.confirm", "fork")} · ${keyHint("tui.select.cancel", "close")}`,
        1,
        0,
      ),
    );
    this.addChild(new Spacer(1));
    this.addChild(new DynamicBorder());
    this.addChild(new Spacer(1));

    // Create message list
    this.messageList = new UserMessageList(messages, initialSelectedId);
    this.messageList.onSelect = onSelect;
    this.messageList.onCancel = onCancel;

    this.addChild(this.messageList);

    // Add bottom border
    this.addChild(new Spacer(1));
    this.addChild(new DynamicBorder());

    if (messages.length === 0) {
      setTimeout(() => onCancel(), 100);
    }
  }

  getMessageList(): UserMessageList {
    return this.messageList;
  }
}
