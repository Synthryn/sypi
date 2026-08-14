import type { AuthInfoLink, OAuthDeviceCodeInfo } from "@synthryn/sypi-ai";
import {
  type CancelClaim,
  type Component,
  Container,
  type Focusable,
  getKeybindings,
  type PointerPolicy,
  type PointerIntent,
  type RenderContext,
  Spacer,
  Text,
  type TuiInputEvent,
  type TuiInputLayer,
  type TUI,
} from "@synthryn/sypi-tui";
import {
  FocusScope,
  Form,
  modalComponent,
  ScrollFrame,
  type ModalComponent,
  type ScrollFrameState,
  type TextFormField,
} from "../../../core/tui/index.ts";
import { modalBodyRows } from "../../../core/tui/overlay.ts";
import { copyToClipboardVerified } from "../../../utils/clipboard.ts";
import { openBrowser } from "../../../utils/open-browser.ts";
import { theme } from "../theme/theme.ts";
import { keyHint, rawKeyHint } from "./keybinding-hints.ts";

/** Control characters (C0 and C1), which a terminal reads as instructions. */
const CONTROL_CHARACTERS = /\p{Cc}/gu;
const MODAL_THEME = {
  fg: (color: Parameters<typeof theme.fg>[0], text: string): string => theme.fg(color, text),
  bg: (color: Parameters<typeof theme.bg>[0], text: string): string => theme.bg(color, text),
  bold: (text: string): string => theme.bold(text),
  surface: (color: Parameters<typeof theme.surface>[0], text: string, width?: number): string =>
    theme.surface(color, text, width),
};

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

interface AuthUrlActions {
  canDragCopy(): boolean;
  copy(): Promise<boolean>;
  dismiss(): void;
  open(): Promise<void>;
  requestRender(): void;
}

type LoginInputFields = readonly [TextFormField<"value">];

interface LoginDialogBodyHost {
  readonly cancelClaim: CancelClaim;
  readonly inputLayer: TuiInputLayer;
  setFocused(focused: boolean): void;
  render(width: number, rows: number, context?: RenderContext): string[];
  invalidate(): void;
  dispose(): void;
}

class LoginDialogBody implements Component, Focusable {
  private readonly host: LoginDialogBodyHost;
  private hasFocus = false;

  constructor(host: LoginDialogBodyHost) {
    this.host = host;
  }

  get focused(): boolean {
    return this.hasFocus;
  }

  set focused(value: boolean) {
    this.hasFocus = value;
    this.host.setFocused(value);
  }

  get cancelClaim(): CancelClaim {
    return this.host.cancelClaim;
  }

  get inputLayer(): TuiInputLayer {
    return this.host.inputLayer;
  }

  get pointerPolicy(): PointerPolicy {
    return this.host.inputLayer.pointerPolicy;
  }

  render(width: number, context?: RenderContext): string[] {
    return this.host.render(width, modalBodyRows(), context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.host.render(width, rows, context);
  }

  invalidate(): void {
    this.host.invalidate();
  }

  dispose(): void {
    this.host.dispose();
  }
}

/** A URL row that keeps click-to-open and drag-to-copy distinct. */
class AuthUrlText extends Text {
  private readonly url: string;
  private readonly actions: AuthUrlActions;
  private pressAnchor: { readonly column: number; readonly row: number } | undefined;
  private pressCopyMode = false;
  private pressDismissesSelection = false;
  private selectionStarted = false;
  private selected = false;

  constructor(url: string, actions: AuthUrlActions) {
    super("", 1, 0);
    this.url = url;
    this.actions = actions;
  }

