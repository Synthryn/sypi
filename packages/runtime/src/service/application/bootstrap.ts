import { AcpMcpSessions } from "../../mcp/acp-passthrough.ts";
import { openEnvFileStore, setEnvFileStore } from "../../tools/env-files.ts";
import { openQuitSettings } from "../quit-settings.ts";
import { direnvSecrets } from "../../commands/command-env.ts";
import { UsagePoller } from "../usage-poller.ts";
import { ProviderAccounts } from "../provider-accounts.ts";
import { workspaceProfileSelection } from "../../profiles/workspace-selection.ts";
import { openWorkspaceDirectories } from "../../context/workspace-directories.ts";
import { Redactor } from "../../redaction/redactor.ts";
import { openContributorReceiptStore } from "../../storage/contributor-receipts.ts";
import { openToolTimingStore } from "../../storage/tool-timings.ts";
import { openUsageReceiptStore } from "../../storage/usage-receipts.ts";
import { McpSettingsStore } from "../../mcp/settings.ts";
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { workspaceContext } from "./workspace-context.ts";
import { join, resolve } from "node:path";
import { encodeRpcNotification } from "../../../../protocol/src/rpc-envelope.ts";
import { openPrivateProfileCatalog } from "../../profiles/private-store.ts";
import { REMOVE } from "../../profiles/resolve.ts";
import { openJournal } from "../../storage/journal.ts";
import { openSessionViewStore } from "../../storage/session-views.ts";
import {
  canonicalSkillProjectIdentity,
  SkillSettingsStore,
  validateSkillIds,
} from "../../skills/settings.ts";
import {
  captureProvider,
  assertUniqueProviderBindings,
  assertProviderMetadataSecretFree,
  defaultBindings,
  builtIn,
} from "./provider-binding.ts";
import { notify } from "./rpc-frames.ts";
import { schemas, defaultSections } from "./profile-view.ts";
import type { PrivateRuntimeApplicationOptions } from "./types.ts";
import type { RuntimeContext } from "./context.ts";

const DEFAULT_LAST_USER_DETACH_GRACE_MS = 5_000;
export const MAX_LAST_USER_DETACH_GRACE_MS = 60_000;

function lastUserDetachSettings(options: PrivateRuntimeApplicationOptions) {
  const behavior = options.lastUserDetach ?? "continue";
  const graceMs = options.lastUserDetachGraceMs ?? DEFAULT_LAST_USER_DETACH_GRACE_MS;
  if (behavior !== "continue" && behavior !== "stop") {
    throw new TypeError("last user detach behavior must be continue or stop");
  }
  if (!Number.isSafeInteger(graceMs) || graceMs < 0 || graceMs > MAX_LAST_USER_DETACH_GRACE_MS) {
    throw new TypeError(
      `last user detach grace must be an integer from 0 to ${MAX_LAST_USER_DETACH_GRACE_MS} ms`,
    );
  }
  return { behavior, graceMs };
}

export function privateStatePrecondition(stateDirectory: string): void {
  let stat;
  try {
    stat = lstatSync(resolve(stateDirectory));
  } catch {
    throw new Error("private runtime state directory must be pre-created");
  }
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("private runtime state directory must be a real directory");
}

/**
 * Reads the caller's options before the first await, so later changes to them have no effect, and
 * refuses bad ones before anything on disk is read or written.
 */
export function captureOptions(ctx: RuntimeContext) {
  const idleTimeoutMs = ctx.options.idleTimeoutMs ?? 30_000;
  ctx.idleTimeoutMs = idleTimeoutMs;
  if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs < 0 || idleTimeoutMs > 2_147_483_647)
    throw new TypeError("idle timeout must be an integer from 0 to 2147483647 ms");
  ctx.selectMcpTools = ctx.options.selectMcpTools;
  ctx.acpMcp = new AcpMcpSessions();
  const filePolicy = Object.freeze({
    grants: Object.freeze(
      (ctx.options.grants ?? []).map((grant) =>
        Object.freeze({
          id: grant.id,
          directory: grant.directory,
          operations: Object.freeze([...grant.operations]),
        }),
      ),
    ),
  });
  ctx.filePolicy = filePolicy;
  const fileGrantIds = new Set(filePolicy.grants.map((grant) => grant.id));
  ctx.fileGrantIds = fileGrantIds;
  const revokedFileGrantIds = new Set<string>();
  ctx.revokedFileGrantIds = revokedFileGrantIds;
  const detachSettings = lastUserDetachSettings(ctx.options);
  ctx.detachSettings = detachSettings;
  const provider = captureProvider(ctx.options.provider);
  const providers = [
    ...(provider === undefined ? [] : [provider]),
    ...(ctx.options.additionalProviders ?? []).map((configured) => {
      const captured = captureProvider(configured);
      if (!captured) throw new TypeError("additional private runtime provider is unavailable");
      return captured;
    }),
  ];
  ctx.providers = providers;
  assertUniqueProviderBindings(providers);
  assertProviderMetadataSecretFree(providers);
  return provider;
}

