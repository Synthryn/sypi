import { setOutputLimits } from "./artifacts/output-limits.ts";
import { setDefaultRetentionDays } from "./artifacts/retention.ts";
import {
  configureToolSurface,
  TODO_USAGES,
  WITHHOLDABLE_TOOLS,
  type TodoUsage,
} from "./agent/session-tool-definitions.ts";
import { configureLoopGuard } from "./agent/loop-guard.ts";
import { configureRecover } from "./agent/recover.ts";
import { configureTodoReminders } from "./agent/settle.ts";
import { setSubscriptionAutoWait } from "./service/subscription-pause.ts";
import type { JobLimits } from "./commands/jobs.ts";
import { setToolDescriptionOverrides } from "./context/tool-descriptions.ts";
import { configureBasePrompt } from "./context/system-sections.ts";
import {
  configurePromptAdditions,
  MAX_APPENDED_INSTRUCTIONS,
  PERSONALITIES,
  type Personality,
} from "./context/prompt-additions.ts";
import {
  passableVariableNames,
  setCommandEnvironmentPass,
  setCommandSafety,
  setCommandTimeoutMax,
} from "./sessions/command-policy.ts";
import { setParallelReads } from "./agent/file-tool-execute.ts";
import {
  setToolApproval,
  TOOL_APPROVAL_MODES,
  type ToolApprovalMode,
} from "./agent/tool-approval.ts";
import { setGlobLimits } from "./tools/glob.ts";
import { setListMaxEntries } from "./tools/directory-tree.ts";
import { checkNetworkProxySetting } from "./network-proxy.ts";
import {
  setSandbox,
  systemHost,
  type SandboxMode,
  type SandboxNetwork,
} from "./commands/sandbox.ts";
import { setCommandWrap } from "./commands/command-wrap.ts";
import { setMaxLineChars } from "./tools/line-cap.ts";
import type { RuntimeCommandLimits } from "./sessions/command-execution.ts";
import { setMaxFileReadBytes } from "./tools/file-read.ts";
import { PDF_PAGE_IMAGES, setPdfOptions, type PdfPageImages } from "./tools/pdf/read.ts";
import { setImageMaxBytes } from "./tools/image-types.ts";
import { configureBackgroundModel } from "./plugins/background-model.ts";
import { setCommandEnvSettings } from "./commands/command-env.ts";
import { setWaitSeconds, waitSeconds } from "./tools/wait.ts";
import { setStartChildParallel } from "./profiles/child-work.ts";
import { setDeniedPaths } from "./tools/denied-paths.ts";
import { ENV_FILES_MODES, setEnvFilesMode, type EnvFilesMode } from "./tools/env-files.ts";
import { setPluginSandbox } from "./plugins/sandbox-placement.ts";
import { setListedSkillFolders } from "./skills/skill-list.ts";
import { setDefaultSearchExcludes, setSearchDefaults } from "./tools/workspace-search.ts";

