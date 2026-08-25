import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import type { Api, Model } from "@synthryn/sypi-ai";
import { getAgentDir } from "../config.ts";
import { resolvePath } from "../utils/paths.ts";
import type { SessionStartEvent, ToolDefinition } from "./extensions/index.ts";
import type { ProviderAuthHost } from "./extensions/types.ts";
import type { CheckpointLifecycleHost } from "./checkpoint-lifecycle.ts";
import type { SubagentToolAdapter } from "./tools/subagent.ts";
import { ModelRuntime } from "./model-runtime.ts";
import { createProfileContext, type ProfileContext } from "./profile-context.ts";
import { legacyAuthPaths, profileAuthPaths } from "./profile-auth.ts";
import { resolveEffectiveProfile } from "./profile.ts";
import {
  DefaultResourceLoader,
  type DefaultResourceLoaderOptions,
  type ResourceLoader,
  type ResourceLoaderReloadOptions,
} from "./resource-loader.ts";
import {
  type CreateAgentSessionOptions,
  type CreateAgentSessionResult,
  createAgentSession,
} from "./sdk.ts";
import type { SessionManager } from "./session-manager.ts";
import { SettingsManager } from "./settings-manager.ts";

/**
 * Non-fatal issues collected while creating services or sessions.
 *
 * Runtime creation returns diagnostics to the caller instead of printing or
 * exiting. The app layer decides whether warnings should be shown and whether
 * errors should abort startup.
 */
export interface AgentSessionRuntimeDiagnostic {
  type: "info" | "warning" | "error";
  message: string;
}

/**
 * Inputs for creating cwd-bound runtime services.
 *
 * These services are recreated whenever the effective session cwd changes.
 * CLI-provided resource paths should be resolved to absolute paths before they
 * reach this function, so later cwd switches do not reinterpret them.
 */
export interface CreateAgentSessionServicesOptions {
  cwd: string;
  agentDir?: string;
  settingsManager?: SettingsManager;
  modelRuntime?: ModelRuntime;
  runtimeGeneration?: number;
  /** Explicit credential file for a caller-owned runtime. */
  authPath?: string;
  /** Explicit model configuration file for a caller-owned runtime. Null keeps models in memory. */
  modelsPath?: string | null;
  /** Use pre-profile global auth paths while an explicit migration is in progress. */
  useLegacyAuthPaths?: boolean;
  /** Use the pre-profile global session directory while an explicit migration is in progress. */
  useLegacySessionPaths?: boolean;
  extensionFlagValues?: Map<string, boolean | string>;
  resourceLoaderOptions?: Omit<
    DefaultResourceLoaderOptions,
    "cwd" | "agentDir" | "settingsManager"
  >;
  resourceLoaderReloadOptions?: ResourceLoaderReloadOptions;
}

/**
 * Inputs for creating an AgentSession from already-created services.
 *
 * Use this after services exist and any cwd-bound model/tool/session options
 * have been resolved against those services.
 */
export interface CreateAgentSessionFromServicesOptions {
  services: AgentSessionServices;
  sessionManager: SessionManager;
  sessionStartEvent?: SessionStartEvent;
  model?: Model<Api>;
  thinkingLevel?: ThinkingLevel;
  tools?: string[];
  excludeTools?: CreateAgentSessionOptions["excludeTools"];
  noTools?: CreateAgentSessionOptions["noTools"];
  customTools?: ToolDefinition[];
  /** Host-owned provider authentication exposed to optional packages without credentials. */
  providerAuth?: ProviderAuthHost;
  checkpointHost?: CheckpointLifecycleHost;
  /** Package-owned `agent` executor, including the extension-free CLI path. */
  subagentToolAdapter?: SubagentToolAdapter;
  /** Host-owned telemetry capture, gated by the live analytics consent setting. */
  telemetry?: CreateAgentSessionOptions["telemetry"];
  /** Use the pre-profile global session directory while an explicit migration is in progress. */
  useLegacySessionPaths?: boolean;
}

/**
 * Coherent cwd-bound runtime services for one effective session cwd.
 *
 * This is infrastructure only. The AgentSession itself is created separately so
 * session options can be resolved against these services first.
 */
export interface AgentSessionServices {
  cwd: string;
  agentDir: string;
  readonly profileContext: ProfileContext;
  modelRuntime: ModelRuntime;
  settingsManager: SettingsManager;
  resourceLoader: ResourceLoader;
  diagnostics: AgentSessionRuntimeDiagnostic[];
}