  override render(width: number, context?: RenderContext): string[] {
    const link = theme.fg("accent", theme.underline(hyperlink(this.url, this.url)));
    this.setText(this.selected ? `\x1b[7m${link}\x1b[27m` : link);
    const lines = super.render(width);
    if (lines.length > 0) {
      const dragCopy = this.actions.canDragCopy();
      context?.publish({
        id: "login-auth-url",
        captureKey: "login-auth-url",
        column: Math.min(1, Math.max(0, width - 1)),
        row: 0,
        width: Math.max(1, width - 2),
        height: lines.length,
        clickOnly: true,
        ...(dragCopy ? { supportsDrag: true, textSelectionSurface: true } : {}),
        handlePointer: (intent) => this.handlePointer(intent),
      });
    }
    return lines;
  }

  private handlePointer(intent: PointerIntent): void {
    switch (intent.kind) {
      case "activate":
        if (!this.actions.canDragCopy()) {
          if (intent.copyMode !== true) void this.actions.open();
          return;
        }
        this.pressAnchor = { column: intent.column, row: intent.row };
        this.pressCopyMode = intent.copyMode === true;
        this.pressDismissesSelection = this.selected;
        this.selectionStarted = false;
        if (this.selected) {
          this.selected = false;
          this.actions.requestRender();
        }
        return;
      case "drag":
        if (intent.phase === "move") {
          this.extendSelection(intent.column, intent.row);
        } else {
          this.finishSelection(intent.column, intent.row);
        }
        return;
      case "dismiss":
        this.actions.dismiss();
        return;
      case "hover":
      case "scroll":
        return;
    }
  }

  private extendSelection(column: number, row: number): void {
    const anchor = this.pressAnchor;
    if (anchor === undefined) return;
    if (
      !this.selectionStarted &&
      Math.abs(column - anchor.column) + Math.abs(row - anchor.row) < 1
    ) {
      return;
    }
    this.selectionStarted = true;
    if (!this.selected) {
      this.selected = true;
      this.actions.requestRender();
    }
  }

  private finishSelection(column: number, row: number): void {
    const anchor = this.pressAnchor;
    const dragged =
      anchor !== undefined &&
      (this.selectionStarted || Math.abs(column - anchor.column) + Math.abs(row - anchor.row) >= 1);
    const copyMode = this.pressCopyMode;
    const suppressOpen = this.pressDismissesSelection;
    this.pressAnchor = undefined;
    this.pressCopyMode = false;
    this.pressDismissesSelection = false;
    this.selectionStarted = false;

    if (dragged) {
      this.selected = true;
      this.actions.requestRender();
      void this.copySelection();
      return;
    }
    if (anchor !== undefined && !copyMode && !suppressOpen) void this.actions.open();
  }

  private async copySelection(): Promise<void> {
    const copied = await this.actions.copy();
    if (!copied) {
      this.selected = false;
      this.actions.requestRender();
    }
  }
}

/**
 * Login dialog component - replaces editor during OAuth login flow
 */
export class LoginDialogComponent extends Container implements Focusable {
  private readonly contentContainer: Container;
  private readonly tui: TUI;
  private readonly copyText: ((text: string) => Promise<boolean>) | undefined;
  private readonly openUrl: ((url: string) => Promise<void>) | undefined;
  private readonly bodyScroll: ScrollFrame;
  private readonly bodyInputLayer: TuiInputLayer;
  private readonly focusScope: FocusScope;
  private readonly modal: ModalComponent;
  private readonly dialogCancelClaim: CancelClaim;
  private abortController = new AbortController();
  private activeForm: Form<LoginInputFields> | undefined;
  private inputResolver: ((value: string) => void) | undefined;
  private inputRejecter: ((error: Error) => void) | undefined;
  private onComplete: (success: boolean, message?: string) => void;
  private currentAuthUrl: string | undefined;
  private actionHint: Text | undefined;
  private actionStatus: Text | undefined;
  private dragCopyAvailable: boolean;
  private inputHint: Text | undefined;
  private inputMode: "manual" | "prompt" | undefined;
  private urlEnterArmed = false;
  private bodyFocused = false;
  private disposed = false;

  get focused(): boolean {
    return this.focusScope.focused;
  }

