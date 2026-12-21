#!/usr/bin/env node

import { silenceSqliteExperimentalWarning } from "./sqlite-warning.ts";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MAX_LAST_USER_DETACH_GRACE_MS } from "./service/application/bootstrap.ts";
import { startPrivateRuntimeApplication } from "./service/application.ts";
import type * as MockupFixtureModule_ from "../../../tests/fixtures/mockup-provider.ts";
import type * as MockupStateModule_ from "../../../tests/fixtures/mockup-state.ts";
import type {
  PrivateRuntimeApplicationOptions,
  PrivateRuntimeProvider,
} from "./service/application/types.ts";
import type { ProfileDefinition } from "./profiles/resolve.ts";
import { createHeadlessProviderBindings } from "./service/provider-launch.ts";
import { installNetworkProxy } from "./network-proxy.ts";
import { Redactor } from "./redaction/redactor.ts";
import type { CommandApprovalMode, RuntimeCommandPolicy } from "./sessions/command-execution.ts";
import type { CommandRisk, CommandReviewerSelection } from "./commands/command-review.ts";
import {
  applyRuntimeTuning,
  parseRuntimeTuning,
  tuningCommandLimits,
  tuningJobLimits,
  type RuntimeTuning,
} from "./tuning.ts";

type MockupFixtureModule = typeof MockupFixtureModule_;
type MockupStateModule = typeof MockupStateModule_;

export {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "./service/application.ts";
export type {
  PrivateRuntimeApplicationOptions,
  PrivateRuntimeApproval,
  PrivateRuntimeCommandApproval,
  PrivateRuntimeCommandApprovalTarget,
  PrivateRuntimeCommandState,
  PrivateRuntimeProfileSummary,
  PrivateRuntimeProvider,
  PrivateRuntimeSnapshot,
} from "./service/application/types.ts";
export type {
  RuntimeCommandApprovalOptions,
  RuntimeCommandApprovalPrompt,
  RuntimeCommandGrant,
  RuntimeCommandLimits,
  RuntimeCommandPolicy,
  RuntimeCommandSettingsSummary,
} from "./sessions/command-execution.ts";

interface RuntimeCommandOptions {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
  readonly skillsSettingsRootDirectory?: string;
  readonly lastUserDetach?: "continue" | "stop";
  readonly lastUserDetachGraceMs?: number;
  readonly idleTimeoutMs?: number;
  /** Stay alive with no client attached, so plugin wakes fire; leaves only when signalled. */
  readonly background: boolean;
  readonly approvalUnattendedMs?: number;
  readonly toolHeartbeatMs?: number;
  readonly grantDirectory?: string;
  readonly writeDirectory?: string;
  readonly selectedSkillIds?: readonly string[];
  readonly fixtureProvider: boolean;
  /** Scripted behaviour of the fixture provider; `subagents` also seeds a profile that offers child roles. */
  readonly fixtureScenario?: FixtureScenario;
  readonly provider?: PrivateRuntimeProvider;
  readonly additionalProviders?: readonly PrivateRuntimeProvider[];
  readonly commandPolicy?: RuntimeCommandPolicy;
  readonly tuning?: RuntimeTuning;
}

function fixtureSourceUrl(file: string): URL {
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  for (const depth of [3, 4]) {
    const root = resolve(moduleDirectory, ...Array.from({ length: depth }, () => ".."));
    if (root.split(/[\\/]/u).includes("node_modules")) continue;
    const manifestPath = join(root, "package.json");
    const fixturePath = join(root, "tests", "fixtures", file);
    if (!existsSync(manifestPath) || !existsSync(fixturePath)) continue;
    let manifest: unknown;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    } catch {
      continue;
    }
    if (
      manifest !== null &&
      typeof manifest === "object" &&
      "name" in manifest &&
      manifest.name === "@synthryn/sypi"
    ) {
      return pathToFileURL(fixturePath);
    }
  }
  throw new Error("deterministic fixture provider source is available only from a SyPi checkout");
}