function applyExtensionFlagValues(
  resourceLoader: ResourceLoader,
  extensionFlagValues: Map<string, boolean | string> | undefined,
): AgentSessionRuntimeDiagnostic[] {
  if (!extensionFlagValues) {
    return [];
  }

  const diagnostics: AgentSessionRuntimeDiagnostic[] = [];
  const extensionsResult = resourceLoader.getExtensions();
  const registeredFlags = new Map<string, { type: "boolean" | "string" }>();
  for (const extension of extensionsResult.extensions) {
    for (const [name, flag] of extension.flags) {
      registeredFlags.set(name, { type: flag.type });
    }
  }

  const unknownFlags: string[] = [];
  for (const [name, value] of extensionFlagValues) {
    const flag = registeredFlags.get(name);
    if (!flag) {
      unknownFlags.push(name);
      continue;
    }
    if (flag.type === "boolean") {
      extensionsResult.runtime.flagValues.set(name, true);
      continue;
    }
    if (typeof value === "string") {
      extensionsResult.runtime.flagValues.set(name, value);
      continue;
    }
    diagnostics.push({
      type: "error",
      message: `Extension flag "--${name}" requires a value`,
    });
  }

  if (unknownFlags.length > 0) {
    diagnostics.push({
      type: "error",
      message: `Unknown option${unknownFlags.length === 1 ? "" : "s"}: ${unknownFlags.map((name) => `--${name}`).join(", ")}`,
    });
  }

  return diagnostics;
}

/**
 * Create cwd-bound runtime services.
 *
 * Returns services plus diagnostics. It does not create an AgentSession.
 */
export async function createAgentSessionServices(
  options: CreateAgentSessionServicesOptions,
): Promise<AgentSessionServices> {
  const cwd = resolvePath(options.cwd);
  const agentDir = options.agentDir ? resolvePath(options.agentDir) : getAgentDir();
  const settingsManager = options.settingsManager ?? SettingsManager.create(cwd, agentDir);
  const effectiveProfile = resolveEffectiveProfile({
    cwd,
    agentDir,
    projectTrusted: settingsManager.isProjectTrusted(),
  });
  const defaultAuthPaths = options.useLegacyAuthPaths
    ? legacyAuthPaths(agentDir)
    : profileAuthPaths(agentDir, effectiveProfile.name);
  const modelRuntime =
    options.modelRuntime ??
    (await ModelRuntime.create({
      authPath: options.authPath ?? defaultAuthPaths.authPath,
      modelsPath:
        options.modelsPath === undefined ? defaultAuthPaths.modelsPath : options.modelsPath,
    }));
  const profileContext = createProfileContext({
    cwd,
    agentDir,
    projectTrusted: settingsManager.isProjectTrusted(),
    runtimeGeneration: options.runtimeGeneration ?? 0,
  });
  const resourceLoader = new DefaultResourceLoader({
    ...options.resourceLoaderOptions,
    cwd,
    agentDir,
    settingsManager,
  });
  await resourceLoader.reload(options.resourceLoaderReloadOptions);

  const diagnostics: AgentSessionRuntimeDiagnostic[] = [];
  const extensionsResult = resourceLoader.getExtensions();
  for (const { name, config, extensionPath } of extensionsResult.runtime
    .pendingProviderRegistrations) {
    try {
      modelRuntime.registerProvider(name, config);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      diagnostics.push({
        type: "error",
        message: `Extension "${extensionPath}" error: ${message}`,
      });
    }
  }
  extensionsResult.runtime.pendingProviderRegistrations = [];
  for (const { provider, extensionPath } of extensionsResult.runtime
    .pendingNativeProviderRegistrations) {
    try {
      modelRuntime.registerNativeProvider(provider);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      diagnostics.push({
        type: "error",
        message: `Extension "${extensionPath}" error: ${message}`,
      });
    }
  }
  extensionsResult.runtime.pendingNativeProviderRegistrations = [];
  await modelRuntime.refresh({ allowNetwork: false });
  diagnostics.push(...applyExtensionFlagValues(resourceLoader, options.extensionFlagValues));

  return {
    cwd,
    agentDir,
    profileContext,
    modelRuntime,
    settingsManager,
    resourceLoader,
    diagnostics,
  };
}

/**
 * Create an AgentSession from previously created services.
 *
 * This keeps session creation separate from service creation so callers can
 * resolve model, thinking, tools, and other session inputs against the target
 * cwd before constructing the session.
 */
export async function createAgentSessionFromServices(
  options: CreateAgentSessionFromServicesOptions,
): Promise<CreateAgentSessionResult> {
  return createAgentSession({
    cwd: options.services.cwd,
    agentDir: options.services.agentDir,
    modelRuntime: options.services.modelRuntime,
    settingsManager: options.services.settingsManager,
    resourceLoader: options.services.resourceLoader,
    sessionManager: options.sessionManager,
    profileContext: options.services.profileContext,
    ...(options.useLegacySessionPaths === undefined
      ? {}
      : { useLegacySessionPaths: options.useLegacySessionPaths }),
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.thinkingLevel === undefined ? {} : { thinkingLevel: options.thinkingLevel }),
    ...(options.tools === undefined ? {} : { tools: options.tools }),
    ...(options.excludeTools === undefined ? {} : { excludeTools: options.excludeTools }),
    ...(options.noTools === undefined ? {} : { noTools: options.noTools }),
    ...(options.customTools === undefined ? {} : { customTools: options.customTools }),
    ...(options.providerAuth === undefined ? {} : { providerAuth: options.providerAuth }),
    ...(options.checkpointHost === undefined ? {} : { checkpointHost: options.checkpointHost }),
    ...(options.subagentToolAdapter === undefined
      ? {}
      : { subagentToolAdapter: options.subagentToolAdapter }),
    ...(options.sessionStartEvent === undefined
      ? {}
      : { sessionStartEvent: options.sessionStartEvent }),
    ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
  });
}
