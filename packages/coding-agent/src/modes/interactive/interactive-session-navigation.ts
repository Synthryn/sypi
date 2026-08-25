import type { AgentSession } from "../../core/agent-session.ts";
import type { AgentSessionRuntime } from "../../core/agent-session-runtime.ts";
import type { ExtensionCommandContext, ProjectTrustContext } from "../../core/extensions/index.ts";
import type { KeybindingsManager } from "../../core/keybindings.ts";
import { MissingSessionCwdError } from "../../core/session-cwd.ts";
import { SessionManager } from "../../core/session-manager.ts";
import type { SettingsManager } from "../../core/settings-manager.ts";
import { copyToClipboardVerified } from "../../utils/clipboard.ts";
import { type Component, type EditorComponent, Spacer, type TUI } from "@synthryn/sypi-tui";
import type { ComposerEditor } from "./components/composer-editor.ts";
import {
  BranchSummaryStatusIndicator,
  type StatusIndicator,
} from "./components/status-indicator.ts";
import { TreeSelectorComponent } from "./components/tree-selector.ts";
import { UserMessageSelectorComponent } from "./components/user-message-selector.ts";
import { SessionSelectorComponent } from "./components/session-selector.ts";
import type { MotionRuntime } from "./motion-runtime.ts";
import type { TranscriptComponent } from "./components/transcript.ts";

type SelectorFactory = (done: () => void) => { component: Component; focus: Component };

export interface InteractiveSessionNavigationHost {
  readonly ui: TUI;
  readonly keybindings: KeybindingsManager;
  readonly defaultEditor: ComposerEditor;
  readonly chatContainer: TranscriptComponent;
  readonly motion: MotionRuntime;
  getEditor(): EditorComponent;
  getRuntimeHost(): AgentSessionRuntime;
  getSession(): AgentSession;
  getSessionManager(): SessionManager;
  getSettingsManager(): SettingsManager;
  showSelector(create: SelectorFactory): void;
  showExtensionEditor(title: string, prefill?: string): Promise<string | undefined>;
  showExtensionSelector(title: string, options: string[]): Promise<string | undefined>;
  showStatus(message: string): void;
  showError(message: string): void;
  restoreQueuedMessagesToEditor(): void;
  showStatusIndicator(indicator: StatusIndicator): void;
  clearStatusIndicator(kind?: StatusIndicator["kind"]): void;
  renderInitialMessages(): void;
  flushCompactionQueue(options?: { willRetry?: boolean }): Promise<void>;
  shutdown(): Promise<void>;
  promptForMissingSessionCwd(error: MissingSessionCwdError): Promise<string | undefined>;
  createProjectTrustContext(cwd: string): ProjectTrustContext;
  handleFatalRuntimeError(prefix: string, error: unknown): Promise<never>;
}

export function showInteractiveUserMessageSelector(host: InteractiveSessionNavigationHost): void {
  const userMessages = host.getSession().getUserMessagesForForking();

  if (userMessages.length === 0) {
    host.showStatus("No messages to fork from");
    return;
  }

  const initialSelectedId = userMessages[userMessages.length - 1]?.entryId;

  host.showSelector((done) => {
    const selector = new UserMessageSelectorComponent(
      userMessages.map((message) => ({ id: message.entryId, text: message.text })),
      async (entryId) => {
        done();
        try {
          const result = await host.getRuntimeHost().fork(entryId);
          if (result.cancelled) {
            host.ui.requestRender();
            return;
          }

          host.getEditor().setText(result.selectedText ?? "");
          host.showStatus("Forked to new session");
        } catch (error: unknown) {
          host.showError(error instanceof Error ? error.message : String(error));
        }
      },
      () => {
        done();
        host.ui.requestRender();
      },
      initialSelectedId,
    );
    return { component: selector, focus: selector.getMessageList() };
  });
}

