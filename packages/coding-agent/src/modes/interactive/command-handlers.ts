/**
 * Built-in slash-command handlers for interactive mode (/export, /import,
 * /copy, /name, /session, /review, /effort, /new, /debug, bash `!` input,
 * /compact, and the easter eggs). Extracted from interactive-mode.ts; talks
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
import { DaxnutsComponent } from "./components/daxnuts.ts";
import { getSelectListTheme, theme } from "./theme/theme.ts";

/** Parse the (optionally quoted) path argument of /export or /import. */
export function getPathCommandArgument(
  text: string,
  command: "/export" | "/import",
): string | undefined {
  if (text === command) {
    return undefined;
  }
  if (!text.startsWith(`${command} `)) {
    return undefined;
  }

  const argsString = text.slice(command.length + 1).trimStart();
  if (!argsString) {
    return undefined;
  }

  const firstChar = argsString[0];
  if (firstChar === '"' || firstChar === "'") {
    const closingQuoteIndex = argsString.indexOf(firstChar, 1);
    if (closingQuoteIndex < 0) {
      return undefined;
    }
    return argsString.slice(1, closingQuoteIndex);
  }

  const firstWhitespaceIndex = argsString.search(/\s/);
  if (firstWhitespaceIndex < 0) {
    return argsString;
  }
  return argsString.slice(0, firstWhitespaceIndex);
}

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

  async handleExportCommand(text: string): Promise<void> {
    const outputPath = getPathCommandArgument(text, "/export");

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

  async handleImportCommand(text: string): Promise<void> {
    const inputPath = getPathCommandArgument(text, "/import");
    if (!inputPath) {
      this.host.showError("usage: /import <path.jsonl>");
      return;
    }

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
        legend: () => ["enter save · esc close"],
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
    this.host.chat().addChild(new Spacer(1));
    this.host
      .chat()
      .addChild(new Text(theme.fg("dim", `session name set: ${sessionName ?? name}`), 1, 0));
    this.host.ui.requestRender();
  }

  handleSessionCommand(): void {
    const session = this.host.session();
    const stats = session.getSessionStats();
    const sessionName = this.host.sessionManager().getSessionName();
    const entries = this.host.sessionManager().getEntries();
    const cacheWaste = computeCacheWaste(entries, session.modelRuntime);

    // Cost/token totals per provider/model actually used (e.g. OpenRouter `auto`
    // resolves to a concrete responseModel). Usage without model attribution is
    // grouped separately so the breakdown reconciles with the session total.
    const usageBreakdown = getUsageCostBreakdown(entries);

    let info = `${theme.bold("session info")}\n\n`;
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

    this.host.chat().addChild(new Spacer(1));
    this.host.chat().addChild(new Text(info, 1, 0));
    this.host.ui.requestRender();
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

    this.host.chat().addChild(new Spacer(1));
    this.host
      .chat()
      .addChild(
        new Text(
          `${theme.fg("accent", "✓ debug log written")}\n${theme.fg("muted", debugLogPath)}`,
          1,
          1,
        ),
      );
    this.host.ui.requestRender();
  }

  handleArminSaysHi(): void {
    this.host.chat().addChild(new Spacer(1));
    this.host.chat().addChild(new ArminComponent(this.host.ui));
    this.host.ui.requestRender();
  }

  handleDaxnuts(): void {
    this.host.chat().addChild(new Spacer(1));
    this.host.chat().addChild(new DaxnutsComponent(this.host.ui));
    this.host.ui.requestRender();
  }

  checkDaxnutsEasterEgg(model: { provider: string; id: string }): void {
    if (model.provider === "opencode" && model.id.toLowerCase().includes("kimi-k2.5")) {
      this.handleDaxnuts();
    }
  }

  async handleBashCommand(command: string, excludeFromContext = false): Promise<void> {
    const session = this.host.session();
    const extensionRunner = session.extensionRunner;

    // Emit user_bash event to let extensions intercept
    const eventResult = await extensionRunner.emitUserBash({
      type: "user_bash",
      command,
      excludeFromContext,
      cwd: this.host.sessionManager().getCwd(),
    });

    // If extension returned a full result, use it directly
    if (eventResult?.result) {
      const result = eventResult.result;

      // Create UI component for display
      this.bashComponent = new BashExecutionComponent(command, this.host.ui, excludeFromContext);
      if (session.isStreaming) {
        this.host.mountPendingBash(this.bashComponent);
      } else {
        this.host.chat().addChild(this.bashComponent);
      }

      // Show output and complete
      if (result.output) {
        this.bashComponent.appendOutput(result.output);
      }
      this.bashComponent.setComplete(
        result.exitCode,
        result.cancelled,
        result.truncated
          ? ({ truncated: true, content: result.output } as TruncationResult)
          : undefined,
        result.fullOutputPath,
      );

      // Record the result in session
      session.recordBashResult(command, result, { excludeFromContext });
      this.bashComponent = undefined;
      this.host.ui.requestRender();
      return;
    }

    // Normal execution path (possibly with custom operations)
    const isDeferred = session.isStreaming;
    this.bashComponent = new BashExecutionComponent(command, this.host.ui, excludeFromContext);

    if (isDeferred) {
      // Show in pending area when agent is streaming
      this.host.mountPendingBash(this.bashComponent);
    } else {
      // Show in chat immediately when agent is idle
      this.host.chat().addChild(this.bashComponent);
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

      if (this.bashComponent) {
        this.bashComponent.setComplete(
          result.exitCode,
          result.cancelled,
          result.truncated
            ? ({ truncated: true, content: result.output } as TruncationResult)
            : undefined,
          result.fullOutputPath,
        );
      }
    } catch (error) {
      if (this.bashComponent) {
        this.bashComponent.setComplete(undefined, false);
      }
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
