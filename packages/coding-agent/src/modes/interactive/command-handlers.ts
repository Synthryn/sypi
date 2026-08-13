/**
 * Built-in slash-command handlers for interactive mode (/copy, /name,
 * /session, /review, /effort, /new, /debug, bash `!` input, /compact, and the
 * easter eggs). Extracted from interactive-mode.ts; talks
 * back through CommandHandlersHost. /reload stays in interactive-mode: its
 * host surface (settings, themes, headers, autocomplete, diagnostics) is the
 * whole mode.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { type Container, Input, Spacer, Text, type TUI, visibleWidth } from "@synthryn/sypi-tui";
import { getDebugLogPath } from "../../config.ts";
import type { AgentSession } from "../../core/agent-session.ts";
import { SessionImportFileNotFoundError } from "../../core/agent-session-runtime.ts";
import { computeCacheWaste } from "../../core/cache-stats.ts";
import { runBuiltinEffort } from "../../core/effort-command.ts";
import { MissingSessionCwdError } from "../../core/session-cwd.ts";
import type { SessionManager } from "../../core/session-manager.ts";
import type { TruncationResult } from "../../core/tools/truncate.ts";
import { mountFramedOverlay, type OverlayHost } from "../../core/tui/overlay.ts";
import { formatTokens } from "../../core/tui/statusline/hud-render.ts";
import { getUsageCostBreakdown } from "../../core/usage-totals.ts";
import { copyToClipboardVerified } from "../../utils/clipboard.ts";
import { runBuiltinReview } from "./builtin-review.ts";
import { ArminComponent } from "./components/armin.ts";
import { BashExecutionComponent } from "./components/bash-execution.ts";
import {
  createSessionBoard,
  type SessionBoardAction,
  SESSION_BOARD_LEGEND,
} from "./components/session-board.ts";
import { appendTranscriptLive, finalizeTranscript } from "./interactive-transcript.ts";
import { getSelectListTheme, theme } from "./theme/theme.ts";

/** What the command handlers need from interactive mode. Accessors are live. */
export interface CommandHandlersHost {
  readonly ui: TUI;
  session(): AgentSession;
  sessionManager(): SessionManager;
  overlay(): OverlayHost;
  /** Chat container commands append output rows to. */
  chat(): Container;
  showStatus(message: string): void;
  showError(message: string): void;
  showWarning(message: string): void;
  clearStatusIndicator(): void;
  showExtensionConfirm(title: string, message: string): Promise<boolean>;
  showExtensionNotify(message: string, type?: "info" | "warning" | "error"): void;
  promptForMissingSessionCwd(error: MissingSessionCwdError): Promise<string | undefined>;
  handleFatalRuntimeError(prefix: string, error: unknown): Promise<never>;
  importFromJsonl(inputPath: string, cwdOverride?: string): Promise<{ cancelled: boolean }>;
  newSession(): Promise<{ cancelled: boolean }>;
  /** Wipe per-session surfaces after /new so the fresh session gets one brand surface. */
  resetSessionSlate(): void;
  /** Mount a bash surface into the pending area while the agent streams. */
  mountPendingBash(component: BashExecutionComponent): void;
}

export class CommandHandlers {
  private readonly host: CommandHandlersHost;
  private bashComponent: BashExecutionComponent | undefined = undefined;

  constructor(host: CommandHandlersHost) {
    this.host = host;
  }

