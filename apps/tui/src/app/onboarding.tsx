/** @jsxImportSource @sytui/react */
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { OwnActions, commandSegment, type ViewAction } from "../presentation/owned-actions.tsx";
import type { ReactNode } from "react";
import {
  Button,
  CenteredStage,
  radioCardVariants,
  Input,
  RichText,
  ScrollArea,
  Stack,
  Text,
} from "@sytui/react";
import { TextInputController, createActionBinding } from "sytui/ui";
import {
  PrivateRuntimeRpcError,
  type RemoteProfilePeerWithTransfer,
  type RemoteProfilePeerWithProviderBindings,
  type RemoteWorkspaceSnapshot,
  type RemoteProfilePeer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { parsePortableCoreProfile } from "../../../../packages/runtime/src/profiles/import-export.ts";
import { profileTransferWarningText } from "../profiles/transfer-warnings.ts";
import {
  previewExternalImport,
  discoverImportCandidates,
  previewImportCandidate,
  type ImportCandidate,
  type ExternalImportPreview,
} from "../../../../packages/runtime/src/profiles/external-import.ts";
import type { Starter, StarterOffer } from "../../../../packages/runtime/src/service/grants.ts";
import { createReactView } from "../presentation/react-bridge.tsx";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";
import { ActionBar } from "../presentation/ui/action-bar.tsx";
import { Stepper } from "../presentation/ui/stepper.tsx";
import { allocateNodeId } from "../presentation/node-id.ts";
import { createModelBrowser } from "../providers/model-browser.tsx";
import type { PluginManagementPeer } from "../../../../packages/client/src/plugins.ts";
import { createPluginsPage, type PluginsPage } from "../plugins/plugins-page.tsx";

// Invalid-params refusals are validated before anything is created, so they stay actionable.
function refusedBeforeCreation(error: unknown): error is PrivateRuntimeRpcError {
  return error instanceof PrivateRuntimeRpcError && error.code === -32602;
}

/** First-run presentation uses the same profile, model and authority APIs as Settings. */

/** Centered column width, like the reference's max-w card. */
const STAGE_WIDTH = 100;
const STARTERS = ["General", "Review", "Planning", "Blank"] as const;

/** One-line starter summaries; they restate the runtime's starter instructions and grant offers. */
const STARTER_SUMMARY = {
  General: "Focused changes · reads and src/ edits",
  Review: "Correctness and security · read access",
  Planning: "Short ordered plans · no file access",
  Blank: "No instructions or offers · start empty",
} as const;

/** Reference step rail; "Save" is the Finish setup action and is complete once Packages shows. */
const STEPS = [
  { id: "profile", label: "Profile" },
  { id: "model", label: "Model" },
  { id: "credentials", label: "Credentials" },
  { id: "settings", label: "Settings" },
  { id: "grants", label: "Starter grants" },
  { id: "save", label: "Save" },
  { id: "packages", label: "Packages" },
] as const;

const STEP_HEADINGS = {
  profile: "Your workspace, your profile.",
  model: "Choose a model destination.",
  credentials: "Credentials stay with the runtime.",
  settings: "Set the everyday defaults.",
  grants: "Review starter grants.",
  packages: "Only add what you need.",
} as const;

/** The step action that leads reads as primary; skipping and cancelling recede; danger stays red. */
const BUTTON_VARIANTS: Readonly<Record<string, "primary" | "ghost" | "danger">> = {
  "Jump right in": "primary",
  "Finish setup": "primary",
  "Confirm import": "primary",
  "Confirm starter grants": "primary",
  "Choose model": "primary",
  "Browse optional packages": "primary",
  "Skip this step": "ghost",
  "Cancel import": "ghost",
  "Continue without more packages": "ghost",
  "Approve all (danger)": "danger",
};

export function createOnboarding(options: {
  initial: RemoteWorkspaceSnapshot;
  peer: RemoteProfilePeerWithTransfer & RemoteProfilePeerWithProviderBindings;
  commandPeer: Pick<RemoteProfilePeer, "setCommandApprovalMode">;
  pluginPeer?: PluginManagementPeer;
  onFinish(snapshot: RemoteWorkspaceSnapshot): void;
  importRoots?: { home?: string; project: string };
}) {
  const { peer } = options;
  let profileId = options.initial.runtime.profile.id;
  let step: "profile" | "model" | "credentials" | "settings" | "grants" | "packages" | "done" =
    "profile";
  let offer: StarterOffer | undefined;
  let pending = false;
  let disposed = false;
  let generation = 0;
  // A failed create/import call may still have created a profile; never repeat it blindly.
  let creationUnknown = false;
  const creationUnknownMessage =
    "Profile creation outcome unknown: a profile may have been created. Choose an existing profile below or check Profiles; SyPi did not retry.";
  let status = "";
  let importPreview: ExternalImportPreview | undefined;
  let importCandidates: readonly ImportCandidate[] | undefined;
  let importSource: ImportCandidate | undefined;
  let importScrollRow = 0;
  const importScrollId = allocateNodeId();
  const importScrollBinding = createActionBinding({
    commandId: "onboarding.import.scroll",
    title: "Scroll import preview",
    keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["ArrowDown"] }, { keys: ["Home"] }],
    pointerRoutes: [{ gesture: "scroll", button: null }],
  });
  // Step content scrolls so its actions below stay reachable in short terminals.
  let stepScrollRow = 0;
  const stepScrollId = allocateNodeId();
  const stepScrollBinding = createActionBinding({
    commandId: "onboarding.step.scroll",
    title: "Scroll setup step",
    keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["ArrowDown"] }, { keys: ["Home"] }],
    pointerRoutes: [{ gesture: "scroll", button: null }],
  });
  let packagePage: PluginsPage | undefined;
  let unsubscribePackages: (() => void) | undefined;
  let savedSnapshot: RemoteWorkspaceSnapshot | undefined;
  let browser: ReturnType<typeof createModelBrowser> | undefined;
  let unsubscribeBrowser: (() => void) | undefined;
  const path = new TextInputController({ maxLength: 4096 });
  const handlers = new Map<string, ViewAction>();
  const ids = new Map<string, string>();
  const modelDraftState = {
    unknownDrafts: new Set<string>(),
    pendingDrafts: new Set<string>(),
    onPendingSettled: () => refresh(),
  };
  const scrollActions: Record<string, ViewAction> = {
    "onboarding.import.scroll": (context) => {
      if (disposed || (!importPreview && !importCandidates)) return;
      const delta =
        context.inputRoute === "keyboard"
          ? context.key === "up"
            ? -1
            : context.key === "down"
              ? 1
              : 0
          : (context.pointer?.wheel?.deltaRow ?? context.pointer?.dy ?? 0);
      if (!Number.isFinite(delta)) return;
      importScrollRow = context.key === "home" ? 0 : Math.max(0, importScrollRow + delta);
      refresh();
    },
    "onboarding.step.scroll": (context) => {
      if (disposed) return;
      const delta =
        context.inputRoute === "keyboard"
          ? context.key === "up"
            ? -1
            : context.key === "down"
              ? 1
              : 0
          : (context.pointer?.wheel?.deltaRow ?? context.pointer?.dy ?? 0);
      if (!Number.isFinite(delta)) return;
      stepScrollRow = context.key === "home" ? 0 : Math.max(0, stepScrollRow + delta);
      refresh();
    },
  };
  const refresh = () => {
    if (!disposed) source.invalidate();
  };
  function closeBrowser() {
    unsubscribePackages?.();
    unsubscribePackages = undefined;
    packagePage?.dispose();
    packagePage = undefined;
    unsubscribeBrowser?.();
    unsubscribeBrowser = undefined;
    browser?.dispose();
    browser = undefined;
  }
  function advance(next: typeof step) {
    closeBrowser();
    step = next;
    stepScrollRow = 0;
    generation++;
    handlers.clear();
    status = "";
  }
  async function choose(starter?: Starter) {
    if (creationUnknown) return;
    let result: Awaited<ReturnType<typeof peer.createProfile>>;
    try {
      result = await peer.createProfile(starter ?? "Blank", starter);
    } catch (error) {
      if (refusedBeforeCreation(error))
        throw new Error(`Profile creation refused: ${error.message}. Nothing was created.`, {
          cause: error,
        });
      creationUnknown = true;
      throw new Error(creationUnknownMessage, { cause: error });
    }
    if (result.status !== "created")
      throw new Error("Profile creation was refused; choose a different name in Profiles.");
    profileId = result.profile.id;
    await peer.selectProfile(profileId);
    await peer.loadDraft(profileId);
    if (starter) offer = await peer.getStarterOffer(profileId);
    advance("model");
  }
  async function finish(skipPackages = false) {
    if (
      modelDraftState.pendingDrafts.has(profileId) ||
      modelDraftState.unknownDrafts.has(profileId)
    )
      throw new Error(
        "Model selection is still pending or unconfirmed; use Read back draft in the model browser.",
      );
    await peer.loadDraft(profileId);
    const saved = await peer.saveDraft(profileId);
    if (saved.status !== "saved")
      throw new Error("Profile settings could not be saved; review the draft in Profiles.");
    const snapshot = await peer.selectProfile(profileId);
    if (options.pluginPeer && !skipPackages) {
      savedSnapshot = snapshot;
      advance("packages");
    } else {
      advance("done");
      options.onFinish(snapshot);
    }
  }
  async function importFile(external = false, selected?: ImportCandidate) {
    importPreview = undefined;
    importSource = selected;
    importScrollRow = 0;
    if (external) {
      const externalPreview = selected
        ? await previewImportCandidate(selected)
        : await previewExternalImport(path.snapshot.value);
      const checked = await peer.previewProfileImport(
        externalPreview.document,
        externalPreview.servers,
      );
      importPreview = {
        ...externalPreview,
        document: checked.document,
        unsupported: [
          ...externalPreview.unsupported,
          ...checked.warnings.map(profileTransferWarningText),
        ],
      };
    } else {
      let file;
      let value: unknown;
      try {
        file = await open(path.snapshot.value, "r");
        const info = await file.stat();
        if (!info.isFile() || info.size > 1_048_576) throw new Error("size");
        value = JSON.parse(await file.readFile("utf8"));
      } catch {
        throw new Error(
          "Import failed. Import file path: choose a readable UTF-8 JSON file at most 1 MiB, in sypi-core-profile version 1 format. Fix JSON syntax in a separate copy. Source unchanged.",
        );
      } finally {
        await file?.close();
      }
      const preview = await peer.previewProfileImport(parsePortableCoreProfile(value));
      importPreview = {
        document: preview.document,
        servers: [],
        mapped: ["appearance → appearance", "instructions.text → instructions.text"],
        unsupported: [
          "skills require rebinding",
          ...preview.warnings.map(profileTransferWarningText),
        ],
        secretReferences: ["Credentials and permissions are never imported"],
      };
    }
    status = "Import preview · Source unchanged · Nothing committed";
  }
  async function confirmImport() {
    const preview = importPreview;
    if (!preview || creationUnknown) return;
    let imported: Awaited<ReturnType<typeof peer.importProfile>>;
    try {
      imported = await peer.importProfile(preview.document, "Imported", preview.servers);
    } catch (error) {
      if (refusedBeforeCreation(error))
        throw new Error(
          `Import refused: ${error.message}. Nothing was created; cancel or fix the source.`,
          { cause: error },
        );
      creationUnknown = true;
      importPreview = undefined;
      throw new Error(creationUnknownMessage, { cause: error });
    }
    profileId = imported.profile.id;
    // Servers remain disabled until separately reviewed in MCP settings.
    for (const server of preview.servers) {
      const settings = await peer.getMcpSettings(profileId);
      const result = await peer.setMcpSettings(profileId, "profile", settings.revision, server);
      if (result.status === "conflict")
        throw new Error(
          "MCP settings changed; review the imported profile in Settings before enabling servers.",
        );
    }
    importPreview = undefined;
    await peer.selectProfile(profileId);
    await peer.loadDraft(profileId);
    advance("model");
  }
  const source = createReactView({
    initialState: 0,
    controllers: { path },
    render: (_state, context) => {
      handlers.clear();
      const columns = Math.max(1, Math.min(context.viewport.columns, STAGE_WIDTH) - 2);
      const paragraph = (text: string, key = text, className = "") => (
        <RichText
          key={key}
          columns={columns}
          wrap
          gap={0}
          className={className}
          blocks={[{ kind: "paragraph", text }]}
        />
      );
      // An open import preview owns its own growing scroll area, so it is not nested in another.
      const stepBody = (children: ReactNode) =>
        importPreview ? (
          children
        ) : (
          <ScrollArea
            followEnd={false}
            id={stepScrollId}
            offsetRow={stepScrollRow}
            scrollCommandId="onboarding.step.scroll"
            bindings={[stepScrollBinding]}
            label="Setup step"
            className="col grow min-h-0 w-full"
          >
            <Stack direction="column" gap={1} className="col w-full">
              {children}
            </Stack>
          </ScrollArea>
        );
      const register = (identity: string, action: () => void | Promise<void>) => {
        const key = `${generation}:${identity}`;
        let id = ids.get(key);
        if (!id) {
          id = allocateNodeId();
          ids.set(key, id);
        }
        const captured = generation;
        const commandId = `onboarding.activate.${commandSegment(identity)}`;
        handlers.set(commandId, async () => {
          if (pending || disposed || captured !== generation) return;
          pending = true;
          refresh();
          try {
            await action();
          } catch (error) {
            status = error instanceof Error ? error.message : "Setup failed; retry or skip.";
          } finally {
            pending = false;
            refresh();
          }
        });
        return { key, id, commandId };
      };
      const button = (label: string, action: () => void | Promise<void>, identity = label) => {
        const { key, id, commandId } = register(identity, action);
        return (
          <Button
            key={key}
            id={id}
            commandId={commandId}
            label={label}
            disabled={pending}
            variant={BUTTON_VARIANTS[identity] ?? "secondary"}
            style={{
              layout: {
                ...ONE_ROW_BUTTON.style.layout,
                width: { kind: "cells", value: label.length + 4 },
                textAlign: "center",
              },
            }}
          >
            {label}
          </Button>
        );
      };
      const card = radioCardVariants();
      const starterCard = (starter: (typeof STARTERS)[number], index: number) => {
        const half = Math.floor((columns - 1) / 2);
        const width = index % 2 === 0 ? half : columns - 1 - half;
        const { key, id, commandId } = register(starter, () =>
          starter === "Blank" ? choose() : choose(starter),
        );
        return (
          <Button
            key={key}
            id={id}
            commandId={commandId}
            label={starter}
            disabled={pending}
            variant="ghost"
            className={card.root}
            style={{
              layout: { direction: "column", gap: 0, width: { kind: "cells", value: width } },
            }}
          >
            <Text className={card.indicator} text={`○ ${starter}`} />
            <Text className={card.description} text={STARTER_SUMMARY[starter]} />
          </Button>
        );
      };
      const profiles = peer.listProfiles().filter((profile) => profile.id !== profileId);
      const stepNumber =
        step === "packages"
          ? 6
          : Math.max(
              0,
              STEPS.findIndex((entry) => entry.id === step),
            );
      return (
        <OwnActions resolve={(commandId) => scrollActions[commandId] ?? handlers.get(commandId)}>
          <Stack direction="column" gap={0} className="col w-full h-full bg-canvas">
            <CenteredStage maxWidth={STAGE_WIDTH} label="Setup" className="h-full">
              <Stack direction="column" gap={1} className="col w-full h-full bg-canvas p-1">
                <Stack direction="row" gap={1} className="row items-center">
                  <Text className="fg-focus bold" text="◇" />
                  <Text className="bold" text="Welcome to SyPi" />
                  <Text className="fg-muted" text="guided first run · every step is optional" />
                </Stack>
                <Stack direction="column" gap={1} className="col">
                  <Stepper steps={STEPS} current={stepNumber} />
                  <Stack direction="column" gap={0} className="col">
                    <Text
                      className="fg-focus bold"
                      text={STEP_HEADINGS[step as keyof typeof STEP_HEADINGS] ?? ""}
                    />
                  </Stack>
                </Stack>
                {stepBody(
                  <>
                    {step === "profile" && !importPreview ? (
                      <>
                        {paragraph(
                          options.initial.onboarding === "profile-deleted"
                            ? "Your last-used profile was deleted. The fallback has no credential binding. Select a profile or create a new one; no other profile's credentials are borrowed."
                            : "Choose your first profile. Starters do not grant permissions without your confirmation. Profile configuration isolation is not OS filesystem isolation.",
                        )}
                        {options.initial.onboarding === "profile-deleted" || creationUnknown
                          ? profiles.map((profile) =>
                              button(
                                `Use ${profile.label}${profiles.some((other) => other.id !== profile.id && other.label === profile.label) ? ` (${profile.id})` : ""}`,
                                async () => {
                                  profileId = profile.id;
                                  await peer.selectProfile(profileId);
                                  await peer.loadDraft(profileId);
                                  advance("model");
                                },
                                `profile:${profile.id}`,
                              ),
                            )
                          : null}
                        {creationUnknown ? null : (
                          <>
                            <Stack direction="column" gap={0} className="col w-full">
                              <Stack direction="row" gap={1} className="row w-full">
                                {STARTERS.slice(0, 2).map((starter, index) =>
                                  starterCard(starter, index),
                                )}
                              </Stack>
                              <Stack direction="row" gap={1} className="row w-full">
                                {STARTERS.slice(2).map((starter, index) =>
                                  starterCard(starter, index),
                                )}
                              </Stack>
                            </Stack>
                            <Stack direction="column" gap={0} className="col w-full">
                              <Text className="bold" text="Or import an existing configuration" />
                              <Input
                                label="Import file path"
                                placeholder="/path/to/profile.json"
                                controller={path}
                                disabled={pending}
                                style={{
                                  layout: { height: { kind: "cells", value: 3 } },
                                }}
                              />
                            </Stack>
                            <Stack direction="row" gap={1} className="row">
                              {button("Import file", () => importFile())}
                              {button("Preview external configuration", () => importFile(true))}
                              {button("Discover import candidates", async () => {
                                importCandidates = await discoverImportCandidates({
                                  home: options.importRoots?.home ?? homedir(),
                                  project: options.importRoots?.project ?? process.cwd(),
                                });
                                status = importCandidates.length
                                  ? "Select a source to preview. Nothing imported."
                                  : "No standard configuration files found.";
                              })}
                            </Stack>
                            {importCandidates?.length ? (
                              <ScrollArea
                                followEnd={false}
                                id={importScrollId}
                                offsetRow={importScrollRow}
                                scrollCommandId="onboarding.import.scroll"
                                bindings={[importScrollBinding]}
                                label="Discovered import sources"
                                style={{
                                  layout: { height: { kind: "cells", value: 6 } },
                                }}
                              >
                                {importCandidates.map((candidate) =>
                                  button(
                                    `${candidate.product} · ${candidate.shape} · ${candidate.version} · ${candidate.status} · ${candidate.path}`,
                                    () => importFile(true, candidate),
                                    `candidate:${candidate.path}`,
                                  ),
                                )}
                              </ScrollArea>
                            ) : null}
                            {paragraph(
                              "Choose an instruction text file, settings JSON or skills directory. JSON provider/model settings, permission requests, hooks and agents are inert review proposals only: configure separately. Instructions and disabled MCP definitions can be copied. Scripts/assets are unsupported; credentials require separate explicit import through Provider login.",
                              undefined,
                              "fg-muted",
                            )}
                          </>
                        )}
                      </>
                    ) : null}
                    {step === "profile" && importPreview ? (
                      <>
                        {paragraph("Import preview · Nothing committed · Source unchanged")}
                        <ScrollArea
                          followEnd={false}
                          id={importScrollId}
                          offsetRow={importScrollRow}
                          scrollCommandId="onboarding.import.scroll"
                          bindings={[importScrollBinding]}
                          label="Import mapped and unsupported fields"
                          className="col grow min-h-0 w-full"
                        >
                          {importSource
                            ? paragraph(
                                `Source: ${importSource.product} · ${importSource.shape} · ${importSource.version} · ${importSource.path}`,
                              )
                            : null}
                          {paragraph(`Mapped: ${importPreview.mapped.join("; ") || "none"}`)}
                          {paragraph(
                            `Appearance: ${JSON.stringify(importPreview.document.appearance)}`,
                          )}
                          {paragraph(`Instructions: ${importPreview.document.instructions.text}`)}
                          {importPreview.servers.map((server) =>
                            paragraph(`MCP: ${JSON.stringify(server)}`, server.id),
                          )}
                          {importPreview.document.context
                            ? paragraph(
                                `Context: ${JSON.stringify(importPreview.document.context)}`,
                              )
                            : null}
                          {paragraph(
                            `Unsupported: ${importPreview.unsupported.join("; ") || "none"}`,
                          )}
                          {paragraph(
                            `Secrets not copied: ${importPreview.secretReferences.join("; ") || "none detected; review source before confirming"}`,
                          )}
                        </ScrollArea>
                        {button("Confirm import", confirmImport)}
                        {button("Cancel import", () => {
                          importPreview = undefined;
                          status = "Import cancelled. Source unchanged.";
                        })}
                      </>
                    ) : null}
                    {step === "model" ? (
                      <>
                        {paragraph(
                          "Choose model to open the model browser, then Provider login to add a subscription or API-key account. Explicitly select its account/model binding after login; reported model IDs do not grant access.",
                        )}
                        {button("Choose model", () => {
                          const invoker = ids.get(`${generation}:Choose model`);
                          if (!invoker) return;
                          browser = createModelBrowser(
                            peer,
                            () => ({
                              profileId,
                              sessionId: profileId,
                              generation,
                              open: !disposed && step === "model",
                              connected: true,
                            }),
                            () => {
                              closeBrowser();
                              refresh();
                            },
                            invoker,
                            modelDraftState,
                          );
                          unsubscribeBrowser = browser.source.subscribe(refresh);
                          void browser.refreshBindings();
                        })}
                        {button("Continue to credentials", () => advance("credentials"))}
                      </>
                    ) : null}
                    {step === "credentials" ? (
                      <>
                        {paragraph(
                          "Credentials stay in the runtime, never in a profile export. Provider login in the model browser accepts masked API keys or subscription login codes and saves token sets in a private 0600 JSON file in the runtime home (file permissions only, not encryption or a keychain). Profiles hold random credential IDs. CLI --provider-key-env bindings remain memory-only. No account or billing route is silently selected.",
                        )}
                        {button("Review key reference", () => advance("model"))}
                        {button("Continue to common settings", () => advance("settings"))}
                      </>
                    ) : null}
                    {step === "settings" ? (
                      <>
                        {paragraph(
                          "Common settings · Always ask is the default. Auto-approve uses an independent reviewer and falls back to human approval when unavailable. Approve all (danger) skips per-command review, not permission checks.",
                        )}
                        <Stack direction="row" gap={1} className="row">
                          {button("Always ask", async () => {
                            await options.commandPeer.setCommandApprovalMode("always-ask");
                            status = "Approval mode: Always ask";
                          })}
                          {button("Auto-approve", async () => {
                            await options.commandPeer.setCommandApprovalMode("auto-approve");
                            status = "Approval mode: Auto-approve";
                          })}
                          {button("Approve all (danger)", async () => {
                            await options.commandPeer.setCommandApprovalMode("approve-all");
                            status = "Approval mode: Approve all (danger)";
                          })}
                        </Stack>
                        <Stack direction="row" gap={1} className="row">
                          {button("Light theme", async () => {
                            await peer.setAppearanceTheme(profileId, "light");
                            status = "Theme: light";
                          })}
                          {button("Dark theme", async () => {
                            await peer.setAppearanceTheme(profileId, "dark");
                            status = "Theme: dark";
                          })}
                        </Stack>
                        {button("Continue to starter grants", () => advance("grants"))}
                      </>
                    ) : null}
                    {step === "grants" ? (
                      <>
                        {offer ? (
                          <>
                            {paragraph(`Starter ${offer.starter}`)}
                            {paragraph(`Requested: ${JSON.stringify(offer.selectors)}`)}
                            {paragraph(`Risk: ${offer.risk}`)}
                            {paragraph("Effective local grants: none until explicit confirmation.")}
                          </>
                        ) : (
                          paragraph(
                            "No starter grants requested. Configure permissions later in Profiles → Permissions → Grants.",
                          )
                        )}
                        {offer
                          ? button("Confirm starter grants", async () => {
                              const current = offer;
                              if (current) {
                                await peer.confirmStarter(current);
                                offer = undefined;
                                status =
                                  "Starter grants confirmed. Review or revoke in Permissions → Grants.";
                              }
                            })
                          : null}
                        {button("Finish setup", () => finish())}
                      </>
                    ) : null}
                    {step === "packages" ? (
                      <>
                        {paragraph(
                          "Setup saved. Optional packages · No SyPi account · Local catalog only. Nothing is installed without review and explicit approval.",
                        )}
                        {button("Browse optional packages", () => {
                          const invokerId = ids.get(`${generation}:Browse optional packages`);
                          if (!options.pluginPeer || !invokerId) return;
                          closeBrowser();
                          packagePage = createPluginsPage({
                            peer: options.pluginPeer,
                            connected: () => !disposed && step === "packages",
                            invokerId,
                            initialView: "browse",
                            onClose: () => {
                              closeBrowser();
                              refresh();
                            },
                          });
                          unsubscribePackages = packagePage.source.subscribe(refresh);
                          void packagePage.refresh();
                        })}
                        {button("Continue without more packages", () => {
                          if (!savedSnapshot) return;
                          const snapshot = savedSnapshot;
                          advance("done");
                          options.onFinish(snapshot);
                        })}
                      </>
                    ) : null}
                    {step !== "profile" && step !== "model" && step !== "packages"
                      ? button("Review model selection", () => advance("model"))
                      : null}
                  </>,
                )}
                {status ? (
                  <Stack direction="column" gap={0} className="col">
                    {paragraph(status)}
                  </Stack>
                ) : null}
                <ActionBar
                  columns={columns}
                  end={
                    <>
                      {button("Skip this step", async () => {
                        if (step === "profile") advance("model");
                        else if (step === "model") advance("credentials");
                        else if (step === "credentials") advance("settings");
                        else if (step === "settings") advance("grants");
                        else if (step === "packages" && savedSnapshot) {
                          const snapshot = savedSnapshot;
                          advance("done");
                          options.onFinish(snapshot);
                        } else await finish();
                      })}
                      {button("Jump right in", () => finish(true))}
                    </>
                  }
                />
                {packagePage ? (
                  <packagePage.source.Component />
                ) : browser ? (
                  <browser.source.Component />
                ) : null}
              </Stack>
            </CenteredStage>
          </Stack>
        </OwnActions>
      );
    },
  });
  return {
    source,
    isActive: () => step !== "done" && !disposed,
    dispose() {
      disposed = true;
      handlers.clear();
      closeBrowser();
      source.dispose();
      path.dispose();
    },
  };
}
