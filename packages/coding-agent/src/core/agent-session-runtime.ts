import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { resolvePath } from "../utils/paths.ts";
import type { AgentSession } from "./agent-session.ts";
import type {
  AgentSessionRuntimeDiagnostic,
  AgentSessionServices,
} from "./agent-session-services.ts";
import type {
  ProjectTrustContext,
  ReplacedSessionContext,
  SessionShutdownEvent,
  SessionStartEvent,
} from "./extensions/index.ts";
import { emitSessionShutdownEvent } from "./extensions/runner.ts";
import type { CreateAgentSessionResult } from "./sdk.ts";
import { resolveEffectiveProfile, setActiveProfile } from "./profile.ts";
import { RuntimeLog } from "./runtime-log.ts";
import { assertSessionCwdExists } from "./session-cwd.ts";
import { getProfileSessionDir, SessionManager } from "./session-manager.ts";

/**
 * Result returned by runtime creation.
 *
 * The caller gets the created session, its cwd-bound services, and all
 * diagnostics collected during setup.
 */
export interface CreateAgentSessionRuntimeResult extends CreateAgentSessionResult {
  services: AgentSessionServices;
  diagnostics: AgentSessionRuntimeDiagnostic[];
}

/**
 * Creates a full runtime for a target cwd and session manager.
 *
 * The factory closes over process-global fixed inputs, recreates cwd-bound
 * services for the effective cwd, resolves session options against those
 * services, and finally creates the AgentSession.
 */
export type CreateAgentSessionRuntimeFactory = (options: {
  cwd: string;
  agentDir: string;
  sessionManager: SessionManager;
  runtimeGeneration?: number;
  sessionStartEvent?: SessionStartEvent;
  projectTrustContext?: ProjectTrustContext;
}) => Promise<CreateAgentSessionRuntimeResult>;

/**
 * Thrown when the session board imports a JSONL file path that does not exist.
 */
export class SessionImportFileNotFoundError extends Error {
  readonly filePath: string;

  constructor(filePath: string) {
    super(`File not found: ${filePath}`);
    this.name = "SessionImportFileNotFoundError";
    this.filePath = filePath;
  }
}

function sessionStartEvent(
  reason: SessionStartEvent["reason"],
  previousSessionFile: string | undefined,
): SessionStartEvent {
  return {
    type: "session_start",
    reason,
    ...(previousSessionFile === undefined ? {} : { previousSessionFile }),
  };
}

function extractUserMessageText(content: string | Array<{ type: string; text?: string }>): string {
  if (typeof content === "string") {
    return content;
  }

  return content
    .filter(
      (part): part is { type: "text"; text: string } =>
        part.type === "text" && typeof part.text === "string",
    )
    .map((part) => part.text)
    .join("");
}

/**
 * Owns the current AgentSession plus its cwd-bound services.
 *
 * Session replacement methods tear down the current runtime first, then create
 * and apply the next runtime. If creation fails, the error is propagated to the
 * caller. The caller is responsible for user-facing error handling.
 */
export class AgentSessionRuntime {
  readonly runtimeLog = new RuntimeLog();
  private rebindSession?: ((session: AgentSession) => Promise<void>) | undefined;
  private beforeSessionInvalidate?: (() => void) | undefined;
  private sessionValue: AgentSession;
  private servicesValue: AgentSessionServices;
  private readonly createRuntime: CreateAgentSessionRuntimeFactory;
  private diagnosticsValue: AgentSessionRuntimeDiagnostic[];
  private modelFallbackMessageValue?: string | undefined;
  private runtimeGenerationValue: number;
  private disposal?: Promise<void>;

  constructor(
    sessionValue: AgentSession,
    servicesValue: AgentSessionServices,
    createRuntime: CreateAgentSessionRuntimeFactory,
    diagnosticsValue: AgentSessionRuntimeDiagnostic[] = [],
    modelFallbackMessageValue?: string,
    runtimeGenerationValue = servicesValue.profileContext.runtimeGeneration,
  ) {
    this.sessionValue = sessionValue;
    this.servicesValue = servicesValue;
    this.createRuntime = createRuntime;
    this.diagnosticsValue = diagnosticsValue;
    this.modelFallbackMessageValue = modelFallbackMessageValue;
    this.runtimeGenerationValue = runtimeGenerationValue;
    this.bindProfileSwitch(this.sessionValue);
  }

