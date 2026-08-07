/**
 * Simple text input component for extensions.
 */

import {
  Container,
  type Focusable,
  getKeybindings,
  Input,
  type RenderContext,
  Spacer,
  Text,
  type TUI,
} from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { CountdownTimer } from "./countdown-timer.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint } from "./keybinding-hints.ts";

export interface ExtensionInputOptions {
  tui?: TUI;
  timeout?: number;
}

export class ExtensionInputComponent extends Container implements Focusable {
  private input: Input;
  private onSubmitCallback: (value: string) => void;
  private onCancelCallback: () => void;
  private titleText: Text;
  private baseTitle: string;
  private countdown: CountdownTimer | undefined;

  // Focusable implementation - propagate to input for IME cursor positioning
  private isFocused = false;
  get focused(): boolean {
    return this.isFocused;
  }
  set focused(value: boolean) {
    this.isFocused = value;
    this.input.focused = value;
  }

  constructor(
    title: string,
    placeholder: string | undefined,
    onSubmit: (value: string) => void,
    onCancel: () => void,
    opts?: ExtensionInputOptions,
  ) {
    super();

    this.onSubmitCallback = onSubmit;
    this.onCancelCallback = onCancel;
    this.baseTitle = title;

    this.addChild(new DynamicBorder());
    this.addChild(new Spacer(1));

    this.titleText = new Text(theme.fg("accent", title), 1, 0);
    this.addChild(this.titleText);
    // Input carries no ghost text, so the caller's placeholder is drawn as its
    // own hint row rather than being dropped.
    if (placeholder !== undefined && placeholder !== "") {
      this.addChild(new Text(theme.fg("muted", placeholder), 1, 0));
    }
    this.addChild(new Spacer(1));

    if (opts?.timeout && opts.timeout > 0 && opts.tui) {
      this.countdown = new CountdownTimer(
        opts.timeout,
        opts.tui,
        (s) => this.titleText.setText(theme.fg("accent", `${this.baseTitle} (${s}s)`)),
        () => this.onCancelCallback(),
      );
    }

    this.input = new Input();
    this.addChild(this.input);
    this.addChild(new Spacer(1));
    this.addChild(
      new Text(
        `${keyHint("tui.select.confirm", "submit")}  ${keyHint("tui.select.cancel", "cancel")}`,
        1,
        0,
      ),
    );
    this.addChild(new Spacer(1));
    this.addChild(new DynamicBorder());
  }

  handleInput(keyData: string): void {
    const kb = getKeybindings();
    if (kb.matches(keyData, "tui.select.confirm") || keyData === "\n") {
      this.onSubmitCallback(this.input.getValue());
    } else if (kb.matches(keyData, "tui.select.cancel")) {
      this.onCancelCallback();
    } else {
      this.input.handleInput(keyData);
    }
  }

  override render(width: number, context?: RenderContext): string[] {
    return super.render(width, context).map((line) => theme.surfaceFor("input", line, width));
  }

  dispose(): void {
    this.countdown?.dispose();
  }
}