function validGrantDirectory(value: string): boolean {
  if (isAbsolute(value) || value.includes("\0")) return false;
  return (
    value === "." ||
    value.split(/[\\/]/u).every((part) => part.length > 0 && part !== "." && part !== "..")
  );
}

function parseArguments(args: readonly string[]): RuntimeCommandOptions {
  let stateDirectory: string | undefined;
  let workspaceDirectory = process.cwd();
  let skillsSettingsRootDirectory: string | undefined;
  let lastUserDetach: "continue" | "stop" | undefined;
  let lastUserDetachGraceMs: number | undefined;
  let idleTimeoutMs: number | undefined;
  let background = false;
  let approvalUnattendedMs: number | undefined;
  let toolHeartbeatMs: number | undefined;
  let grantDirectory: string | undefined;
  let writeDirectory: string | undefined;
  const selectedSkillIds: string[] = [];
  let skillSelectionSpecified = false;
  let fixtureProvider = false;
  let fixtureScenario: FixtureScenario | undefined;
  const providerArguments: string[] = [];
  const commandExecutables: string[] = [];
  let commandMode: CommandApprovalMode | undefined;
  let reviewerProvider: CommandReviewerSelection["providerReference"] | undefined;
  let reviewerModel: string | undefined;
  let reviewerCredential: string | undefined;
  let reviewMaximumRisk: CommandRisk | undefined;
  let tuning: RuntimeTuning | undefined;
  for (let index = 0; index < args.length; index++) {
    const option = args[index];
    const value = args[index + 1];
    if (option === "--state-directory" && value) {
      stateDirectory = resolve(value);
      index++;
    } else if (option === "--workspace" && value) {
      workspaceDirectory = resolve(value);
      index++;
    } else if (option === "--skills-settings-root-directory" && value && !value.startsWith("--")) {
      skillsSettingsRootDirectory = resolve(value);
      index++;
    } else if (option === "--last-user-detach" && value && !value.startsWith("--")) {
      if (value !== "continue" && value !== "stop")
        throw new Error("--last-user-detach must be continue or stop");
      lastUserDetach = value;
      index++;
    } else if (option === "--last-user-detach-grace-ms" && value && !value.startsWith("--")) {
      const graceMs = Number(value);
      if (
        !Number.isSafeInteger(graceMs) ||
        graceMs < 0 ||
        graceMs > MAX_LAST_USER_DETACH_GRACE_MS
      ) {
        throw new Error(
          `--last-user-detach-grace-ms must be an integer from 0 to ${MAX_LAST_USER_DETACH_GRACE_MS} ms`,
        );
      }
      lastUserDetachGraceMs = graceMs;
      index++;
    } else if (option === "--idle-timeout-ms" && value && !value.startsWith("--")) {
      idleTimeoutMs = Number(value);
      if (
        !Number.isSafeInteger(idleTimeoutMs) ||
        idleTimeoutMs < 0 ||
        idleTimeoutMs > 2_147_483_647
      )
        throw new Error("--idle-timeout-ms must be an integer from 0 to 2147483647 ms");
      index++;
    } else if (option === "--approval-unattended-ms" && value && !value.startsWith("--")) {
      approvalUnattendedMs = Number(value);
      if (!Number.isSafeInteger(approvalUnattendedMs) || approvalUnattendedMs < 0)
        throw new Error(
          "--approval-unattended-ms must be a non-negative integer (0 waits forever)",
        );
      index++;
    } else if (option === "--tool-heartbeat-ms" && value && !value.startsWith("--")) {
      toolHeartbeatMs = Number(value);
      if (!Number.isSafeInteger(toolHeartbeatMs) || toolHeartbeatMs < 0)
        throw new Error("--tool-heartbeat-ms must be a non-negative integer (0 disables)");
      index++;
    } else if (option === "--allow-files" && value && !value.startsWith("--")) {
      if (!validGrantDirectory(value))
        throw new Error("--allow-files must be a relative workspace directory");
      grantDirectory = value;
      index++;
    } else if (option === "--allow-file-writes" && value && !value.startsWith("--")) {
      if (!validGrantDirectory(value))
        throw new Error("--allow-file-writes must be a relative workspace directory");
      writeDirectory = value;
      index++;
    } else if (option === "--skill") {
      if (!value || value.startsWith("--")) throw new Error("--skill requires a Skill ID");
      if (skillSelectionSpecified && selectedSkillIds.length === 0)
        throw new Error("--skill cannot be combined with --no-skills");
      skillSelectionSpecified = true;
      selectedSkillIds.push(value);
      index++;
    } else if (option === "--no-skills") {
      if (skillSelectionSpecified)
        throw new Error("--no-skills cannot be combined with --skill or another --no-skills");
      skillSelectionSpecified = true;
    } else if (option === "--allow-command" && value && !value.startsWith("--")) {
      if (!isAbsolute(value) || value.includes("\0"))
        throw new Error("--allow-command must be an absolute executable path");
      commandExecutables.push(realpathSync(value));
      index++;
    } else if (option === "--command-approval" && value && !value.startsWith("--")) {
      if (value !== "always-ask" && value !== "auto-approve" && value !== "approve-all")
        throw new Error("--command-approval must be always-ask, auto-approve, or approve-all");
      commandMode = value;
      index++;
    } else if (option === "--command-reviewer-provider" && value && !value.startsWith("--")) {
      if (
        value !== "anthropic-messages" &&
        value !== "google-generate-content" &&
        value !== "openai-responses"
      ) {
        throw new Error("--command-reviewer-provider is unsupported");
      }
      reviewerProvider = value;
      index++;
    } else if (option === "--command-reviewer-model" && value && !value.startsWith("--")) {
      reviewerModel = value;
      index++;
    } else if (option === "--command-reviewer-credential" && value && !value.startsWith("--")) {
      reviewerCredential = value;
      index++;
    } else if (option === "--command-reviewer-maximum-risk" && value && !value.startsWith("--")) {
      if (value !== "low" && value !== "moderate" && value !== "high" && value !== "critical")
        throw new Error("--command-reviewer-maximum-risk is unsupported");
      reviewMaximumRisk = value;
      index++;
    } else if (option === "--tuning" && value && !value.startsWith("--")) {
      tuning = parseRuntimeTuning(value);
      index++;
    } else if (option === "--background") {
      background = true;
    } else if (option === "--fixture-provider") {
      fixtureProvider = true;
    } else if (
      option === "--fixture-provider-scenario" &&
      value !== undefined &&
      Object.hasOwn(FIXTURE_SCENARIOS, value)
    ) {
      fixtureScenario = value as FixtureScenario;
      index++;
    } else if (option?.startsWith("--provider-")) {
      if (value === undefined) throw new Error("provider launch option requires a value");
      providerArguments.push(option, value);
      index++;
    } else {
      throw new Error(
        "usage: node dist/packages/runtime/src/main.js --state-directory <pre-created-private-dir> [--workspace <dir>] [--skills-settings-root-directory <owner-only-dir>] [--last-user-detach continue|stop] [--last-user-detach-grace-ms <0..60000>] [--idle-timeout-ms <0..2147483647>] [--background] [--approval-unattended-ms <0..>] [--tool-heartbeat-ms <0..>] [--allow-files <relative-dir>] [--allow-file-writes <relative-dir>] [--no-skills | repeat --skill <id>] [--allow-command <absolute-executable>] [--command-approval always-ask|auto-approve|approve-all] [--command-reviewer-provider <provider> --command-reviewer-model <model> --command-reviewer-credential <reference> [--command-reviewer-maximum-risk low|moderate|high|critical]] [--tuning <JSON object of limits>] [--fixture-provider] [repeat --provider-kind <kind> --provider-account <id> --provider-model <model> --provider-credential-reference <ref> --provider-model-reference <ref> --provider-label <label> [--provider-key-env <name>] [--provider-options <JSON>]]",
      );
    }
  }
  if (!stateDirectory)
    throw new Error(
      "--state-directory is required; create it with mode 0700 outside the workspace",
    );
  if (fixtureScenario !== undefined && !fixtureProvider) {
    throw new Error("--fixture-provider-scenario requires --fixture-provider");
  }
  if (fixtureProvider && providerArguments.length > 0) {
    throw new Error("--fixture-provider cannot be combined with configured providers");
  }
  const providerBindings = createHeadlessProviderBindings(providerArguments);
  const anyReviewerSetting =
    reviewerProvider !== undefined ||
    reviewerModel !== undefined ||
    reviewerCredential !== undefined;
  if (
    anyReviewerSetting &&
    (!reviewerProvider ||
      !reviewerModel ||
      !reviewerCredential ||
      reviewerModel.includes("\0") ||
      reviewerCredential.includes("\0"))
  ) {
    throw new Error(
      "command reviewer configuration requires provider, model, and credential reference",
    );
  }
  // The mockup's commands name `npm` bare, which the runtime finds on the PATH they inherit.
  const mockupTuning =
    fixtureScenario === "mockup"
      ? { ...tuning, commandEnvPass: [...(tuning?.commandEnvPass ?? []), "PATH"] }
      : tuning;
  const commandLimits = tuning === undefined ? undefined : tuningCommandLimits(tuning);
  const commandPolicy: RuntimeCommandPolicy | undefined =
    commandExecutables.length === 0 &&
    commandMode === undefined &&
    !anyReviewerSetting &&
    reviewMaximumRisk === undefined
      ? undefined
      : {
          grants: commandExecutables.map((executable, index) => ({
            id: `command-${index + 1}`,
            executable,
            directory: ".",
          })),
          approval: {
            ...(commandMode === undefined ? {} : { mode: commandMode }),
            ...(anyReviewerSetting
              ? {
                  reviewer: {
                    backend: "chat-judge" as const,
                    providerReference:
                      reviewerProvider as CommandReviewerSelection["providerReference"],
                    credentialReference: reviewerCredential as string,
                    modelReference: reviewerModel as string,
                  },
                }
              : {}),
            ...(reviewMaximumRisk === undefined && !anyReviewerSetting
              ? {}
              : { criteria: { maximumRisk: reviewMaximumRisk ?? "moderate" } }),
          },
          ...(commandLimits === undefined ? {} : { limits: commandLimits }),
        };
  return {
    stateDirectory,
    workspaceDirectory,
    ...(skillsSettingsRootDirectory === undefined ? {} : { skillsSettingsRootDirectory }),
    ...(lastUserDetach === undefined ? {} : { lastUserDetach }),
    ...(lastUserDetachGraceMs === undefined ? {} : { lastUserDetachGraceMs }),
    ...(idleTimeoutMs === undefined ? {} : { idleTimeoutMs }),
    background,
    ...(approvalUnattendedMs === undefined ? {} : { approvalUnattendedMs }),
    ...(toolHeartbeatMs === undefined ? {} : { toolHeartbeatMs }),
    ...(grantDirectory === undefined ? {} : { grantDirectory }),
    ...(writeDirectory === undefined ? {} : { writeDirectory }),
    ...(skillSelectionSpecified
      ? { selectedSkillIds: Object.freeze([...new Set(selectedSkillIds)]) }
      : {}),
    fixtureProvider,
    ...(fixtureScenario === undefined ? {} : { fixtureScenario }),
    ...(providerBindings.provider === undefined ? {} : { provider: providerBindings.provider }),
    ...(providerBindings.additionalProviders === undefined
      ? {}
      : { additionalProviders: providerBindings.additionalProviders }),
    ...(commandPolicy === undefined ? {} : { commandPolicy }),
    ...(mockupTuning === undefined ? {} : { tuning: mockupTuning }),
  };
}

