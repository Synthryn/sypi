import type { ImageContent } from "@synthryn/sypi-ai/compat";
import { resolveBuiltinSlashCommandAlias } from "../../core/slash-commands.ts";
import type { CommandHandlers } from "./command-handlers.ts";
import { resolveSettingsDeepLink } from "./components/settings-catalog.ts";

export interface InteractiveSubmitPrompt {
  text: string;
  images: ImageContent[];
}

interface InteractiveSubmitEditor {
  addToHistory?(text: string): void;
  setText(text: string): void;
}

interface InteractiveSubmitHost {
  editor: InteractiveSubmitEditor;
  commandHandlers: Pick<
    CommandHandlers,
    | "handleArminSaysHi"
    | "handleBashCommand"
    | "handleClearCommand"
    | "handleCompactCommand"
    | "handleDebugCommand"
    | "handleEffortCommand"
    | "handleNameCommand"
    | "handleReviewCommand"
    | "handleSessionCommand"
  >;
  isBashRunning(): boolean;
  isCompacting(): boolean;
  isExtensionCommand(text: string): boolean;
  isStreaming(): boolean;
  pinFileMentions(text: string): Promise<InteractiveSubmitPrompt | undefined>;
  confirmPromptCacheIdle?(): Promise<boolean>;
  queueCompactionMessage(
    prompt: InteractiveSubmitPrompt,
    originalText: string,
    mode: "steer" | "followUp",
  ): void;
  queueInput(prompt: InteractiveSubmitPrompt): void;
  requestRender(): void;
  sendPrompt(
    text: string,
    options?: { images?: ImageContent[]; streamingBehavior?: "steer" },
  ): Promise<void>;
  setBashMode(value: boolean): void;
  showOAuthSelector(): void;
  flushPendingBashComponents(): void;
  handleLoginCommand(providerRef: string | undefined): Promise<void>;
  handleModelCommand(searchTerm: string | undefined): Promise<void>;
  handleProfileCommand(profileName: string): Promise<void>;
  handleReloadCommand(): Promise<void>;
  handleThemeCommand(themeName: string): Promise<void>;
  handleLocalUsageCommand(): Promise<void>;
  handleProviderUsageCommand(providerRef: string): Promise<void>;
  hasExtensionCommand(name: string): boolean;
  recordBuiltinCommand(name: string): void;
  showPresentationProfileSelector(): void;
  showSessionSelector(): void;
  showSettingsSelector(initialSection: string | undefined): void;
  showStatus(message: string): void;
  showTrustSelector(): void;
  showUserMessageSelector(): void;
  showTreeSelector(): void;
  showWarning(message: string): void;
  shutdown(): Promise<void>;
  updateEditorBorderColor(): void;
  updatePendingMessagesDisplay(): void;
}