  get services(): AgentSessionServices {
    return this.servicesValue;
  }

  get session(): AgentSession {
    return this.sessionValue;
  }

  get cwd(): string {
    return this.servicesValue.cwd;
  }

  get profileContext(): AgentSessionServices["profileContext"] {
    return this.servicesValue.profileContext;
  }

  get diagnostics(): readonly AgentSessionRuntimeDiagnostic[] {
    return this.diagnosticsValue;
  }

  get modelFallbackMessage(): string | undefined {
    return this.modelFallbackMessageValue;
  }

  setRebindSession(rebindSession?: (session: AgentSession) => Promise<void>): void {
    this.rebindSession = rebindSession;
  }

  /**
   * Set a synchronous callback that runs after `session_shutdown` handlers finish
   * but before the current session is invalidated.
   *
   * This is for host-owned UI teardown that must not yield to the event loop,
   * such as detaching extension-provided TUI components before the old extension
   * context becomes stale.
   */
  setBeforeSessionInvalidate(beforeSessionInvalidate?: () => void): void {
    this.beforeSessionInvalidate = beforeSessionInvalidate;
  }

  private async emitBeforeSwitch(
    reason: "new" | "resume",
    targetSessionFile?: string,
  ): Promise<{ cancelled: boolean }> {
    const runner = this.session.extensionRunner;
    if (!runner.hasHandlers("session_before_switch")) {
      return { cancelled: false };
    }

    const result = await runner.emit({
      type: "session_before_switch",
      reason,
      ...(targetSessionFile === undefined ? {} : { targetSessionFile }),
    });
    return { cancelled: result?.cancel === true };
  }

  private async emitBeforeFork(
    entryId: string,
    options: { position: "before" | "at" },
  ): Promise<{ cancelled: boolean }> {
    const runner = this.session.extensionRunner;
    if (!runner.hasHandlers("session_before_fork")) {
      return { cancelled: false };
    }

    const result = await runner.emit({
      type: "session_before_fork",
      entryId,
      ...options,
    });
    return { cancelled: result?.cancel === true };
  }

  private async teardownCurrent(
    reason: SessionShutdownEvent["reason"],
    targetSessionFile?: string,
  ): Promise<void> {
    // Settle any active response first so the aborted turn (including tool
    // results) is persisted to the outgoing session before it is replaced.
    await this.session.abort();
    await emitSessionShutdownEvent(this.session.extensionRunner, {
      type: "session_shutdown",
      reason,
      ...(targetSessionFile === undefined ? {} : { targetSessionFile }),
    });
    this.beforeSessionInvalidate?.();
    this.session.dispose();
  }

  private apply(result: CreateAgentSessionRuntimeResult): void {
    this.runtimeLog.clear();
    this.sessionValue = result.session;
    this.servicesValue = result.services;
    this.diagnosticsValue = result.diagnostics;
    this.modelFallbackMessageValue = result.modelFallbackMessage;
    this.runtimeGenerationValue = result.services.profileContext.runtimeGeneration;
    this.bindProfileSwitch(this.sessionValue);
  }

  private bindProfileSwitch(session: AgentSession): void {
    session.setProfileSwitchHandler(async (name) => await this.switchProfile(name));
  }

  private nextRuntimeGeneration(): number {
    this.runtimeGenerationValue += 1;
    return this.runtimeGenerationValue;
  }

