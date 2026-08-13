import type { AuthInfoLink, OAuthDeviceCodeInfo } from "@synthryn/sypi-ai";
import {
  Container,
  type Focusable,
  getKeybindings,
  Input,
  Spacer,
  Text,
  type TUI,
} from "@synthryn/sypi-tui";
import { openBrowser } from "../../../utils/open-browser.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint } from "./keybinding-hints.ts";

/** Control characters (C0 and C1), which a terminal reads as instructions. */
const CONTROL_CHARACTERS = /\p{Cc}/gu;

/**
 * An OSC-8 hyperlink around remote text.
 *
 * The target and the label are spliced straight into an escape sequence, so a
 * control character inside either one ends that sequence early and everything
 * after it is read by the terminal as its own command. The urls here are named by
 * whatever server the user is signing in to, which makes them untrusted input
 * until the control characters are gone.
 */
function hyperlink(target: string, label: string): string {
  return `\x1b]8;;${withoutControlCharacters(target)}\x07${withoutControlCharacters(label)}\x1b]8;;\x07`;
}

function withoutControlCharacters(value: string): string {
  return value.replace(CONTROL_CHARACTERS, "");
}

/**
 * Login dialog component - replaces editor during OAuth login flow
 */
export class LoginDialogComponent extends Container implements Focusable {
  private contentContainer: Container;
  private input: Input;
  private tui: TUI;
  private abortController = new AbortController();
  private inputResolver: ((value: string) => void) | undefined;
  private inputRejecter: ((error: Error) => void) | undefined;
  private onComplete: (success: boolean, message?: string) => void;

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
    tui: TUI,
    providerId: string,
    onComplete: (success: boolean, message?: string) => void,
    providerNameOverride?: string,
    titleOverride?: string,
  ) {
    super();
    this.tui = tui;
    this.onComplete = onComplete;

    const providerName = providerNameOverride || providerId;
    const title = titleOverride ?? `login to ${providerName}`;

    // Top border
    this.addChild(new DynamicBorder());

    // Title
    this.addChild(new Text(theme.fg("accent", theme.bold(title)), 1, 0));

    // Dynamic content area
    this.contentContainer = new Container();
    this.addChild(this.contentContainer);

    // Input (always present, used when needed)
    this.input = new Input();
    this.input.onSubmit = () => {
      if (this.inputResolver) {
        const value = this.input.getValue();
        this.replaceInputWithSubmittedText(value);
        this.inputResolver(value);
        this.inputResolver = undefined;
        this.inputRejecter = undefined;
      }
    };
    this.input.onEscape = () => {
      this.cancel();
    };

    // Bottom border
    this.addChild(new DynamicBorder());
  }

  get signal(): AbortSignal {
    return this.abortController.signal;
  }

  private replaceInputWithSubmittedText(value: string): void {
    this.contentContainer.children = this.contentContainer.children.map((child) =>
      child === this.input ? new Text(`> ${value}`, 0, 0) : child,
    );
  }

  private cancel(): void {
    this.abortController.abort();
    if (this.inputRejecter) {
      this.inputRejecter(new Error("Login cancelled"));
      this.inputResolver = undefined;
      this.inputRejecter = undefined;
    }
    this.onComplete(false, "login cancelled");
  }

  /**
   * Called by onAuth callback - show URL and optional instructions
   */
  showAuth(url: string, instructions?: string): void {
    this.contentContainer.clear();
    this.contentContainer.addChild(new Spacer(1));
    this.contentContainer.addChild(new Text(theme.fg("accent", hyperlink(url, url)), 1, 0));

    const clickHint = process.platform === "darwin" ? "Cmd+click to open" : "Ctrl+click to open";
    this.contentContainer.addChild(new Text(theme.fg("dim", hyperlink(url, clickHint)), 1, 0));

    if (instructions) {
      this.contentContainer.addChild(new Spacer(1));
      this.contentContainer.addChild(new Text(theme.fg("accent", instructions), 1, 0));
    }

    void openBrowser(url).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.contentContainer.addChild(
        new Text(theme.fg("warning", `browser: could not open browser: ${message}`), 1, 0),
      );
      this.tui.requestRender();
    });
    this.tui.requestRender();
  }

  /**
   * Called by onDeviceCode callback - show URL and user code.
   */
  showDeviceCode(info: OAuthDeviceCodeInfo): void {
    this.contentContainer.clear();
    this.contentContainer.addChild(new Spacer(1));
    const uri = info.verificationUri;
    this.contentContainer.addChild(new Text(theme.fg("accent", hyperlink(uri, uri)), 1, 0));

    const clickHint = process.platform === "darwin" ? "Cmd+click to open" : "Ctrl+click to open";
    this.contentContainer.addChild(new Text(theme.fg("dim", hyperlink(uri, clickHint)), 1, 0));
    this.contentContainer.addChild(new Spacer(1));
    // The code is the provider's text too, so it is rendered without whatever
    // instructions a control character in it would carry.
    this.contentContainer.addChild(
      new Text(theme.fg("accent", `enter code: ${withoutControlCharacters(info.userCode)}`), 1, 0),
    );

    this.tui.requestRender();
  }

  /**
   * Show input for manual code/URL entry (for callback server providers)
   */
  showManualInput(prompt: string): Promise<string> {
    this.input.setValue("");
    this.contentContainer.addChild(new Spacer(1));
    this.contentContainer.addChild(new Text(theme.fg("dim", prompt), 1, 0));
    this.contentContainer.addChild(this.input);
    this.contentContainer.addChild(new Text(`(${keyHint("tui.select.cancel", "close")})`, 1, 0));
    this.tui.requestRender();

    return new Promise((resolve, reject) => {
      this.inputResolver = resolve;
      this.inputRejecter = reject;
    });
  }

  /**
   * Called by onPrompt callback - show prompt and wait for input
   * Note: Does NOT clear content, appends to existing (preserves URL from showAuth)
   */
  showPrompt(message: string, placeholder?: string): Promise<string> {
    this.contentContainer.addChild(new Spacer(1));
    this.contentContainer.addChild(new Text(theme.fg("text", message), 1, 0));
    if (placeholder) {
      this.contentContainer.addChild(new Text(theme.fg("dim", `e.g., ${placeholder}`), 1, 0));
    }
    this.contentContainer.addChild(this.input);
    this.contentContainer.addChild(
      new Text(
        `(${keyHint("tui.select.cancel", "close")} ${keyHint("tui.select.confirm", "save")})`,
        1,
        0,
      ),
    );

    this.input.setValue("");
    this.tui.requestRender();

    return new Promise((resolve, reject) => {
      this.inputResolver = resolve;
      this.inputRejecter = reject;
    });
  }

  /** Show informational text before another login step. */
  showDetails(lines: string[]): void {
    this.contentContainer.clear();
    this.contentContainer.addChild(new Spacer(1));
    for (const line of lines) {
      this.contentContainer.addChild(new Text(line, 1, 0));
    }
    this.tui.requestRender();
  }

  /** Show provider-owned information and links without starting an auth callback flow. */
  showInfo(message: string, links: readonly AuthInfoLink[] = [], showCloseHint = false): void {
    this.contentContainer.addChild(new Spacer(1));
    this.contentContainer.addChild(new Text(theme.fg("text", message), 1, 0));
    for (const link of links) {
      const text = link.label ? `${link.label}: ${link.url}` : link.url;
      this.contentContainer.addChild(new Text(theme.fg("accent", hyperlink(link.url, text)), 1, 0));
    }
    if (showCloseHint) {
      this.contentContainer.addChild(new Spacer(1));
      this.contentContainer.addChild(new Text(`(${keyHint("tui.select.cancel", "close")})`, 1, 0));
    }
    this.tui.requestRender();
  }

  /**
   * Show waiting message (for polling flows like GitHub Copilot)
   */
  showWaiting(message: string): void {
    this.contentContainer.addChild(new Spacer(1));
    this.contentContainer.addChild(new Text(theme.fg("dim", message), 1, 0));
    this.contentContainer.addChild(new Text(`(${keyHint("tui.select.cancel", "close")})`, 1, 0));
    this.tui.requestRender();
  }

  /**
   * Called by onProgress callback
   */
  showProgress(message: string): void {
    this.contentContainer.addChild(new Text(theme.fg("dim", message), 1, 0));
    this.tui.requestRender();
  }

  handleInput(data: string): void {
    const kb = getKeybindings();

    if (kb.matches(data, "tui.select.cancel")) {
      this.cancel();
      return;
    }

    // Pass to input
    this.input.handleInput(data);
  }
}