  set focused(value: boolean) {
    this.focusScope.focused = value;
  }

  get cancelClaim(): CancelClaim | undefined {
    return this.modal.cancelClaim;
  }

  get inputLayer(): TuiInputLayer | undefined {
    return this.modal.inputLayer;
  }

  get pointerPolicy(): PointerPolicy | undefined {
    return this.modal.pointerPolicy;
  }

  constructor(
    tui: TUI,
    providerId: string,
    onComplete: (success: boolean, message?: string) => void,
    providerNameOverride?: string,
    titleOverride?: string,
    capabilities: {
      readonly copyText: ((text: string) => Promise<boolean>) | undefined;
      readonly openUrl: ((url: string) => Promise<void>) | undefined;
    } = {
      copyText: copyToClipboardVerified,
      openUrl: openBrowser,
    },
  ) {
    super();
    this.tui = tui;
    this.onComplete = onComplete;
    this.copyText = capabilities.copyText;
    this.openUrl = capabilities.openUrl;
    this.dragCopyAvailable = capabilities.copyText !== undefined;

    const providerName = providerNameOverride || providerId;
    const title = titleOverride ?? `login to ${providerName}`;
    this.contentContainer = new Container();
    this.bodyScroll = new ScrollFrame({
      child: this.contentContainer,
      childOwnership: "borrowed",
      columns: 1,
      rows: modalBodyRows(),
      id: "login-dialog-body",
      overflowHint: (state): string => this.scrollHint(state),
    });
    this.dialogCancelClaim = {
      rung: "focused-layer",
      isActive: (): boolean => !this.abortController.signal.aborted,
      settle: (): void => this.cancel(),
    };
    this.bodyInputLayer = {
      pointerPolicy: "full",
      directPointer: true,
      handleInput: (event): void => this.handleBodyInput(event),
    };
    const body = new LoginDialogBody({
      cancelClaim: this.dialogCancelClaim,
      inputLayer: this.bodyInputLayer,
      setFocused: (focused): void => {
        this.bodyFocused = focused;
        if (this.activeForm !== undefined) this.activeForm.focused = focused;
      },
      render: (width, rows, context): string[] => this.renderBody(width, rows, context),
      invalidate: (): void => this.bodyScroll.invalidate(),
      dispose: (): void => this.disposeBody(),
    });
    this.focusScope = new FocusScope([body], { childOwnership: "owned" });
    this.modal = modalComponent(this.focusScope, {
      title,
      theme: MODAL_THEME,
      size: "normal",
    });
  }

  get signal(): AbortSignal {
    return this.abortController.signal;
  }

  private replaceInputWithSubmittedText(value: string): void {
    const form = this.activeForm;
    if (form === undefined) return;
    this.contentContainer.children = this.contentContainer.children.map((child) =>
      child === form ? new Text(`> ${value}`, 0, 0) : child,
    );
    this.activeForm = undefined;
    form.dispose();
  }

  private cancel(): void {
    if (this.abortController.signal.aborted) return;
    this.abortController.abort();
    if (this.inputRejecter) {
      this.inputRejecter(new Error("Login cancelled"));
      this.inputResolver = undefined;
      this.inputRejecter = undefined;
    }
    this.onComplete(false, "login cancelled");
  }

  private clearContent(): void {
    this.activeForm?.dispose();
    this.activeForm = undefined;
    this.currentAuthUrl = undefined;
    this.actionHint = undefined;
    this.actionStatus = undefined;
    this.dragCopyAvailable = this.copyText !== undefined;
    this.inputHint = undefined;
    this.inputMode = undefined;
    this.urlEnterArmed = false;
    this.contentContainer.clear();
    this.bodyScroll.scrollToStart();
  }