/** Limits and tool-surface choices the launcher passes as one JSON argument; every field is optional. */
export interface RuntimeTuning {
  readonly outputInlineBytes?: number;
  readonly outputInlineLines?: number;
  readonly outputMaxBytes?: number;
  readonly commandTimeoutSeconds?: number;
  /** Seconds without output after which a foreground command is stopped; 0 is off. */
  readonly commandIdleSeconds?: number;
  /** Program and arguments placed in front of every agent command (personal settings only). */
  readonly commandPrefix?: readonly string[];
  readonly commandEnvPass?: readonly string[];
  readonly commandDeny?: readonly string[];
  readonly commandAsk?: readonly string[];
  readonly commandSplitAnd?: boolean;
  readonly commandNonInteractive?: boolean;
  readonly commandDirenv?: boolean;
  readonly sandboxMode?: SandboxMode;
  readonly sandboxNetwork?: SandboxNetwork;
  readonly sandboxHiddenFolders?: readonly string[];
  readonly sandboxGitOverSsh?: boolean;
  readonly pluginSandbox?: boolean;
  readonly gitGuard?: boolean;
  readonly gitGuardAllow?: readonly string[];
  readonly gitGuardDeny?: readonly string[];
  readonly backgroundCommands?: boolean;
  readonly maxRunningJobs?: number;
  readonly jobOutputBytes?: number;
  readonly jobDeadlineMinutes?: number;
  readonly stopJobsWithRun?: boolean;
  readonly autoDeliverJobs?: boolean;
  readonly autoBackgroundSeconds?: number;
  readonly jobWatchMaxLines?: number;
  readonly jobWatchIntervalSeconds?: number;
  readonly waitDefaultSeconds?: number;
  /** `subagents.parallel` at start; a client that publishes its policy replaces it. */
  readonly childParallel?: number;
  readonly waitMaxSeconds?: number;
  readonly readMaxBytes?: number;
  readonly searchExcludes?: readonly string[];
  /** Workspace skill folders the person ticked, besides `.agents/skills`. */
  readonly skillFolders?: readonly string[];
  readonly deniedPaths?: readonly string[];
  readonly envFiles?: EnvFilesMode;
  readonly toolApproval?: readonly string[];
  readonly withholdTools?: readonly string[];
  /** When not empty, the only withholdable tools offered; the rest are withheld. */
  readonly allowTools?: readonly string[];
  readonly appendInstructions?: string;
  /** `builtin`, `off` or a markdown file path replacing the built-in base prompt. */
  readonly basePrompt?: string;
  readonly personality?: Personality;
  readonly personalityText?: string;
  /** Invites ```svg figures in the instructions; set only while SVG figures are drawn. */
  readonly inviteSvg?: boolean;
  readonly toolIntent?: boolean;
  readonly toolDescriptions?: Readonly<Record<string, string>>;
  readonly originalRetentionDays?: number;
  readonly loopGuard?: boolean;
  readonly loopGuardReasoning?: boolean;
  readonly toolLoopGuard?: boolean;
  readonly toolLoopThreshold?: number;
  readonly toolLoopExempt?: readonly string[];
  readonly streamAbortRetries?: number;
  readonly autoRecover?: boolean;
  readonly subscriptionAutoWait?: boolean;
  readonly todoReminders?: boolean;
  readonly todoRemindersMax?: number;
  readonly todoUsage?: TodoUsage;
  readonly parallelReads?: boolean;
  readonly commandTimeoutMax?: number;
  readonly listMaxEntries?: number;
  readonly imageMaxBytes?: number;
  readonly pdfPageImages?: PdfPageImages;
  readonly pdfMaxImagePages?: number;
  readonly pdfImageScale?: number;
  readonly searchRegex?: boolean;
  readonly searchGitignore?: boolean;
  readonly globMaxResults?: number;
  readonly globTimeoutSeconds?: number;
  readonly maxLineChars?: number;
  readonly backgroundModelTokens?: number;
  readonly backgroundModelSeconds?: number;
  /** `network.proxy`: "" reads the proxy variables, "off" never proxies, else a proxy URL. */
  readonly networkProxy?: string;
  /** The providers file to read at start; absent when `providers.customFile` is off. */
  readonly providersFile?: string;
}