/** The scripted fixture models: the factory each exports from its file under `tests/fixtures`. */
const FIXTURE_SCENARIOS = {
  subagents: {
    file: "subagent-provider.ts",
    factory: "createSubagentProviderFixture",
  },
  ask: { file: "ask-provider.ts", factory: "createAskProviderFixture" },
  tools: { file: "tool-provider.ts", factory: "createToolProviderFixture" },
  jobs: { file: "jobs-provider.ts", factory: "createJobsProviderFixture" },
  chain: { file: "chain-provider.ts", factory: "createChainProviderFixture" },
  mockup: {
    file: "mockup-provider.ts",
    factory: "createMockupProviderFixture",
  },
} as const;
type FixtureScenario = keyof typeof FIXTURE_SCENARIOS;

/** Loads the contributor fixture only when explicitly requested from a checkout. */
async function loadPrivateFixtureProvider(
  scenario?: FixtureScenario,
): Promise<PrivateRuntimeProvider> {
  const { file, factory } =
    scenario === undefined
      ? { file: "private-provider.ts", factory: "createPrivateProviderFixture" }
      : FIXTURE_SCENARIOS[scenario];
  let fixtureModule: unknown;
  try {
    fixtureModule = await import(fixtureSourceUrl(file).href);
  } catch (cause) {
    throw new Error(
      "deterministic fixture provider source is available only from a SyPi checkout",
      { cause },
    );
  }
  if (
    fixtureModule === null ||
    typeof fixtureModule !== "object" ||
    !(factory in fixtureModule) ||
    typeof fixtureModule[factory as keyof typeof fixtureModule] !== "function"
  ) {
    throw new Error(
      "deterministic fixture provider source is unavailable; run from a SyPi checkout",
    );
  }
  const provider: unknown = (
    fixtureModule[factory as keyof typeof fixtureModule] as () => unknown
  )();
  if (
    provider === null ||
    typeof provider !== "object" ||
    !("label" in provider) ||
    provider.label !== "Deterministic private fixture · no network" ||
    !("credentialReference" in provider) ||
    typeof provider.credentialReference !== "string" ||
    !("modelReference" in provider) ||
    typeof provider.modelReference !== "string" ||
    !("selection" in provider) ||
    provider.selection === null ||
    typeof provider.selection !== "object" ||
    !("accountId" in provider.selection) ||
    typeof provider.selection.accountId !== "string" ||
    !("apiKey" in provider.selection) ||
    typeof provider.selection.apiKey !== "string" ||
    !("model" in provider.selection) ||
    typeof provider.selection.model !== "string" ||
    !("fetcher" in provider) ||
    typeof provider.fetcher !== "function"
  ) {
    throw new Error("deterministic fixture provider did not satisfy the private runtime contract");
  }
  return provider as unknown as PrivateRuntimeProvider;
}