  private addAuthUrl(url: string): void {
    const safeUrl = withoutControlCharacters(url);
    this.currentAuthUrl = safeUrl;
    this.urlEnterArmed = true;
    this.contentContainer.addChild(
      new AuthUrlText(safeUrl, {
        canDragCopy: () => this.dragCopyAvailable,
        copy: () => this.copyAuthUrl(safeUrl),
        dismiss: () => this.cancel(),
        open: () => this.openAuthUrl(safeUrl),
        requestRender: () => this.tui.requestRender(),
      }),
    );
  }

  private addAuthActions(): void {
    this.actionHint = new Text(this.authActionHint(), 1, 0);
    this.actionStatus = new Text("", 1, 0);
    this.contentContainer.addChild(new Spacer(1));
    this.contentContainer.addChild(this.actionHint);
    this.contentContainer.addChild(this.actionStatus);
  }

  private authActionHint(): string {
    const hints: string[] = [];
    if (this.shouldEnterOpenUrl()) hints.push(keyHint("tui.select.confirm", "open"));
    if (this.shouldCopyAuthUrl()) hints.push(rawKeyHint("c", "copy"));
    hints.push(theme.fg("muted", "click open"));
    hints.push(theme.fg("muted", this.dragCopyAvailable ? "drag copy" : "shift+drag select"));
    hints.push(keyHint("tui.select.cancel", "close"));
    return `(${hints.join(theme.fg("dim", "  "))})`;
  }

  private updateAuthActionHint(): void {
    this.actionHint?.setText(this.authActionHint());
  }

  private shouldEnterOpenUrl(): boolean {
    return (
      this.currentAuthUrl !== undefined &&
      this.urlEnterArmed &&
      (this.inputMode === undefined || this.inputValue() === "")
    );
  }

  private shouldCopyAuthUrl(): boolean {
    return (
      this.currentAuthUrl !== undefined &&
      this.copyText !== undefined &&
      (this.inputMode === undefined || this.inputValue() === "")
    );
  }

  private inputActionHint(): string {
    const confirm = this.shouldEnterOpenUrl()
      ? keyHint("tui.select.confirm", "open url first; type or paste to submit")
      : keyHint("tui.select.confirm", this.inputMode === "manual" ? "submit" : "save");
    return `(${keyHint("tui.select.cancel", "close")} ${confirm})`;
  }

  private updateInteractionHints(): void {
    this.updateAuthActionHint();
    this.inputHint?.setText(this.inputActionHint());
  }

  private setActionStatus(message: string, tone: "success" | "warning"): void {
    const status = theme.fg(tone, withoutControlCharacters(message));
    if (this.actionStatus === undefined) {
      this.actionStatus = new Text(status, 1, 0);
      this.contentContainer.addChild(this.actionStatus);
    } else {
      this.actionStatus.setText(status);
    }
    this.tui.requestRender();
  }

  private async copyAuthUrl(url: string): Promise<boolean> {
    if (this.copyText === undefined) {
      this.dragCopyAvailable = false;
      this.updateAuthActionHint();
      this.setActionStatus(
        "login: clipboard unavailable; shift+drag to select the url, then copy it from the terminal",
        "warning",
      );
      return false;
    }

    try {
      const verified = await this.copyText(url);
      if (this.currentAuthUrl !== url) return false;
      if (verified) {
        this.setActionStatus("login: url copied; paste it into a browser", "success");
        return true;
      }
      this.dragCopyAvailable = false;
      this.updateAuthActionHint();
      this.setActionStatus(
        "login: sent url to the terminal clipboard; if paste is empty, shift+drag to select it",
        "warning",
      );
      return false;
    } catch (error: unknown) {
      if (this.currentAuthUrl !== url) return false;
      this.dragCopyAvailable = false;
      this.updateAuthActionHint();
      const message = error instanceof Error ? error.message : String(error);
      this.setActionStatus(
        `login: clipboard unavailable: ${message}; shift+drag to select the url, then copy it`,
        "warning",
      );
      return false;
    }
  }