  private async switchProfile(name: string): Promise<void> {
    const previousProfile = this.servicesValue.profileContext.profileName;
    setActiveProfile(this.servicesValue.agentDir, name);
    const targetProfile = resolveEffectiveProfile({
      cwd: this.cwd,
      agentDir: this.servicesValue.agentDir,
      projectTrusted: this.servicesValue.settingsManager.isProjectTrusted(),
    });
    if (targetProfile.name === previousProfile) {
      await this.session.reload();
      return;
    }

    const sessionDir = getProfileSessionDir(
      this.cwd,
      targetProfile.name,
      this.servicesValue.agentDir,
    );
    const sessionManager = SessionManager.continueRecent(this.cwd, sessionDir);
    const previousSessionFile = this.session.sessionFile;
    await this.teardownCurrent("resume", sessionManager.getSessionFile());
    this.apply(
      await this.createRuntime({
        cwd: this.cwd,
        agentDir: this.servicesValue.agentDir,
        sessionManager,
        runtimeGeneration: this.nextRuntimeGeneration(),
        sessionStartEvent: sessionStartEvent("resume", previousSessionFile),
      }),
    );
    await this.finishSessionReplacement();
  }

  private async finishSessionReplacement(
    withSession?: (ctx: ReplacedSessionContext) => Promise<void>,
  ): Promise<void> {
    if (this.rebindSession) {
      await this.rebindSession(this.session);
    }
    if (withSession) {
      await withSession(this.session.createReplacedSessionContext());
    }
  }

  async switchSession(
    sessionPath: string,
    options?: {
      cwdOverride?: string;
      withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
      projectTrustContextFactory?: (cwd: string) => ProjectTrustContext;
    },
  ): Promise<{ cancelled: boolean }> {
    const beforeResult = await this.emitBeforeSwitch("resume", sessionPath);
    if (beforeResult.cancelled) {
      return beforeResult;
    }

    const previousSessionFile = this.session.sessionFile;
    const sessionManager = SessionManager.open(sessionPath, undefined, options?.cwdOverride);
    assertSessionCwdExists(sessionManager, this.cwd);
    await this.teardownCurrent("resume", sessionManager.getSessionFile());
    this.apply(
      await this.createRuntime({
        cwd: sessionManager.getCwd(),
        agentDir: this.services.agentDir,
        sessionManager,
        runtimeGeneration: this.nextRuntimeGeneration(),
        sessionStartEvent: sessionStartEvent("resume", previousSessionFile),
        ...(options?.projectTrustContextFactory === undefined
          ? {}
          : { projectTrustContext: options.projectTrustContextFactory(sessionManager.getCwd()) }),
      }),
    );
    await this.finishSessionReplacement(options?.withSession);
    return { cancelled: false };
  }

  async changeDirectory(
    cwd: string,
    options?: {
      withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
      projectTrustContextFactory?: (cwd: string) => ProjectTrustContext;
    },
  ): Promise<void> {
    const targetCwd = resolvePath(cwd, this.cwd, { trim: true });
    if (!statSync(targetCwd).isDirectory()) {
      throw new Error(`Not a directory: ${targetCwd}`);
    }
    if (targetCwd === this.cwd) {
      await options?.withSession?.(this.session.createReplacedSessionContext());
      return;
    }

    const sessionManager = this.session.sessionManager;
    await this.teardownCurrent("reload");
    sessionManager.setRuntimeCwd(targetCwd);
    this.apply(
      await this.createRuntime({
        cwd: targetCwd,
        agentDir: this.services.agentDir,
        sessionManager,
        runtimeGeneration: this.nextRuntimeGeneration(),
        sessionStartEvent: sessionStartEvent("reload", undefined),
        ...(options?.projectTrustContextFactory === undefined
          ? {}
          : { projectTrustContext: options.projectTrustContextFactory(targetCwd) }),
      }),
    );
    await this.finishSessionReplacement(options?.withSession);
  }