const INTEGER_RANGES = {
  outputInlineBytes: [4096, 1024 * 1024],
  outputInlineLines: [10, 100_000],
  outputMaxBytes: [64 * 1024, 64 * 1024 * 1024],
  commandTimeoutSeconds: [1, 300],
  commandIdleSeconds: [0, 300],
  maxRunningJobs: [1, 64],
  jobOutputBytes: [4096, 8 * 1024 * 1024],
  jobDeadlineMinutes: [1, 1440],
  autoBackgroundSeconds: [0, 3600],
  jobWatchMaxLines: [1, 200],
  jobWatchIntervalSeconds: [1, 300],
  waitDefaultSeconds: [1, 3600],
  childParallel: [1, 16],
  waitMaxSeconds: [10, 3600],
  readMaxBytes: [4096, 256 * 1024],
  originalRetentionDays: [1, 365],
  toolLoopThreshold: [2, 100],
  streamAbortRetries: [0, 5],
  todoRemindersMax: [0, 20],
  commandTimeoutMax: [1, 300],
  listMaxEntries: [10, 2000],
  imageMaxBytes: [16384, 675_000],
  pdfMaxImagePages: [1, 10],
  pdfImageScale: [25, 300],
  globMaxResults: [1, 1000],
  globTimeoutSeconds: [1, 60],
  maxLineChars: [80, 100_000],
  backgroundModelTokens: [0, 4096],
  backgroundModelSeconds: [1, 120],
} as const;
const BOOLEANS = [
  "backgroundCommands",
  "stopJobsWithRun",
  "autoDeliverJobs",
  "toolIntent",
  "inviteSvg",
  "parallelReads",
  "searchRegex",
  "searchGitignore",
  "commandSplitAnd",
  "commandNonInteractive",
  "commandDirenv",
  "gitGuard",
  "sandboxGitOverSsh",
  "pluginSandbox",
  "loopGuard",
  "loopGuardReasoning",
  "toolLoopGuard",
  "autoRecover",
  "subscriptionAutoWait",
  "todoReminders",
] as const;
const SANDBOX_MODES = ["off", "workspace", "readonly", "auto"] as const;
const LISTS = [
  "commandEnvPass",
  "commandPrefix",
  "allowTools",
  "commandDeny",
  "commandAsk",
  "gitGuardAllow",
  "gitGuardDeny",
  "searchExcludes",
  "skillFolders",
  "deniedPaths",
  "sandboxHiddenFolders",
  "withholdTools",
  "toolLoopExempt",
  "toolApproval",
] as const;

function proxySettingValid(value: string): boolean {
  try {
    checkNetworkProxySetting(value);
    return true;
  } catch {
    return false;
  }
}

function validSetting(key: string, entry: unknown): boolean {
  if (Object.hasOwn(INTEGER_RANGES, key)) {
    const [min, max] = INTEGER_RANGES[key as keyof typeof INTEGER_RANGES];
    return Number.isSafeInteger(entry) && (entry as number) >= min && (entry as number) <= max;
  }
  if ((BOOLEANS as readonly string[]).includes(key)) return typeof entry === "boolean";
  if ((LISTS as readonly string[]).includes(key))
    return Array.isArray(entry) && entry.every((item) => typeof item === "string");
  switch (key) {
    case "envFiles":
      return (ENV_FILES_MODES as readonly unknown[]).includes(entry);
    case "sandboxMode":
      return (SANDBOX_MODES as readonly unknown[]).includes(entry);
    case "sandboxNetwork":
      return entry === "allow" || entry === "block";
    case "pdfPageImages":
      return (PDF_PAGE_IMAGES as readonly unknown[]).includes(entry);
    case "networkProxy":
      return typeof entry === "string" && proxySettingValid(entry);
    case "todoUsage":
      return (TODO_USAGES as readonly unknown[]).includes(entry);
    case "personality":
      return (PERSONALITIES as readonly unknown[]).includes(entry);
    case "appendInstructions":
    case "personalityText":
      return typeof entry === "string" && entry.length <= MAX_APPENDED_INSTRUCTIONS;
    case "providersFile":
      return typeof entry === "string" && entry.length <= 4096;
    case "basePrompt":
      return typeof entry === "string" && entry !== "";
    case "toolDescriptions":
      return entry !== null && typeof entry === "object" && !Array.isArray(entry);
    default:
      return false;
  }
}

export function parseRuntimeTuning(text: string): RuntimeTuning {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("--tuning must be a JSON object");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("--tuning must be a JSON object");
  const record = value as Record<string, unknown>;
  for (const [key, entry] of Object.entries(record)) {
    if (!validSetting(key, entry)) throw new Error(`--tuning ${key} is invalid`);
  }
  const allow = record["allowTools"] as readonly string[] | undefined;
  if (allow?.some((name) => !(WITHHOLDABLE_TOOLS as readonly string[]).includes(name))) {
    throw new Error("--tuning allowTools is invalid");
  }
  const pass = record["commandEnvPass"] as readonly string[] | undefined;
  if (pass !== undefined && !passableVariableNames(pass)) {
    // A bad list never stops the runtime; it falls back to inheriting no variables.
    delete record["commandEnvPass"];
    process.stderr.write("--tuning commandEnvPass refused: commands inherit no variables\n");
  }
  return record;
}