export async function routeInteractiveSubmit(
  host: InteractiveSubmitHost,
  input: string,
): Promise<void> {
  let text = input.trim();
  if (!text) return;
  text = resolveBuiltinSlashCommandAlias(text);
  if (text === ":") {
    host.showSettingsSelector(undefined);
    host.editor.setText("");
    return;
  }
  const settingsRoute = /^:([^\s]+)$/u.exec(text)?.[1];
  if (settingsRoute !== undefined && resolveSettingsDeepLink(settingsRoute) !== undefined) {
    host.showSettingsSelector(settingsRoute);
    host.editor.setText("");
    return;
  }
  const slashCommand = /^\/([a-z0-9_:-]+)(?:\s|$)/.exec(text);
  if (slashCommand !== null && !host.isExtensionCommand(text)) {
    host.recordBuiltinCommand(slashCommand[1]);
  }

  const settingsMatch = /^\/settings(?:\s+([^\s]+))?$/.exec(text);
  if (settingsMatch !== null) {
    host.showSettingsSelector(settingsMatch[1]);
    host.editor.setText("");
    return;
  }
  const profileMatch = /^\/profile\s+(.+)$/u.exec(text);
  const profileName = profileMatch?.[1];
  if (profileName !== undefined) {
    host.editor.setText("");
    await host.handleProfileCommand(profileName.trim());
    return;
  }
  const themeMatch = /^\/theme\s+(.+)$/u.exec(text);
  const themeName = themeMatch?.[1];
  if (themeName !== undefined && !host.hasExtensionCommand("theme")) {
    host.editor.setText("");
    await host.handleThemeCommand(themeName.trim());
    return;
  }
  if (text === "/usage") {
    host.editor.setText("");
    await host.handleLocalUsageCommand();
    return;
  }
  if (text.startsWith("/usage ")) {
    const route = text.slice(7).trim();
    const providerRoute = /^provider(?:\s+(.+))?$/u.exec(route);
    const providerRef = providerRoute === null ? route : (providerRoute[1]?.trim() ?? "");
    host.editor.setText("");
    await host.handleProviderUsageCommand(providerRef);
    return;
  }
  if (text === "/presentation") {
    host.showPresentationProfileSelector();
    host.editor.setText("");
    return;
  }
  if (text === "/model" || text.startsWith("/model ")) {
    const searchTerm = text.startsWith("/model ") ? text.slice(7).trim() : undefined;
    host.editor.setText("");
    await host.handleModelCommand(searchTerm);
    return;
  }
  if (text === "/name" || text.startsWith("/name ")) {
    host.editor.setText("");
    await host.commandHandlers.handleNameCommand(text);
    return;
  }
  if (text === "/session") {
    host.editor.setText("");
    await host.commandHandlers.handleSessionCommand();
    return;
  }
  if (/^\/(?:session|import|export)\s+/u.test(text)) {
    host.showWarning("session: choose import or export inside /session");
    host.editor.setText("");
    return;
  }
  if (text === "/fork") {
    if (host.hasExtensionCommand("history")) await host.sendPrompt("/history fork");
    else host.showUserMessageSelector();
    host.editor.setText("");
    return;
  }
  if (text === "/tree") {
    if (host.hasExtensionCommand("history")) await host.sendPrompt("/history tree");
    else host.showTreeSelector();
    host.editor.setText("");
    return;
  }
  if (text === "/trust") {
    host.showTrustSelector();
    host.editor.setText("");
    return;
  }
  if (text === "/login" || text.startsWith("/login ")) {
    const providerRef = text.startsWith("/login ") ? text.slice(7).trim() : undefined;
    host.editor.setText("");
    await host.handleLoginCommand(providerRef);
    return;
  }
  if (text === "/logout") {
    host.showOAuthSelector();
    host.editor.setText("");
    return;
  }
  if ((text === "/review" || text.startsWith("/review ")) && !host.hasExtensionCommand("review")) {
    const reviewArgs = text.startsWith("/review ") ? text.slice(8).trim() : "";
    host.editor.setText("");
    await host.commandHandlers.handleReviewCommand(reviewArgs);
    return;
  }
  if ((text === "/effort" || text.startsWith("/effort ")) && !host.hasExtensionCommand("effort")) {
    const effortArgs = text.startsWith("/effort ") ? text.slice(8).trim() : "";
    host.editor.setText("");
    await host.commandHandlers.handleEffortCommand(effortArgs);
    return;
  }
  if (text === "/new") {
    host.editor.setText("");
    await host.commandHandlers.handleClearCommand();
    return;
  }
  if (text === "/compact" || text.startsWith("/compact ")) {
    const customInstructions = text.startsWith("/compact ") ? text.slice(9).trim() : undefined;
    host.editor.setText("");
    await host.commandHandlers.handleCompactCommand(customInstructions);
    return;
  }
  if (text === "/reload") {
    host.editor.setText("");
    await host.handleReloadCommand();
    return;
  }
  if (text === "/debug") {
    host.commandHandlers.handleDebugCommand();
    host.editor.setText("");
    return;
  }
  if (text === "/arminsayshi") {
    host.commandHandlers.handleArminSaysHi();
    host.editor.setText("");
    return;
  }
  if (text === "/resume") {
    host.showSessionSelector();
    host.editor.setText("");
    return;
  }
  if (text === "/exit") {
    host.editor.setText("");
    await host.shutdown();
    return;
  }

  if (text.startsWith("!")) {
    const isExcluded = text.startsWith("!!");
    const command = isExcluded ? text.slice(2).trim() : text.slice(1).trim();
    if (command) {
      if (host.isBashRunning()) {
        host.showWarning("A bash command is already running. Press Esc to cancel it first.");
        host.editor.setText(text);
        return;
      }
      host.editor.addToHistory?.(text);
      await host.commandHandlers.handleBashCommand(command, isExcluded);
      host.setBashMode(false);
      host.updateEditorBorderColor();
      return;
    }
  }

  const pinned = await host.pinFileMentions(text);
  if (pinned === undefined) {
    host.editor.setText(text);
    return;
  }

  if (!host.isCompacting() && !host.isStreaming()) {
    const confirmed = await host.confirmPromptCacheIdle?.();
    if (confirmed === false) {
      host.editor.setText(text);
      return;
    }
  }

  if (host.isCompacting()) {
    if (host.isExtensionCommand(text)) {
      host.editor.addToHistory?.(text);
      host.editor.setText("");
      await host.sendPrompt(pinned.text);
    } else {
      host.queueCompactionMessage(pinned, text, "steer");
    }
    return;
  }

  if (host.isStreaming()) {
    host.editor.addToHistory?.(text);
    host.editor.setText("");
    await host.sendPrompt(pinned.text, {
      streamingBehavior: "steer",
      ...(pinned.images.length > 0 ? { images: pinned.images } : {}),
    });
    host.updatePendingMessagesDisplay();
    host.requestRender();
    return;
  }

  host.flushPendingBashComponents();
  host.queueInput(pinned);
  host.editor.addToHistory?.(text);
}