  private async openAuthUrl(url: string): Promise<void> {
    if (this.inputMode !== undefined) {
      this.urlEnterArmed = false;
      this.updateInteractionHints();
    }
    if (this.openUrl === undefined) {
      this.setActionStatus(
        "login: browser unavailable; copy the url and paste it into a browser you can reach",
        "warning",
      );
      return;
    }

    try {
      await this.openUrl(url);
      if (this.currentAuthUrl !== url) return;
      this.setActionStatus(
        "login: browser opened; finish sign-in there, then return here",
        "success",
      );
    } catch (error: unknown) {
      if (this.currentAuthUrl !== url) return;
      const message = error instanceof Error ? error.message : String(error);
      this.setActionStatus(
        `login: browser unavailable: ${message}; copy the url and paste it into a browser you can reach`,
        "warning",
      );
    }
  }

  /**
   * Called by onAuth callback - show URL and optional instructions
   */
  showAuth(url: string, instructions?: string): void {
    this.clearContent();
    this.contentContainer.addChild(new Spacer(1));
    this.addAuthUrl(url);

    if (instructions) {
      this.contentContainer.addChild(new Spacer(1));
      this.contentContainer.addChild(
        new Text(theme.fg("accent", withoutControlCharacters(instructions)), 1, 0),
      );
    }
    this.contentContainer.addChild(new Spacer(1));
    this.contentContainer.addChild(
      new Text(
        theme.fg("text", "remote or headless: copy this url into a browser you can reach"),
        1,
        0,
      ),
    );
    this.contentContainer.addChild(
      new Text(
        theme.fg(
          "dim",
          "if localhost cannot connect back, copy the final callback url and paste it here",
        ),
        1,
        0,
      ),
    );
    this.addAuthActions();
    this.tui.requestRender();
  }

  /**
   * Called by onDeviceCode callback - show URL and user code.
   */
  showDeviceCode(info: OAuthDeviceCodeInfo): void {
    this.clearContent();
    this.contentContainer.addChild(new Spacer(1));
    this.addAuthUrl(info.verificationUri);
    this.contentContainer.addChild(new Spacer(1));
    // The code is the provider's text too, so it is rendered without whatever
    // instructions a control character in it would carry.
    this.contentContainer.addChild(
      new Text(theme.fg("accent", `enter code: ${withoutControlCharacters(info.userCode)}`), 1, 0),
    );
    this.contentContainer.addChild(
      new Text(
        theme.fg("dim", "remote or headless: open this url on any device, then return here"),
        1,
        0,
      ),
    );
    this.addAuthActions();

    this.tui.requestRender();
  }

  /**
   * Show input for manual code/URL entry (for callback server providers)
   */
  showManualInput(prompt: string): Promise<string> {
    this.inputMode = "manual";
    this.contentContainer.addChild(new Spacer(1));
    this.contentContainer.addChild(new Text(theme.fg("dim", prompt), 1, 0));
    const promise = this.addInputForm();
    this.inputHint = new Text(this.inputActionHint(), 1, 0);
    this.contentContainer.addChild(this.inputHint);
    this.updateAuthActionHint();
    this.bodyScroll.scrollToEnd();
    this.tui.requestRender();
    return promise;
  }

  /**
   * Called by onPrompt callback - show prompt and wait for input
   * Note: Does NOT clear content, appends to existing (preserves URL from showAuth)
   */
  showPrompt(message: string, placeholder?: string): Promise<string> {
    this.inputMode = "prompt";
    this.contentContainer.addChild(new Spacer(1));
    this.contentContainer.addChild(new Text(theme.fg("text", message), 1, 0));
    if (placeholder) {
      this.contentContainer.addChild(new Text(theme.fg("dim", `e.g., ${placeholder}`), 1, 0));
    }
    const promise = this.addInputForm(placeholder);
    this.inputHint = new Text(this.inputActionHint(), 1, 0);
    this.contentContainer.addChild(this.inputHint);
    this.updateInteractionHints();
    this.bodyScroll.scrollToEnd();
    this.tui.requestRender();
    return promise;
  }