  async newSession(options?: {
    parentSession?: string;
    setup?: (sessionManager: SessionManager) => Promise<void>;
    withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
  }): Promise<{ cancelled: boolean }> {
    const beforeResult = await this.emitBeforeSwitch("new");
    if (beforeResult.cancelled) {
      return beforeResult;
    }

    const previousSessionFile = this.session.sessionFile;
    const sessionDir = this.session.sessionManager.getSessionDir();
    const sessionManager = this.session.sessionManager.isPersisted()
      ? SessionManager.create(this.cwd, sessionDir)
      : SessionManager.inMemory(this.cwd);
    if (options?.parentSession) {
      sessionManager.newSession({ parentSession: options.parentSession });
    }

    await this.teardownCurrent("new", sessionManager.getSessionFile());
    this.apply(
      await this.createRuntime({
        cwd: this.cwd,
        agentDir: this.services.agentDir,
        sessionManager,
        runtimeGeneration: this.nextRuntimeGeneration(),
        sessionStartEvent: sessionStartEvent("new", previousSessionFile),
      }),
    );
    if (options?.setup) {
      await options.setup(this.session.sessionManager);
      this.session.agent.state.messages =
        this.session.sessionManager.buildSessionContext().messages;
    }
    await this.finishSessionReplacement(options?.withSession);
    return { cancelled: false };
  }

  async fork(
    entryId: string,
    options?: {
      position?: "before" | "at";
      withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
    },
  ): Promise<{ cancelled: boolean; selectedText?: string }> {
    const position = options?.position ?? "before";
    const beforeResult = await this.emitBeforeFork(entryId, { position });
    if (beforeResult.cancelled) {
      return { cancelled: true };
    }
    await this.session.checkpointBeforeFork(entryId);
    let targetLeafId: string | null;
    let selectedText: string | undefined;

    const selectedEntry = this.session.sessionManager.getEntry(entryId);
    if (!selectedEntry) {
      throw new Error("Invalid entry ID for forking");
    }

    if (position === "at") {
      targetLeafId = selectedEntry.id;
    } else {
      if (selectedEntry.type !== "message" || selectedEntry.message.role !== "user") {
        throw new Error("Invalid entry ID for forking");
      }
      targetLeafId = selectedEntry.parentId;
      selectedText = extractUserMessageText(selectedEntry.message.content);
    }

    const previousSessionFile = this.session.sessionFile;
    if (this.session.sessionManager.isPersisted()) {
      const currentSessionFile = this.session.sessionFile;
      if (!currentSessionFile) {
        throw new Error("Persisted session is missing a session file");
      }
      const sessionDir = this.session.sessionManager.getSessionDir();
      if (!targetLeafId) {
        const sessionManager = SessionManager.create(this.cwd, sessionDir);
        sessionManager.newSession({ parentSession: currentSessionFile });
        await this.teardownCurrent("fork", sessionManager.getSessionFile());
        this.apply(
          await this.createRuntime({
            cwd: this.cwd,
            agentDir: this.services.agentDir,
            sessionManager,
            runtimeGeneration: this.nextRuntimeGeneration(),
            sessionStartEvent: sessionStartEvent("fork", previousSessionFile),
          }),
        );
        await this.finishSessionReplacement(options?.withSession);
        return selectedText === undefined
          ? { cancelled: false }
          : { cancelled: false, selectedText };
      }

      if (!existsSync(currentSessionFile)) {
        throw new Error(
          "This session has not been saved yet. Wait for the first assistant response before cloning or forking it.",
        );
      }
      const sessionManager = SessionManager.open(currentSessionFile, sessionDir);
      const forkedSessionPath = sessionManager.createBranchedSession(targetLeafId);
      if (!forkedSessionPath) {
        throw new Error("Failed to create forked session");
      }
      await this.teardownCurrent("fork", sessionManager.getSessionFile());
      this.apply(
        await this.createRuntime({
          cwd: sessionManager.getCwd(),
          agentDir: this.services.agentDir,
          sessionManager,
          runtimeGeneration: this.nextRuntimeGeneration(),
          sessionStartEvent: sessionStartEvent("fork", previousSessionFile),
        }),
      );
      await this.finishSessionReplacement(options?.withSession);
      return selectedText === undefined ? { cancelled: false } : { cancelled: false, selectedText };
    }

    const sessionManager = this.session.sessionManager;
    if (!targetLeafId) {
      const parentSession = this.session.sessionFile;
      if (parentSession === undefined) {
        sessionManager.newSession();
      } else {
        sessionManager.newSession({ parentSession });
      }
    } else {
      sessionManager.createBranchedSession(targetLeafId);
    }
    await this.teardownCurrent("fork", sessionManager.getSessionFile());
    this.apply(
      await this.createRuntime({
        cwd: this.cwd,
        agentDir: this.services.agentDir,
        sessionManager,
        runtimeGeneration: this.nextRuntimeGeneration(),
        sessionStartEvent: sessionStartEvent("fork", previousSessionFile),
      }),
    );
    await this.finishSessionReplacement(options?.withSession);
    return selectedText === undefined ? { cancelled: false } : { cancelled: false, selectedText };
  }