export function tuningCommandLimits(tuning: RuntimeTuning): RuntimeCommandLimits | undefined {
  return tuning.commandTimeoutSeconds === undefined
    ? undefined
    : { deadlineMs: tuning.commandTimeoutSeconds * 1000 };
}

export function tuningJobLimits(tuning: RuntimeTuning): Partial<JobLimits> | undefined {
  const limits: { -readonly [K in keyof JobLimits]?: JobLimits[K] } = {};
  if (tuning.maxRunningJobs !== undefined) limits.maxRunning = tuning.maxRunningJobs;
  if (tuning.jobOutputBytes !== undefined) limits.maxOutputBytes = tuning.jobOutputBytes;
  if (tuning.jobDeadlineMinutes !== undefined)
    limits.deadlineMs = tuning.jobDeadlineMinutes * 60_000;
  if (tuning.stopJobsWithRun !== undefined) limits.stopWithRun = tuning.stopJobsWithRun;
  if (tuning.autoDeliverJobs !== undefined) limits.autoDeliver = tuning.autoDeliverJobs;
  if (tuning.autoBackgroundSeconds !== undefined)
    limits.autoBackgroundMs = tuning.autoBackgroundSeconds * 1000;
  if (tuning.jobWatchMaxLines !== undefined) limits.watchMaxLines = tuning.jobWatchMaxLines;
  if (tuning.jobWatchIntervalSeconds !== undefined)
    limits.watchIntervalMs = tuning.jobWatchIntervalSeconds * 1000;
  return Object.keys(limits).length === 0 ? undefined : limits;
}