  /** Show informational text before another login step. */
  showDetails(lines: string[]): void {
    this.clearContent();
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
    this.modal.handleInput?.(data);
  }

  override render(width: number, context?: RenderContext): string[] {
    return this.modal.render(width, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.modal.renderViewport(width, rows, context);
  }

  override invalidate(): void {
    this.modal.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.modal.dispose?.();
  }

  private addInputForm(placeholder?: string): Promise<string> {
    const promise = new Promise<string>((resolve, reject) => {
      this.inputResolver = resolve;
      this.inputRejecter = reject;
    });
    const field: TextFormField<"value"> = {
      kind: "text",
      key: "value",
      label: "value",
      initialValue: "",
      ...(placeholder === undefined || placeholder === "" ? {} : { placeholder }),
    };
    const form = new Form<LoginInputFields>({
      fields: [field],
      requestRender: (): void => this.tui.requestRender(),
      onSubmit: (values): void => this.submitInput(values.value),
      onCancel: (): void => this.cancel(),
    });
    form.focused = this.bodyFocused;
    this.activeForm = form;
    this.contentContainer.addChild(form);
    return promise;
  }

  private submitInput(value: string): void {
    const resolve = this.inputResolver;
    if (resolve === undefined || this.activeForm === undefined) return;
    this.replaceInputWithSubmittedText(value);
    this.inputMode = undefined;
    this.inputResolver = undefined;
    this.inputRejecter = undefined;
    resolve(value);
    this.updateInteractionHints();
  }

  private inputValue(): string {
    return this.activeForm?.getValues().value ?? "";
  }

  private handleBodyInput(event: TuiInputEvent): void {
    if (event.type === "pointer") {
      const before = this.bodyScroll.scrollOffset;
      this.bodyScroll.inputLayer.handleInput(event);
      if (this.bodyScroll.scrollOffset !== before) this.tui.requestRender();
      return;
    }
    this.handleKey(event.data);
  }

  private handleKey(data: string): void {
    const kb = getKeybindings();

    if (kb.matches(data, "tui.select.cancel")) {
      this.cancel();
      return;
    }

    const authUrl = this.currentAuthUrl;
    if (authUrl !== undefined && data === "c" && this.shouldCopyAuthUrl()) {
      void this.copyAuthUrl(authUrl);
      return;
    }
    if (
      authUrl !== undefined &&
      kb.matches(data, "tui.select.confirm") &&
      this.shouldEnterOpenUrl()
    ) {
      void this.openAuthUrl(authUrl);
      return;
    }

    const before = this.bodyScroll.scrollOffset;
    const shouldScroll =
      data === "\x1b[5~" ||
      data === "\x1b[6~" ||
      (this.activeForm === undefined && this.bodyScroll.handleKey(data));
    if (shouldScroll) {
      if (data === "\x1b[5~" || data === "\x1b[6~") this.bodyScroll.handleKey(data);
      if (this.bodyScroll.scrollOffset !== before) this.tui.requestRender();
      return;
    }

    this.activeForm?.handleInput(data);
    this.updateInteractionHints();
  }

  private renderBody(width: number, rows: number, context?: RenderContext): string[] {
    this.bodyScroll.setViewport(width, Math.max(1, rows));
    return this.bodyScroll.render(width, context);
  }

  private scrollHint(state: ScrollFrameState): string {
    const remaining = Math.max(0, state.contentRows - state.offset - state.viewportRows);
    const hints = [
      state.canScrollUp ? `↑ ${state.offset} more lines` : "",
      state.canScrollDown ? `↓ ${remaining} more lines` : "",
    ].filter((hint) => hint !== "");
    return theme.fg("dim", hints.join(" · "));
  }

  private disposeBody(): void {
    this.activeForm = undefined;
    this.bodyScroll.dispose();
    this.contentContainer.disposeChildren();
  }
}