  /**
   * Import a session JSONL file and switch runtime state to the imported session.
   *
   * @returns `{ cancelled: true }` when cancelled by `session_before_switch`, otherwise `{ cancelled: false }`.
   * @throws {SessionImportFileNotFoundError} When the input path does not exist.
   * @throws {MissingSessionCwdError} When the imported session cwd cannot be resolved and no override is provided.
   */
  async importFromJsonl(inputPath: string, cwdOverride?: string): Promise<{ cancelled: boolean }> {
    const resolvedPath = resolvePath(inputPath);
    if (!existsSync(resolvedPath)) {
      throw new SessionImportFileNotFoundError(resolvedPath);
    }

    const sessionDir = this.session.sessionManager.getSessionDir();
    if (!existsSync(sessionDir)) {
      mkdirSync(sessionDir, { recursive: true });
    }

    const destinationPath = join(sessionDir, basename(resolvedPath));
    const beforeResult = await this.emitBeforeSwitch("resume", destinationPath);
    if (beforeResult.cancelled) {
      return beforeResult;
    }

    const previousSessionFile = this.session.sessionFile;
    if (resolve(destinationPath) !== resolvedPath) {
      copyFileSync(resolvedPath, destinationPath);
    }

    const sessionManager = SessionManager.open(destinationPath, sessionDir, cwdOverride);
    assertSessionCwdExists(sessionManager, this.cwd);
    await this.teardownCurrent("resume", sessionManager.getSessionFile());
    this.apply(
      await this.createRuntime({
        cwd: sessionManager.getCwd(),
        agentDir: this.services.agentDir,
        sessionManager,
        runtimeGeneration: this.nextRuntimeGeneration(),
        sessionStartEvent: sessionStartEvent("resume", previousSessionFile),
      }),
    );
    await this.finishSessionReplacement();
    return { cancelled: false };
  }

  async dispose(): Promise<void> {
    this.disposal ??= this.disposeCurrent();
    await this.disposal;
  }

  private async disposeCurrent(): Promise<void> {
    await emitSessionShutdownEvent(this.session.extensionRunner, {
      type: "session_shutdown",
      reason: "quit",
    });
    this.beforeSessionInvalidate?.();
    this.session.dispose();
  }
}

/**
 * Create the initial runtime from a runtime factory and initial session target.
 *
 * The same factory is stored on the returned AgentSessionRuntime and reused for
 * later /new, /resume, /fork, and import flows.
 */
export async function createAgentSessionRuntime(
  createRuntime: CreateAgentSessionRuntimeFactory,
  options: {
    cwd: string;
    agentDir: string;
    sessionManager: SessionManager;
    runtimeGeneration?: number;
    sessionStartEvent?: SessionStartEvent;
  },
): Promise<AgentSessionRuntime> {
  assertSessionCwdExists(options.sessionManager, options.cwd);
  const result = await createRuntime({
    ...options,
    runtimeGeneration: options.runtimeGeneration ?? 0,
  });
  return new AgentSessionRuntime(
    result.session,
    result.services,
    createRuntime,
    result.diagnostics,
    result.modelFallbackMessage,
    options.runtimeGeneration ?? result.services.profileContext.runtimeGeneration,
  );
}

export {
  type AgentSessionRuntimeDiagnostic,
  type AgentSessionServices,
  type CreateAgentSessionFromServicesOptions,
  type CreateAgentSessionServicesOptions,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "./agent-session-services.ts";