/** Installs the process-wide settings; the per-run limits travel through `tuningCommandLimits` and `tuningJobLimits`. */
export function applyRuntimeTuning(tuning: RuntimeTuning, workspace = process.cwd()): void {
  setDeniedPaths(tuning.deniedPaths ?? [], workspace);
  setEnvFilesMode(tuning.envFiles ?? "ask");
  setStartChildParallel(tuning.childParallel);
  setToolApproval(
    (tuning.toolApproval ?? []).flatMap((entry) => {
      const at = entry.lastIndexOf("=");
      const mode = entry.slice(at + 1);
      return at > 0 && TOOL_APPROVAL_MODES.includes(mode)
        ? [{ glob: entry.slice(0, at), mode: mode as ToolApprovalMode }]
        : [];
    }),
  );
  if (tuning.commandEnvPass !== undefined) setCommandEnvironmentPass(tuning.commandEnvPass);
  setCommandEnvSettings({
    nonInteractive: tuning.commandNonInteractive ?? true,
    direnv: tuning.commandDirenv ?? false,
  });
  setSandbox(tuning.sandboxMode ?? "off", systemHost, tuning.sandboxNetwork ?? "allow", {
    deny: tuning.commandDeny ?? [],
    gitOverSsh: tuning.sandboxGitOverSsh ?? false,
    ...(tuning.sandboxHiddenFolders ? { hiddenFolders: tuning.sandboxHiddenFolders } : {}),
  });
  // Windows has no sandbox to confine anything with.
  setPluginSandbox(process.platform !== "win32" && (tuning.pluginSandbox ?? true));
  setCommandWrap({
    idleSeconds: tuning.commandIdleSeconds ?? 0,
    prefix: tuning.commandPrefix ?? [],
  });
  setCommandSafety({
    deny: tuning.commandDeny ?? [],
    ask: tuning.commandAsk ?? [],
    splitAnd: tuning.commandSplitAnd ?? false,
    gitGuard: {
      enabled: tuning.gitGuard ?? false,
      allow: tuning.gitGuardAllow ?? [],
      deny: tuning.gitGuardDeny ?? [],
    },
  });
  if (tuning.readMaxBytes !== undefined) setMaxFileReadBytes(tuning.readMaxBytes);
  if (tuning.searchExcludes !== undefined) setDefaultSearchExcludes(tuning.searchExcludes);
  setListedSkillFolders(tuning.skillFolders ?? []);
  if (tuning.commandTimeoutMax !== undefined) setCommandTimeoutMax(tuning.commandTimeoutMax);
  if (tuning.parallelReads !== undefined) setParallelReads(tuning.parallelReads);
  if (tuning.listMaxEntries !== undefined) setListMaxEntries(tuning.listMaxEntries);
  if (tuning.imageMaxBytes !== undefined) setImageMaxBytes(tuning.imageMaxBytes);
  setPdfOptions({
    ...(tuning.pdfPageImages !== undefined && { pageImages: tuning.pdfPageImages }),
    ...(tuning.pdfMaxImagePages !== undefined && { maxImagePages: tuning.pdfMaxImagePages }),
    ...(tuning.pdfImageScale !== undefined && { imageScale: tuning.pdfImageScale }),
  });
  if (tuning.maxLineChars !== undefined) setMaxLineChars(tuning.maxLineChars);
  if (tuning.searchRegex !== undefined) setSearchDefaults({ regex: tuning.searchRegex });
  if (tuning.searchGitignore !== undefined)
    setSearchDefaults({ gitignore: tuning.searchGitignore });
  if (tuning.globMaxResults !== undefined) setGlobLimits({ maxResults: tuning.globMaxResults });
  if (tuning.globTimeoutSeconds !== undefined)
    setGlobLimits({ timeoutSeconds: tuning.globTimeoutSeconds });
  setOutputLimits({
    ...(tuning.outputInlineBytes !== undefined && { inlineBytes: tuning.outputInlineBytes }),
    ...(tuning.outputInlineLines !== undefined && { inlineLines: tuning.outputInlineLines }),
    ...(tuning.outputMaxBytes !== undefined && { maxBytes: tuning.outputMaxBytes }),
  });
  if (tuning.originalRetentionDays !== undefined)
    setDefaultRetentionDays(tuning.originalRetentionDays);
  if (tuning.waitDefaultSeconds !== undefined || tuning.waitMaxSeconds !== undefined) {
    const current = waitSeconds();
    setWaitSeconds(
      tuning.waitDefaultSeconds ?? current.default,
      tuning.waitMaxSeconds ?? current.max,
    );
  }
  if (tuning.toolDescriptions !== undefined) setToolDescriptionOverrides(tuning.toolDescriptions);
  const allowed = tuning.allowTools ?? [];
  configureToolSurface({
    withheld: [
      ...new Set([
        ...(tuning.withholdTools ?? []),
        ...(allowed.length === 0
          ? []
          : WITHHOLDABLE_TOOLS.filter((name) => !allowed.includes(name))),
      ]),
    ],
    intent: tuning.toolIntent ?? true,
    background: tuning.backgroundCommands ?? true,
    ...(tuning.todoUsage === undefined ? {} : { todoUsage: tuning.todoUsage }),
  });
  configurePromptAdditions({
    ...(tuning.personality === undefined ? {} : { personality: tuning.personality }),
    ...(tuning.personalityText === undefined ? {} : { personalityText: tuning.personalityText }),
    ...(tuning.inviteSvg === undefined ? {} : { inviteSvg: tuning.inviteSvg }),
    ...(tuning.appendInstructions === undefined ? {} : { append: tuning.appendInstructions }),
  });
  configureBasePrompt(tuning.basePrompt ?? "builtin", workspace);
  configureLoopGuard(tuning);
  if (tuning.autoRecover !== undefined) configureRecover({ autoRecover: tuning.autoRecover });
  if (tuning.subscriptionAutoWait !== undefined)
    setSubscriptionAutoWait(tuning.subscriptionAutoWait);
  configureTodoReminders(tuning);
  configureBackgroundModel(tuning);
}