export function showInteractiveTreeSelector(
  host: InteractiveSessionNavigationHost,
  initialSelectedId?: string,
): void {
  const sessionManager = host.getSessionManager();
  const tree = sessionManager.getTree();
  const realLeafId = sessionManager.getLeafId();
  const initialFilterMode = host.getSettingsManager().getTreeFilterMode();

  if (tree.length === 0) {
    host.showStatus("No entries in session");
    return;
  }

  host.showSelector((done) => {
    const selector = new TreeSelectorComponent(
      tree,
      realLeafId,
      host.ui.terminal.rows,
      async (entryId) => {
        if (entryId === host.getSessionManager().getLeafId()) {
          done();
          host.showStatus("Already at this point");
          return;
        }

        done();

        let wantsSummary = false;
        let customInstructions: string | undefined;

        if (!host.getSettingsManager().getBranchSummarySkipPrompt()) {
          while (true) {
            const summaryChoice = await host.showExtensionSelector("Summarize branch?", [
              "No summary",
              "Summarize",
              "Summarize with custom prompt",
            ]);

            if (summaryChoice === undefined) {
              showInteractiveTreeSelector(host, entryId);
              return;
            }

            wantsSummary = summaryChoice !== "No summary";

            if (summaryChoice === "Summarize with custom prompt") {
              customInstructions = await host.showExtensionEditor(
                "Custom summarization instructions",
              );
              if (customInstructions === undefined) {
                continue;
              }
            }

            break;
          }
        }

        if (host.getSession().isStreaming) {
          host.restoreQueuedMessagesToEditor();
          await host.getSession().abort();
        }

        let showingSummaryIndicator = false;
        const originalOnEscape = host.defaultEditor.onEscape;

        if (wantsSummary) {
          host.defaultEditor.onEscape = () => {
            host.getSession().abortBranchSummary();
          };
          host.chatContainer.addChild(new Spacer(1));
          host.showStatusIndicator(new BranchSummaryStatusIndicator(host.ui, host.motion));
          showingSummaryIndicator = true;
          host.ui.requestRender();
        }

        try {
          const result = await host.getSession().navigateTree(entryId, {
            summarize: wantsSummary,
            ...(customInstructions === undefined ? {} : { customInstructions }),
          });

          if (result.aborted) {
            host.showStatus("Branch summarization cancelled");
            showInteractiveTreeSelector(host, entryId);
            return;
          }
          if (result.cancelled) {
            host.showStatus("Navigation cancelled");
            return;
          }

          host.chatContainer.clear();
          host.renderInitialMessages();
          if (result.editorText && !host.getEditor().getText().trim()) {
            host.getEditor().setText(result.editorText);
          }
          host.showStatus("Navigated to selected point");
          void host.flushCompactionQueue({ willRetry: false });
        } catch (error: unknown) {
          host.showError(error instanceof Error ? error.message : String(error));
        } finally {
          if (showingSummaryIndicator) {
            host.clearStatusIndicator("branchSummary");
          }
          if (originalOnEscape === undefined) delete host.defaultEditor.onEscape;
          else host.defaultEditor.onEscape = originalOnEscape;
        }
      },
      () => {
        done();
        host.ui.requestRender();
      },
      (entryId, label) => {
        host.getSessionManager().appendLabelChange(entryId, label);
        host.ui.requestRender();
      },
      initialSelectedId,
      initialFilterMode,
    );
    selector.onCopy = async (text) => {
      if (!text) {
        host.showError("Selected entry has no text to copy");
        return;
      }
      try {
        const verified = await copyToClipboardVerified(text);
        host.showStatus(
          verified
            ? "Copied selected message to clipboard"
            : "sent selected message to the terminal clipboard; your terminal may need OSC 52 enabled",
        );
      } catch (error: unknown) {
        host.showError(error instanceof Error ? error.message : String(error));
      }
    };
    selector.onError = (error) => {
      host.showError(error instanceof Error ? error.message : String(error));
    };
    return { component: selector, focus: selector };
  });
}

export function showInteractiveSessionSelector(host: InteractiveSessionNavigationHost): void {
  host.showSelector((done) => {
    const selector = new SessionSelectorComponent(
      (onProgress) =>
        SessionManager.list(
          host.getSessionManager().getCwd(),
          host.getSessionManager().getSessionDir(),
          onProgress,
        ),
      (onProgress) =>
        host.getSessionManager().usesDefaultSessionDir()
          ? SessionManager.listAll(onProgress)
          : SessionManager.listAll(host.getSessionManager().getSessionDir(), onProgress),
      async (sessionPath) => {
        done();
        await resumeInteractiveSession(host, sessionPath);
      },
      () => {
        done();
        host.ui.requestRender();
      },
      () => {
        void host.shutdown();
      },
      () => host.ui.requestRender(),
      {
        renameSession: async (sessionFilePath: string, nextName: string | undefined) => {
          const next = (nextName ?? "").trim();
          if (!next) return;
          const manager = SessionManager.open(sessionFilePath);
          manager.appendSessionInfo(next);
        },
        showRenameHint: true,
        keybindings: host.keybindings,
      },
      host.getSessionManager().getSessionFile(),
    );
    return { component: selector, focus: selector };
  });
}

export async function resumeInteractiveSession(
  host: InteractiveSessionNavigationHost,
  sessionPath: string,
  options?: Parameters<ExtensionCommandContext["switchSession"]>[1],
): Promise<{ cancelled: boolean }> {
  host.clearStatusIndicator();
  try {
    const result = await host.getRuntimeHost().switchSession(sessionPath, {
      ...(options?.withSession === undefined ? {} : { withSession: options.withSession }),
      projectTrustContextFactory: (cwd) => host.createProjectTrustContext(cwd),
    });
    if (result.cancelled) {
      return result;
    }
    host.showStatus("Resumed session");
    return result;
  } catch (error: unknown) {
    if (error instanceof MissingSessionCwdError) {
      const selectedCwd = await host.promptForMissingSessionCwd(error);
      if (!selectedCwd) {
        host.showStatus("Resume cancelled");
        return { cancelled: true };
      }
      const result = await host.getRuntimeHost().switchSession(sessionPath, {
        cwdOverride: selectedCwd,
        ...(options?.withSession === undefined ? {} : { withSession: options.withSession }),
        projectTrustContextFactory: (cwd) => host.createProjectTrustContext(cwd),
      });
      if (result.cancelled) {
        return result;
      }
      host.showStatus("Resumed session in current cwd");
      return result;
    }
    return host.handleFatalRuntimeError("Failed to resume session", error);
  }
}