  private async exportSession(outputPath: string | undefined): Promise<void> {
    try {
      if (outputPath?.endsWith(".jsonl")) {
        const filePath = this.host.session().exportToJsonl(outputPath);
        this.host.showStatus(`session exported to: ${filePath}`);
      } else {
        const filePath = await this.host.session().exportToHtml(outputPath);
        this.host.showStatus(`session exported to: ${filePath}`);
      }
    } catch (error: unknown) {
      this.host.showError(
        `failed to export session: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
  }

  private async importSession(inputPath: string): Promise<void> {
    const confirmed = await this.host.showExtensionConfirm(
      "import session",
      `replace current session with ${inputPath}?`,
    );
    if (!confirmed) {
      this.host.showStatus("import cancelled");
      return;
    }

    try {
      this.host.clearStatusIndicator();
      const result = await this.host.importFromJsonl(inputPath);
      if (result.cancelled) {
        this.host.showStatus("import cancelled");
        return;
      }
      this.host.showStatus(`session imported from: ${inputPath}`);
    } catch (error: unknown) {
      if (error instanceof MissingSessionCwdError) {
        const selectedCwd = await this.host.promptForMissingSessionCwd(error);
        if (!selectedCwd) {
          this.host.showStatus("import cancelled");
          return;
        }
        const result = await this.host.importFromJsonl(inputPath, selectedCwd);
        if (result.cancelled) {
          this.host.showStatus("import cancelled");
          return;
        }
        this.host.showStatus(`session imported from: ${inputPath}`);
        return;
      }
      if (error instanceof SessionImportFileNotFoundError) {
        this.host.showError(`failed to import session: ${error.message}`);
        return;
      }
      await this.host.handleFatalRuntimeError("failed to import session", error);
    }
  }

  async handleCopyCommand(): Promise<void> {
    const text = this.host.session().getLastAssistantText();
    if (!text) {
      this.host.showError("no agent messages to copy yet");
      return;
    }

    try {
      const verified = await copyToClipboardVerified(text);
      this.host.showStatus(
        verified
          ? "copied last agent message to clipboard"
          : "sent last agent message to the terminal clipboard; your terminal may need OSC 52 enabled",
      );
    } catch (error) {
      this.host.showError(error instanceof Error ? error.message : String(error));
    }
  }

  async handleNameCommand(text: string): Promise<void> {
    const name = text.replace(/^\/name\s*/, "").trim();
    if (name) {
      this.applySessionName(name);
      return;
    }
    const currentName = this.host.sessionManager().getSessionName();
    const chosen = await this.promptForSessionName(currentName);
    if (chosen === undefined) {
      this.host.showStatus(
        currentName ? `session name unchanged: ${currentName}` : "session name unchanged",
      );
      return;
    }
    this.applySessionName(chosen);
  }

  /**
   * Centered prompt for a bare `/name`. Prefilled with the current name so the
   * modal edits rather than replaces it; resolves undefined on Escape and on an
   * empty submission, both of which leave the session name untouched.
   */
  private promptForSessionName(currentName: string | undefined): Promise<string | undefined> {
    return mountFramedOverlay<string | undefined>(
      this.host.overlay(),
      (_tui, _theme, _keybindings, done) => {
        const input = new Input();
        input.focused = true;
        if (currentName) input.setValue(currentName);
        input.onSubmit = (value: string): void => {
          const trimmed = value.trim();
          done(trimmed === "" ? undefined : trimmed);
        };
        input.onEscape = (): void => done(undefined);
        return {
          render: (width: number): string[] => [
            ...input.render(width),
            theme.fg(
              "dim",
              currentName ? `current name: ${currentName}` : "this session has no name yet",
            ),
          ],
          invalidate: (): void => input.invalidate(),
          handleInput: (data: string): void => input.handleInput(data),
        };
      },
      {
        title: "name this session",
        legend: () => ["enter/click save · esc close"],
        cancelValue: () => undefined,
      },
    ).result;
  }

  private applySessionName(name: string): void {
    this.host.session().setSessionName(name);
    const sessionName = this.host.sessionManager().getSessionName();
    if (sessionName !== name) {
      this.host.showWarning(
        `session name was normalized from ${JSON.stringify(name)} to ${JSON.stringify(sessionName)}`,
      );
    }
    this.host.showStatus(`session name set: ${sessionName ?? name}`);
  }

  private buildSessionInfo(): string {
    const session = this.host.session();
    const stats = session.getSessionStats();
    const sessionName = this.host.sessionManager().getSessionName();
    const entries = this.host.sessionManager().getEntries();
    const cacheWaste = computeCacheWaste(entries, session.modelRuntime);

    // Cost/token totals per provider/model actually used (e.g. OpenRouter `auto`
    // resolves to a concrete responseModel). Usage without model attribution is
    // grouped separately so the breakdown reconciles with the session total.
    const usageBreakdown = getUsageCostBreakdown(entries);

    let info = "";
    if (sessionName) {
      info += `${theme.fg("dim", "name:")} ${sessionName}\n`;
    }
    info += `${theme.fg("dim", "file:")} ${stats.sessionFile ?? "in-memory"}\n`;
    info += `${theme.fg("dim", "id:")} ${stats.sessionId}\n\n`;
    info += `${theme.bold("messages")}\n`;
    info += `${theme.fg("dim", "total:")} ${stats.totalMessages}\n`;
    info += `${theme.fg("dim", "user:")} ${stats.userMessages}\n`;
    info += `${theme.fg("dim", "assistant:")} ${stats.assistantMessages}\n`;
    info += `${theme.fg("dim", "tools:")} ${stats.toolCalls} calls, ${stats.toolResults} results\n\n`;
    info += `${theme.bold("tokens")}\n`;
    // "Input" is the full prompt volume. With cache activity, split it into
    // cached (served from cache) vs uncached (everything else) - the only
    // provider-independent split. Cache writes, where reported, are a detail
    // of the uncached portion.
    const { input, cacheRead, cacheWrite } = stats.tokens;
    const promptTokens = input + cacheRead + cacheWrite;
    info += `${theme.fg("dim", "input:")} ${promptTokens.toLocaleString()}\n`;
    if (promptTokens > 0 && (cacheRead > 0 || cacheWrite > 0)) {
      const hitRate = theme.fg("dim", `(${((cacheRead / promptTokens) * 100).toFixed(1)}%)`);
      info += `  ${theme.fg("dim", "cached:")} ${cacheRead.toLocaleString()} ${hitRate}\n`;
      const written =
        cacheWrite > 0
          ? ` ${theme.fg("dim", `(${cacheWrite.toLocaleString()} written to cache)`)}`
          : "";
      info += `  ${theme.fg("dim", "uncached:")} ${(input + cacheWrite).toLocaleString()}${written}\n`;
    }
    info += `${theme.fg("dim", "output:")} ${stats.tokens.output.toLocaleString()}\n`;
    info += `${theme.fg("dim", "total:")} ${stats.tokens.total.toLocaleString()}\n`;

    if (stats.cost > 0 || cacheWaste.missedTokens > 0) {
      info += `\n${theme.bold("cost")}\n`;
      info += `${theme.fg("dim", "total:")} $${stats.cost.toFixed(3)}`;
      if (usageBreakdown.length > 1) {
        for (const entry of usageBreakdown) {
          info += `\n  ${theme.fg("dim", `${entry.key}:`)} $${entry.cost.toFixed(3)} ${theme.fg("dim", `(${formatTokens(entry.tokens)} tokens)`)}`;
        }
      }
      if (cacheWaste.missedTokens > 0) {
        const missLabel = cacheWaste.missCount === 1 ? "1 miss" : `${cacheWaste.missCount} misses`;
        const detail = `${cacheWaste.missedTokens.toLocaleString()} tokens, ${missLabel}`;
        info +=
          cacheWaste.missedCost >= 0.0001
            ? `\n${theme.fg("dim", "cache re-billed:")} $${cacheWaste.missedCost.toFixed(3)} ${theme.fg("dim", `(${detail})`)}`
            : `\n${theme.fg("dim", "cache re-billed:")} ${detail}`;
      }
    }

    return info;
  }

  private promptForSessionAction(info: string): Promise<SessionBoardAction | undefined> {
    return mountFramedOverlay<SessionBoardAction | undefined>(
      this.host.overlay(),
      (_tui, _theme, _keybindings, done) => createSessionBoard(info, getSelectListTheme(), done),
      {
        title: "session",
        size: "large",
        legend: () => [SESSION_BOARD_LEGEND],
        cancelValue: () => undefined,
        viewport: () => ({
          columns: this.host.ui.terminal.columns,
          rows: this.host.ui.terminal.rows,
        }),
      },
    ).result;
  }

  private promptForSessionPath(action: SessionBoardAction): Promise<string | undefined> {
    const exporting = action === "export";
    return mountFramedOverlay<string | undefined>(
      this.host.overlay(),
      (tui, _theme, _keybindings, done) => {
        const input = new Input();
        const hint = new Text(
          theme.fg(
            "dim",
            exporting
              ? "leave blank for HTML here; end the path in .jsonl for raw data"
              : "enter the JSONL file that should replace this session",
          ),
          0,
          0,
        );
        let issue: string | undefined;
        input.focused = true;
        input.onSubmit = (value: string): void => {
          const trimmed = value.trim();
          if (!exporting && trimmed === "") {
            issue = "session: enter a JSONL file";
            tui.requestRender();
            return;
          }
          done(trimmed);
        };
        input.onEscape = (): void => done(undefined);
        return {
          render: (width: number): string[] => [
            ...input.render(width),
            ...hint.render(width),
            ...(issue === undefined
              ? []
              : new Text(theme.fg("warning", issue), 0, 0).render(width)),
          ],
          invalidate: (): void => {
            input.invalidate();
            hint.invalidate();
          },
          handleInput: (data: string): void => input.handleInput(data),
        };
      },
      {
        title: `${action} session`,
        legend: () => [`enter ${action} · esc close`],
        cancelValue: () => undefined,
        viewport: () => ({
          columns: this.host.ui.terminal.columns,
          rows: this.host.ui.terminal.rows,
        }),
      },
    ).result;
  }

  async handleSessionCommand(): Promise<void> {
    const action = await this.promptForSessionAction(this.buildSessionInfo());
    if (action === undefined) return;

    const selectedPath = await this.promptForSessionPath(action);
    if (selectedPath === undefined) return;
    if (action === "export") {
      await this.exportSession(selectedPath === "" ? undefined : selectedPath);
      return;
    }
    await this.importSession(selectedPath);
  }

  async handleReviewCommand(raw: string): Promise<void> {
    await runBuiltinReview(
      {
        cwd: this.host.sessionManager().getCwd(),
        session: this.host.session(),
        hasUI: this.host.ui !== undefined,
        mode: "tui",
        overlay: this.host.overlay(),
        atlassianActive:
          this.host.session().extensionRunner.getToolDefinition("atlassian") !== undefined,
        notify: (message, level) => this.host.showExtensionNotify(message, level),
      },
      raw,
    );
  }

  async handleEffortCommand(raw: string): Promise<void> {
    await runBuiltinEffort(
      {
        hasUI: this.host.ui !== undefined,
        overlay: this.host.overlay(),
        notify: (message, level) => this.host.showExtensionNotify(message, level),
        getCurrentLevel: () => this.host.session().thinkingLevel,
        getDefaultLevel: () => this.host.session().resolveEffortDefault(),
        getModel: () => this.host.session().model,
        getProfileName: () => this.host.session().getActiveProfileName(),
        setPreferredLevel: (level) => this.host.session().setPreferredThinkingLevel(level),
        getListTheme: () => getSelectListTheme(),
      },
      raw,
    );
  }

  async handleClearCommand(): Promise<void> {
    this.host.clearStatusIndicator();
    try {
      const result = await this.host.newSession();
      if (result.cancelled) {
        return;
      }
      this.host.resetSessionSlate();
    } catch (error: unknown) {
      await this.host.handleFatalRuntimeError("failed to create session", error);
    }
  }

  handleDebugCommand(): void {
    const width = this.host.ui.terminal.columns;
    const height = this.host.ui.terminal.rows;
    const allLines = this.host.ui.render(width);

    const debugLogPath = getDebugLogPath();
    const debugData = [
      `Debug output at ${new Date().toISOString()}`,
      `Terminal: ${width}x${height}`,
      `Total lines: ${allLines.length}`,
      "",
      "=== All rendered lines with visible widths ===",
      ...allLines.map((line, idx) => {
        const vw = visibleWidth(line);
        const escaped = JSON.stringify(line);
        return `[${idx}] (w=${vw}) ${escaped}`;
      }),
      "",
      "=== Agent messages (JSONL) ===",
      ...this.host.session().messages.map((msg) => JSON.stringify(msg)),
      "",
    ].join("\n");

    fs.mkdirSync(path.dirname(debugLogPath), { recursive: true });
    fs.writeFileSync(debugLogPath, debugData);

    this.host.showStatus(`debug: log written to ${debugLogPath}`);
  }

  handleArminSaysHi(): void {
    this.host.chat().addChild(new Spacer(1));
    this.host.chat().addChild(new ArminComponent(this.host.ui));
    this.host.ui.requestRender();
  }

  async handleBashCommand(command: string, excludeFromContext = false): Promise<void> {
    const session = this.host.session();
    const extensionRunner = session.extensionRunner;

    const eventResult = await extensionRunner.emitUserBash({
      type: "user_bash",
      command,
      excludeFromContext,
      cwd: this.host.sessionManager().getCwd(),
    });

    // An extension that supplies a result has already run the command; this
    // path only renders and records it, never reaching session.executeBash.
    if (eventResult?.result) {
      const result = eventResult.result;
      const isDeferred = session.isStreaming;

      const bashComponent = new BashExecutionComponent(command, this.host.ui, excludeFromContext);
      this.bashComponent = bashComponent;
      if (isDeferred) {
        this.host.mountPendingBash(bashComponent);
      } else {
        appendTranscriptLive(this.host.chat(), bashComponent);
      }

      if (result.output) {
        bashComponent.appendOutput(result.output);
      }
      bashComponent.setComplete(
        result.exitCode,
        result.cancelled,
        result.truncated
          ? ({ truncated: true, content: result.output } as TruncationResult)
          : undefined,
        result.fullOutputPath,
      );
      if (!isDeferred) {
        finalizeTranscript(
          this.host.chat(),
          bashComponent,
          result.cancelled ? "interrupted" : result.exitCode === 0 ? "complete" : "failed",
        );
      }

      session.recordBashResult(command, result, { excludeFromContext });
      this.bashComponent = undefined;
      this.host.ui.requestRender();
      return;
    }

    const isDeferred = session.isStreaming;
    const bashComponent = new BashExecutionComponent(command, this.host.ui, excludeFromContext);
    this.bashComponent = bashComponent;
    const chat = this.host.chat();

    if (isDeferred) {
      this.host.mountPendingBash(bashComponent);
    } else {
      appendTranscriptLive(chat, bashComponent);
    }
    this.host.ui.requestRender();

    try {
      const result = await session.executeBash(
        command,
        (chunk) => {
          if (this.bashComponent) {
            this.bashComponent.appendOutput(chunk);
            this.host.ui.requestRender();
          }
        },
        {
          excludeFromContext,
          ...(eventResult?.operations === undefined ? {} : { operations: eventResult.operations }),
        },
      );

      bashComponent.setComplete(
        result.exitCode,
        result.cancelled,
        result.truncated
          ? ({ truncated: true, content: result.output } as TruncationResult)
          : undefined,
        result.fullOutputPath,
      );
      if (!isDeferred) {
        finalizeTranscript(
          chat,
          bashComponent,
          result.cancelled ? "interrupted" : result.exitCode === 0 ? "complete" : "failed",
        );
      }
    } catch (error) {
      bashComponent.setComplete(undefined, false);
      if (!isDeferred) finalizeTranscript(chat, bashComponent, "failed");
      this.host.showError(
        `bash command failed: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }

    this.bashComponent = undefined;
    this.host.ui.requestRender();
  }

  async handleCompactCommand(customInstructions?: string): Promise<void> {
    this.host.clearStatusIndicator();

    try {
      await this.host.session().compact(customInstructions);
    } catch {
      // Ignore, will be emitted as an event
    }
  }
}
