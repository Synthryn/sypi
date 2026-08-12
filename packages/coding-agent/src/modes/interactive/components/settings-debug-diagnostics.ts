import { accessSync, constants, existsSync, statSync } from "node:fs";
import type { DebugRuntimeHost } from "./settings-debug-runtime.ts";
import type { DebugSnapshotRow, DebugSnapshotSection } from "./settings-debug.ts";
import { readProfileState, readProjectProfileName } from "../../../core/profile.ts";

type ConfigDocument = object;

interface ConfigValue {
  readonly value: unknown;
  readonly source: string;
  readonly path: string;
}

function compactDiagnostic(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim() || "empty";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPath(document: unknown, path: readonly string[]): ConfigValue | undefined {
  let current: unknown = document;
  for (const key of path) {
    if (!isRecord(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return {
    value: current,
    source: "",
    path: path.join("."),
  };
}

function settingValue(
  globalSettings: ConfigDocument,
  projectSettings: ConfigDocument,
  projectTrusted: boolean,
  path: readonly string[],
  defaultValue: unknown,
): ConfigValue {
  const project = projectTrusted ? readPath(projectSettings, path) : undefined;
  if (project !== undefined) {
    return { ...project, source: "project settings" };
  }
  const global = readPath(globalSettings, path);
  if (global !== undefined) {
    return { ...global, source: "global settings" };
  }
  return {
    value: defaultValue,
    source: "built-in default",
    path: path.join("."),
  };
}

function profileValue(
  profile: ConfigDocument,
  path: readonly string[],
  defaultValue: unknown,
): ConfigValue {
  const value = readPath(profile, path);
  return value === undefined
    ? { value: defaultValue, source: "built-in default", path: path.join(".") }
    : { ...value, source: "active profile", path: path.join(".") };
}

function displayValue(value: unknown): string {
  if (value === undefined) return "unset";
  if (value === null) return "null";
  if (typeof value === "string") {
    const compact = compactDiagnostic(value);
    return compact === "" ? "empty" : compact.slice(0, 160);
  }
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return `${value.length} entries`;
  return "configured";
}

function sourceDetail(value: ConfigValue, suffix?: string): string {
  const detail = `won from ${value.source} · ${value.path}`;
  return suffix === undefined ? detail : `${detail} · ${suffix}`;
}

function healthRow(
  label: string,
  value: "fail" | "pass" | "warn",
  detail: string,
): DebugSnapshotRow {
  return { label, value, detail };
}

function directoryHealth(path: string): "fail" | "pass" | "warn" {
  try {
    if (!existsSync(path)) return "warn";
    if (!statSync(path).isDirectory()) return "fail";
    accessSync(path, constants.R_OK | constants.W_OK);
    return "pass";
  } catch {
    return "fail";
  }
}

/** Run synchronous checks that identify common setup and runtime blockers. */
export function debugHealthRows(host: DebugRuntimeHost): readonly DebugSnapshotRow[] {
  const rows: DebugSnapshotRow[] = [];
  const agentDir = host.runtimeHost.services.agentDir;
  const agentDirectoryStatus = directoryHealth(agentDir);
  rows.push(
    healthRow(
      "state directory",
      agentDirectoryStatus,
      agentDirectoryStatus === "pass"
        ? "readable and writable"
        : agentDirectoryStatus === "warn"
          ? "not created yet; retry after the first state write"
          : "missing, not a directory, or not writable; repair the SyPi state path",
    ),
  );

  const settingsErrors = host.settingsManager.getSettingsErrors();
  rows.push(
    healthRow(
      "settings load",
      settingsErrors.length === 0 ? "pass" : "fail",
      settingsErrors.length === 0
        ? "global and trusted project settings loaded"
        : settingsErrors
            .map(({ scope, error }) => `${scope}: ${compactDiagnostic(error.message)}`)
            .join(" · "),
    ),
  );

  const projectTrusted = host.settingsManager.isProjectTrusted();
  rows.push(
    healthRow(
      "project trust",
      projectTrusted ? "pass" : "warn",
      projectTrusted
        ? "trusted project settings and resources are active"
        : "project settings and resources are gated until this project is trusted",
    ),
  );

  const model = host.session.model;
  const modelRuntime = host.runtimeHost.services.modelRuntime;
  if (model === undefined) {
    rows.push(healthRow("model selection", "fail", "select an authenticated model before sending"));
  } else {
    const authenticated = modelRuntime.hasConfiguredAuth(model.provider);
    rows.push(
      healthRow(
        "model authentication",
        authenticated ? "pass" : "fail",
        authenticated
          ? `${model.provider} credentials are available${modelRuntime.isUsingOAuth(model.provider) ? " through OAuth" : ""}`
          : `authenticate ${model.provider} before sending; run /login ${model.provider}`,
      ),
    );
  }

  const modelError = modelRuntime.getError();
  const availableModels = modelRuntime.getAvailableSnapshot();
  rows.push(
    healthRow(
      "model catalog",
      modelError === undefined ? (availableModels.length > 0 ? "pass" : "warn") : "fail",
      modelError === undefined
        ? `${availableModels.length} authenticated model${availableModels.length === 1 ? "" : "s"} available`
        : `model runtime reported an error: ${compactDiagnostic(modelError)}`,
    ),
  );

  const sessionFile = host.session.sessionFile;
  rows.push(
    healthRow(
      "session persistence",
      sessionFile === undefined ? "warn" : "pass",
      sessionFile === undefined
        ? "session is ephemeral; choose a session path when recovery matters"
        : "session file is enabled",
    ),
  );

  const extensions = host.runtimeHost.services.resourceLoader.getExtensions();
  const runtimeDiagnosticCount = host.runtimeHost.diagnostics.length + extensions.errors.length;
  rows.push(
    healthRow(
      "startup resources",
      runtimeDiagnosticCount === 0 ? "pass" : "warn",
      runtimeDiagnosticCount === 0
        ? "runtime, extensions, and resources started without diagnostics"
        : `${runtimeDiagnosticCount} startup diagnostic${runtimeDiagnosticCount === 1 ? "" : "s"}; inspect startup diagnostics`,
    ),
  );

  const terminalReady = process.stdin.isTTY && process.stdout.isTTY;
  rows.push(
    healthRow(
      "interactive terminal",
      terminalReady ? "pass" : "warn",
      terminalReady
        ? "stdin and stdout are attached to a TTY"
        : "stdin or stdout is not a TTY; interactive rendering may be limited",
    ),
  );

  const activeTools = host.session.getActiveToolNames();
  rows.push(
    healthRow(
      "tool runtime",
      activeTools.length > 0 ? "pass" : "warn",
      activeTools.length > 0
        ? `${activeTools.length} active tool${activeTools.length === 1 ? "" : "s"}`
        : "no tools are active; check the profile tool allowlist",
    ),
  );

  return rows;
}

function profileSelectionSource(host: DebugRuntimeHost): string {
  const profileOptions = {
    cwd: host.runtimeHost.profileContext.cwd,
    agentDir: host.runtimeHost.services.agentDir,
    projectTrusted: host.settingsManager.isProjectTrusted(),
  } as const;
  if (readProjectProfileName(profileOptions) !== undefined) return "trusted project pin";
  if (readProfileState(profileOptions.agentDir).activeProfile !== undefined) {
    return "global profile state";
  }
  return "built-in profile default";
}

/** Explain the winning source for the values most likely to affect a turn. */
export function debugProvenanceSections(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const globalSettings = host.settingsManager.getGlobalSettings();
  const projectSettings = host.settingsManager.getProjectSettings();
  const projectTrusted = host.settingsManager.isProjectTrusted();
  const profile = host.runtimeHost.profileContext.effectiveProfile;
  const profileName = host.runtimeHost.profileContext.profileName;
  const model = host.session.model;
  const defaultProvider = settingValue(
    globalSettings,
    projectSettings,
    projectTrusted,
    ["defaultProvider"],
    undefined,
  );
  const defaultModel = settingValue(
    globalSettings,
    projectSettings,
    projectTrusted,
    ["defaultModel"],
    undefined,
  );
  const profileModel = profileValue(profile, ["model"], undefined);
  const defaultModelReference =
    typeof defaultProvider.value === "string" && typeof defaultModel.value === "string"
      ? `${defaultProvider.value}/${defaultModel.value}`
      : displayValue(defaultModel.value);
  const profileTheme = profileValue(profile, ["theme"], undefined);
  const settingsTheme = settingValue(
    globalSettings,
    projectSettings,
    projectTrusted,
    ["theme"],
    undefined,
  );
  const theme = profileTheme.value === undefined ? settingsTheme : profileTheme;
  const debugEnvironmentValue = process.env["SYPI_DEBUG"]?.trim().toLowerCase();
  const debugFromEnvironment = ["1", "true", "yes", "on"].includes(debugEnvironmentValue ?? "");
  const debugSetting = settingValue(
    globalSettings,
    projectSettings,
    projectTrusted,
    ["debug"],
    false,
  );
  const motionEnvironmentOverride =
    (process.env["NO_MOTION"]?.trim().length ?? 0) > 0 ||
    (process.env["SYPI_MOTION"]?.trim().length ?? 0) > 0;
  const motionSetting = settingValue(
    globalSettings,
    projectSettings,
    projectTrusted,
    ["ui", "motion"],
    "full",
  );
  const transport = settingValue(
    globalSettings,
    projectSettings,
    projectTrusted,
    ["transport"],
    "auto",
  );
  const compaction = settingValue(
    globalSettings,
    projectSettings,
    projectTrusted,
    ["compaction"],
    undefined,
  );
  const retry = settingValue(globalSettings, projectSettings, projectTrusted, ["retry"], undefined);
  const compactionSettings = host.settingsManager.getCompactionSettings();
  const retrySettings = host.settingsManager.getRetrySettings();
  const tools = profileValue(profile, ["tools"], undefined);
  const profileSource = profileSelectionSource(host);
  const settingsRows: DebugSnapshotRow[] = [
    {
      label: "settings precedence",
      value: projectTrusted ? "project > global > built-in" : "global > built-in",
      detail: projectTrusted
        ? "trusted project values override global values; absent values use built-in defaults"
        : "project scope is disabled until trust is granted",
    },
    {
      label: "active profile",
      value: profileName,
      detail: `won from ${profileSource}`,
    },
    {
      label: "profile model",
      value: displayValue(profileModel.value),
      detail: sourceDetail(profileModel, "provider/model selection"),
    },
    {
      label: "default model",
      value: defaultModelReference,
      detail: `provider ${defaultProvider.source} · model ${defaultModel.source}`,
    },
    {
      label: "session model",
      value: model === undefined ? "unset" : `${model.provider}/${model.id}`,
      detail:
        model === undefined
          ? `falls back to ${defaultModelReference}`
          : "won from the current session selection",
    },
    {
      label: "thinking level",
      value: host.session.thinkingLevel,
      detail:
        typeof profile["effort"] === "string"
          ? "won from the current session; profile effort is the startup fallback"
          : "won from the current session; built-in or settings default is the fallback",
    },
    {
      label: "theme",
      value: displayValue(theme.value),
      detail: sourceDetail(theme),
    },
    {
      label: "debug mode",
      value: String(host.settingsManager.getDebugEnabled()),
      detail: debugFromEnvironment
        ? "won from environment · SYPI_DEBUG"
        : sourceDetail(debugSetting),
    },
    {
      label: "motion",
      value: host.settingsManager.getMotionLevel(process.env),
      detail: motionEnvironmentOverride
        ? "won from environment · NO_MOTION or SYPI_MOTION"
        : sourceDetail(motionSetting),
    },
    {
      label: "transport",
      value: displayValue(transport.value),
      detail: sourceDetail(transport),
    },
    {
      label: "compaction",
      value: `${compactionSettings.enabled ? "on" : "off"} · reserve ${compactionSettings.reserveTokens} · keep ${compactionSettings.keepRecentTokens}`,
      detail: sourceDetail(compaction),
    },
    {
      label: "retry",
      value: `${retrySettings.enabled ? "on" : "off"} · max ${retrySettings.maxRetries} · base ${retrySettings.baseDelayMs} ms`,
      detail: sourceDetail(retry),
    },
    {
      label: "active tools",
      value: String(host.session.getActiveToolNames().length),
      detail:
        Array.isArray(tools.value) && tools.value.length > 0
          ? "profile tool allowlist is active"
          : "won from the session runtime and built-in tool set",
    },
    {
      label: "project trust",
      value: projectTrusted ? "trusted" : "untrusted",
      detail: "won from the project trust decision; this gate controls project overrides",
    },
    {
      label: "session storage",
      value: host.session.sessionFile === undefined ? "ephemeral" : "persistent",
      detail: "won from the current session runtime and launch options",
    },
  ];

  return [{ title: "effective configuration", rows: settingsRows }];
}

function traceTime(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return "--:--:--.---";
  return new Date(timestamp).toISOString().slice(11, 23);
}

function traceDuration(durationMs: number | undefined): string {
  return durationMs === undefined ? "" : ` · ${durationMs.toFixed(2)} ms`;
}

/** Convert the session's bounded metadata trace into searchable debug rows. */
export function debugTraceRows(host: DebugRuntimeHost): readonly DebugSnapshotRow[] {
  const entries = host.session.getDebugTrace();
  if (entries.length === 0) {
    return [
      {
        label: "status",
        value: "none",
        detail: "no agent turn has been recorded in this session",
      },
    ];
  }
  return entries.map((entry) => ({
    label: `${traceTime(entry.timestamp)} · ${entry.label}`,
    value: `${entry.status}${traceDuration(entry.durationMs)}`,
    ...(entry.detail === undefined ? {} : { detail: entry.detail }),
  }));
}