export async function installBootstrap(
  ctx: RuntimeContext,
  provider: ReturnType<typeof captureOptions>,
): Promise<void> {
  const { providers } = ctx;
  const stateDirectory = resolve(ctx.options.stateDirectory);
  ctx.stateDirectory = stateDirectory;
  const workspaceDirectory = resolve(ctx.options.workspaceDirectory);
  ctx.workspaceDirectory = workspaceDirectory;
  ctx.quitSettings = openQuitSettings(stateDirectory, workspaceDirectory);
  setEnvFileStore(openEnvFileStore(stateDirectory, workspaceDirectory));
  const bootstrapProviders = [...providers];
  const accounts = new ProviderAccounts(
    stateDirectory,
    workspaceDirectory,
    ctx.options.accountFetcher,
  );
  ctx.accounts = accounts;
  // Before any client sends its settings, so a run with no interface knows these providers too.
  const providersFile = ctx.options.tuning?.providersFile;
  if (providersFile !== undefined) accounts.customFile.configure(true, providersFile);
  ctx.usage = new UsagePoller({
    ids: () => accounts.auth.store.records().map((r) => r.id),
    limits: (id, signal) => accounts.limits(id, signal),
  });
  providers.push(...accounts.providers());
  // Redaction masks copies for transcripts and logs; tools always run with the real values.
  const redactor = new Redactor();
  ctx.redactor = redactor;
  redactor.watchStored(accounts.auth.store);
  // Values a .envrc adds are masked like any stored secret.
  redactor.watchStored(direnvSecrets);
  accounts.pause.onChange((event) => notify(ctx.fanout, "runtime.subscription.pause", event));
  assertUniqueProviderBindings(providers);
  const workspaceIdentity = canonicalSkillProjectIdentity(workspaceDirectory);
  ctx.workspaceIdentity = workspaceIdentity;
  ctx.launchWorkspace = workspaceContext(workspaceDirectory, workspaceIdentity);
  ctx.workspaces = new Map([[workspaceIdentity, ctx.launchWorkspace]]);
  ctx.folderOwners = new Map();
  ctx.cliSkillSelection =
    ctx.options.selectedSkillIds === undefined
      ? undefined
      : validateSkillIds(ctx.options.selectedSkillIds, "CLI selectedSkillIds");
  ctx.skillSettingsStore = new SkillSettingsStore({
    rootDirectory: resolve(ctx.options.skillsSettingsRootDirectory ?? stateDirectory),
    workspaceDirectory,
  });
  ctx.mcpSettingsStore = new McpSettingsStore({
    rootDirectory: resolve(ctx.options.mcpSettingsRootDirectory ?? stateDirectory),
    workspaceDirectory,
  });
  const refs = defaultBindings(providers);
  const retainCredentialReferences = () => {
    for (const reference of accounts.references()) {
      refs.credential.add(reference.credentialReference);
      refs.model.add(reference.modelReference);
    }
  };
  retainCredentialReferences();
  const profileCatalog = openPrivateProfileCatalog({
    profiles: new Map(),
    schemas,
    builtin: builtIn(provider),
    bindings: refs,
    stateDirectory,
    workspaceDirectory,
  });
  ctx.profileCatalog = profileCatalog;
  const updateAccountBindings = () => {
    providers.splice(0, providers.length, ...bootstrapProviders, ...accounts.providers());
    retainCredentialReferences();
    profileCatalog.setAvailableBindings(refs);
  };
  ctx.updateAccountBindings = updateAccountBindings;
  const generatedConversationProfiles = new Set<string>();
  ctx.generatedConversationProfiles = generatedConversationProfiles;
  const savedEpoch = randomUUID();
  ctx.savedEpoch = savedEpoch;
  /** The runtime's own diagnostic line for a failure that must not change its outcome. */
  const reportFailure = (what: string, error: unknown): void => {
    process.stderr.write(
      `SyPi runtime: ${redactor.text("transcript", `${what}: ${error instanceof Error ? error.message : String(error)}`)}\n`,
    );
  };
  ctx.reportFailure = reportFailure;
  ctx.savedSequence = 0;
  const savedNoticeChannels = new Map<string, (frame: Uint8Array) => boolean>();
  ctx.savedNoticeChannels = savedNoticeChannels;
  const savedSubscribers = new Set<string>();
  ctx.savedSubscribers = savedSubscribers;

  const publishSavedChange = (): void => {
    ctx.savedSequence++;
    ctx.portable?.changed();
    let frame: Uint8Array;
    try {
      frame = encodeRpcNotification("runtime.profile.saved.changed", {
        producer: { epoch: savedEpoch, sequence: ctx.savedSequence },
      });
    } catch {
      return;
    }
    const recipients = Array.from(savedSubscribers);
    for (const id of recipients) {
      try {
        if (savedNoticeChannels.get(id)?.(frame)) continue;
      } catch {
        /* One recipient cannot change a committed result or suppress others. */
      }
      savedSubscribers.delete(id);
      savedNoticeChannels.delete(id);
    }
  };
  ctx.publishSavedChange = publishSavedChange;
  const profileSelection = workspaceProfileSelection(stateDirectory, workspaceDirectory);
  ctx.profileSelection = profileSelection;
  ctx.workspaceDirectories = openWorkspaceDirectories(stateDirectory, workspaceDirectory);
  const rememberedProfileId = profileSelection.read();
  ctx.rememberedProfileId = rememberedProfileId;
  ctx.onboarding = profileCatalog.listProfiles().length === 0 ? "first-run" : undefined;
  const rememberedEntry = rememberedProfileId
    ? profileCatalog.loadProfile(rememberedProfileId)
    : undefined;
  if (rememberedProfileId && rememberedEntry?.status !== "available") {
    if (rememberedEntry && rememberedEntry.status !== "deleted")
      throw new Error(
        "The last-used profile is unreadable; restore its private profile file before reopening.",
      );
    ctx.onboarding = "profile-deleted";
    const fallback = profileCatalog.createProfile(randomUUID(), "Choose a profile", {
      authReferences: { local: { credentialReference: REMOVE, modelReference: REMOVE } },
    });
    if (fallback.status !== "created")
      throw new Error("Could not create an unbound fallback profile");
    generatedConversationProfiles.add(fallback.profile.id);
  }
  if (profileCatalog.listProfiles().length === 0) {
    const initial = profileCatalog.createProfile(
      randomUUID(),
      "Default",
      defaultSections(provider),
    );
    if (initial.status !== "created")
      throw new Error("could not create the initial private profile");
    publishSavedChange();
    generatedConversationProfiles.add(initial.profile.id);
  }
  const selectedId =
    rememberedEntry?.status === "available"
      ? rememberedProfileId
      : ctx.onboarding === "profile-deleted"
        ? [...generatedConversationProfiles][0]
        : profileCatalog.listProfiles()[0]?.id;
  if (!selectedId) throw new Error("private runtime has no available profile");
  ctx.startupProfileId = selectedId;

  const views = openSessionViewStore({ stateDirectory, workspaceDirectory });
  ctx.views = views;

  try {
    ctx.contributorReceipts = openContributorReceiptStore({ stateDirectory, workspaceDirectory });
  } catch (error) {
    // Readback reports unavailable; metadata storage never grants or blocks effects.
    reportFailure("contributor receipts are unavailable", error);
  }

  try {
    ctx.usageReceipts = openUsageReceiptStore({ stateDirectory, workspaceDirectory });
  } catch (error) {
    // Usage storage is optional evidence, never producer authority.
    reportFailure("usage receipts are unavailable", error);
  }

  try {
    ctx.toolTimings = openToolTimingStore({ stateDirectory, workspaceDirectory });
  } catch (error) {
    // Durations are display only; without them a reloaded card just shows none.
    reportFailure("tool timings are unavailable", error);
  }

  try {
    ctx.journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  } catch (error) {
    // The cause names the reason (an unsupported SQLite build means the wrong Node binary).
    const reason = error instanceof Error ? `: ${error.message}` : "";
    throw new Error(`could not open the private runtime journal${reason}`, { cause: error });
  }
}