/** A signalled runtime that has not released its socket by then exits anyway; the lease dies with it. */
const SHUTDOWN_GRACE_MS = 15_000;

/** Before ready only plugin hosts need shutting down, and they die with this process. */
const abandon = () => process.exit(1);

/**
 * Runs the separate headless runtime until shutdown, retaining ownership until work settles. It
 * runs the plugin wakes (scheduled reminders and jobs) itself, with or without a client attached;
 * `background` keeps it alive with no client until it is signalled, instead of leaving once idle.
 */
async function runPrivateHeadlessRuntime(
  options: PrivateRuntimeApplicationOptions & {
    readonly background?: boolean;
    /** Runs against the started runtime before any client is told it is ready. */
    readonly seed?: (
      runtime: Awaited<ReturnType<typeof startPrivateRuntimeApplication>>,
    ) => Promise<void>;
    /** Restarts the runtime after `seed` (recovery suspends queued work), then runs against the new one. */
    readonly reopen?: (
      runtime: Awaited<ReturnType<typeof startPrivateRuntimeApplication>>,
    ) => Promise<void>;
  },
): Promise<void> {
  let wakes: Promise<(() => Promise<void>) | undefined> = Promise.resolve(undefined);
  let stop!: () => void;
  const stopped = new Promise<void>((resolveStop) => {
    stop = () => {
      // Armed by the signal itself, not after the wakes settle: a step that never returns must
      // not keep the process alive.
      setTimeout(() => process.exit(1), SHUTDOWN_GRACE_MS).unref();
      resolveStop();
    };
  });
  // Until ready there is nothing to shut down but plugin hosts, which die with this process, so a
  // signal or the launching client vanishing ends it at once instead of leaving a runtime with no
  // socket and nobody to serve.
  process.once("SIGINT", abandon);
  process.once("SIGTERM", abandon);
  process.once("disconnect", abandon);
  let runtime = await startPrivateRuntimeApplication(options);
  await options.seed?.(runtime);
  if (options.reopen) {
    await runtime.close();
    runtime = await startPrivateRuntimeApplication(options);
    await options.reopen(runtime);
  }
  process.removeListener("SIGINT", abandon);
  process.removeListener("SIGTERM", abandon);
  process.removeListener("disconnect", abandon);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    // A client that already left cannot be told; the runtime still serves the next one.
    if (process.connected) {
      process.send?.(
        {
          kind: "runtime-ready",
          socketPath: runtime.socketPath,
          userCredentialPath: runtime.credentialPaths.user,
        },
        () => undefined,
      );
      process.disconnect?.();
    }
    process.stdout.write(
      `SyPi private runtime ready\nSocket: ${runtime.socketPath}\nUser credential: ${runtime.credentialPaths.user}\n`,
    );
    // After readiness, so the client never waits for it; a failure leaves the runtime without wakes.
    wakes = import("./wake/start.ts")
      .then(({ startWakes }) => startWakes(runtime.openWakeSession(), options.stateDirectory))
      .catch((error: unknown) => {
        process.stdout.write(
          `Wakes are not running: ${error instanceof Error ? error.message : String(error)}\n`,
        );
        return undefined;
      });
    // A terminal can disappear without sending a quit request.
    await (options.background === true ? stopped : Promise.race([stopped, runtime.waitForIdle()]));
    await (
      await wakes
    )?.();
    // Unanswered approvals and running work are cancelled durably, never replayed. An idle
    // runtime holds only runs waiting for an answer nobody is attached to give.
    await runtime.stopActiveWork();
    process.stdout.write("Waiting for admitted work to settle before shutdown.\n");
    await runtime.waitForActiveDispatches();
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await runtime.close();
  }
}

async function main(): Promise<void> {
  const parsed = parseArguments(process.argv.slice(2));
  if (parsed.selectedSkillIds && parsed.selectedSkillIds.length > 0) {
    const { isSkillName } = await import("./skills/discovery.ts");
    if (parsed.selectedSkillIds.some((id) => !isSkillName(id))) {
      throw new Error("--skill requires a valid Skill ID");
    }
  }
  const fixtureProvider = parsed.fixtureProvider
    ? await loadPrivateFixtureProvider(parsed.fixtureScenario)
    : parsed.provider;
  const mockupState =
    parsed.fixtureScenario === "mockup"
      ? (
          (await import(fixtureSourceUrl("mockup-state.ts").href)) as MockupStateModule
        ).createMockupState()
      : undefined;
  const commandPolicy = parsed.commandPolicy ?? mockupState?.commandPolicy;
  const provider =
    mockupState && fixtureProvider ? mockupState.gate(fixtureProvider) : fixtureProvider;
  if (parsed.fixtureScenario === "subagents") {
    // The scenario's profile must exist before the runtime picks one; an existing one is left alone.
    const { openPrivateProfileStore } = await import("./profiles/private-store.ts");
    const { profile } = provider as unknown as { profile: ProfileDefinition };
    openPrivateProfileStore({
      stateDirectory: parsed.stateDirectory,
      workspaceDirectory: parsed.workspaceDirectory,
    }).create(profile, []);
  }
  installNetworkProxy(parsed.tuning?.networkProxy ?? "");
  if (parsed.tuning !== undefined) applyRuntimeTuning(parsed.tuning, parsed.workspaceDirectory);
  const tunedJobs = parsed.tuning === undefined ? undefined : tuningJobLimits(parsed.tuning);
  // The mockup's jobs end while the window is attached; their endings must not start turns of their own.
  const jobs = mockupState ? { ...tunedJobs, autoDeliver: false } : tunedJobs;
  if (mockupState)
    (
      (await import(fixtureSourceUrl("mockup-provider.ts").href)) as MockupFixtureModule
    ).installMockupShim();
  await runPrivateHeadlessRuntime({
    ...(mockupState
      ? {
          seed: async (runtime) => {
            const { seedMockupSessions } = (await import(
              fixtureSourceUrl("mockup-provider.ts").href
            )) as MockupFixtureModule;
            const home = process.env["SYPI_HOME"];
            await seedMockupSessions(runtime, {
              ...(home !== undefined && isAbsolute(home) ? { home } : {}),
              workspace: parsed.workspaceDirectory,
            });
            await mockupState.seed(
              runtime,
              home !== undefined && isAbsolute(home) ? home : undefined,
            );
          },
          reopen: async (runtime) => {
            await mockupState.reopen(runtime);
            const { finishMockupRefactor, scheduleMockupLive } = (await import(
              fixtureSourceUrl("mockup-provider.ts").href
            )) as MockupFixtureModule;
            await finishMockupRefactor(runtime, parsed.workspaceDirectory);
            // Left running: the events land after the window has attached.
            void scheduleMockupLive().catch((error: unknown) =>
              process.stderr.write(`mockup live events failed: ${String(error)}\n`),
            );
          },
        }
      : {}),
    ...(jobs === undefined ? {} : { jobs }),
    stateDirectory: parsed.stateDirectory,
    workspaceDirectory: parsed.workspaceDirectory,
    background: parsed.background,
    ...(parsed.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: parsed.idleTimeoutMs }),
    ...(parsed.approvalUnattendedMs === undefined
      ? {}
      : { approvalUnattendedMs: parsed.approvalUnattendedMs }),
    ...(parsed.toolHeartbeatMs === undefined ? {} : { toolHeartbeatMs: parsed.toolHeartbeatMs }),
    ...(parsed.skillsSettingsRootDirectory === undefined
      ? {}
      : { skillsSettingsRootDirectory: parsed.skillsSettingsRootDirectory }),
    ...(parsed.lastUserDetach === undefined ? {} : { lastUserDetach: parsed.lastUserDetach }),
    ...(parsed.lastUserDetachGraceMs === undefined
      ? {}
      : { lastUserDetachGraceMs: parsed.lastUserDetachGraceMs }),
    ...(provider === undefined ? {} : { provider }),
    ...(mockupState === undefined ? {} : { accountFetcher: mockupState.accountFetcher }),
    ...(parsed.fixtureProvider || parsed.additionalProviders === undefined
      ? {}
      : { additionalProviders: parsed.additionalProviders }),
    ...(commandPolicy === undefined ? {} : { commandPolicy }),
    ...(parsed.selectedSkillIds === undefined ? {} : { selectedSkillIds: parsed.selectedSkillIds }),
    ...(parsed.grantDirectory === undefined && parsed.writeDirectory === undefined
      ? {}
      : {
          grants: [
            ...(parsed.grantDirectory === undefined
              ? []
              : [
                  {
                    id: "user-selected-workspace-files",
                    directory: parsed.grantDirectory,
                    operations: ["read", "edit"] as const,
                  },
                ]),
            ...(parsed.writeDirectory === undefined
              ? []
              : [
                  {
                    id: "user-selected-file-writes",
                    directory: parsed.writeDirectory,
                    operations: ["write"] as const,
                  },
                ]),
          ],
        }),
  });
}

function isMainModule(): boolean {
  const entryPath = process.argv[1];
  if (!entryPath) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entryPath)).href;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  silenceSqliteExperimentalWarning();
  void main().catch((error: unknown) => {
    const message = new Redactor().text(
      "log",
      error instanceof Error ? error.message : String(error),
    );
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
    // A launching terminal discards this process's stderr; give it the reason instead.
    if (process.send && process.connected)
      process.send({ kind: "runtime-failed", message }, () => process.disconnect?.());
  });
}
