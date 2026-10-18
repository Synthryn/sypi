/** @jsxImportSource sytui */

import {
  createAppSource,
  createControllerSource,
  createInputRef,
  type UIActionContext,
  type UIElement,
} from "sytui";
import { collectSceneNodeIds } from "@sytui/jsx";
import {
  AppShell,
  Button,
  ConfirmDialog,
  Dialog,
  Input,
  List,
  ListController,
  Panel,
  RichText,
  Select,
  Stack,
  StatusBar,
  Switch,
  Text,
  TextInputController,
  cx,
  createActionBinding,
  dispatchControllerAction,
} from "sytui/ui";
import type {
  ProfileDraftAuthReferencesDetachResult,
  ProfileDraftAuthReferencesFollowResult,
  ProfileDraftAuthReferencesFreezeResult,
  ProfileDraftAppearanceFreezeResult,
  ProfileDraftAppearanceDetachResult,
  ProfileDraftAppearanceFollowResult,
  ProfileDraftPluginConfigurationDetachResult,
  ProfileDraftPluginConfigurationFollowResult,
  ProfileDraftPluginConfigurationFreezeResult,
  ProfileDraftInstructionsDetachResult,
  ProfileDraftInstructionsFollowResult,
  ProfileDraftInstructionsFreezeResult,
  ProfileDraftSkillsFollowResult,
  ProfileDraftSkillsFreezeResult,
  ProfileDraftSkillsDetachResult,
  ProfileDraftCopyResult,
  ProfileDraftCreateResult,
  ProfileDraftNameResult,
  ProfileDraftSaveResult,
} from "../../../../packages/runtime/src/profiles/drafts.ts";
import type {
  FieldProvenance,
  ResolvedProfile,
} from "../../../../packages/runtime/src/profiles/resolve.ts";
import {
  APPEARANCE_COLOR_ROLES,
  type AppearanceColorRole,
  type AppearanceSettingName,
  type OptionalAppearanceSettings,
} from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import type {
  RemoteProfilePeer,
  RemoteProfilePeerWithProviderBindings,
  RemoteWorkspaceSnapshot,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  appearanceTextColor,
  colorContrastRatio,
  displayAppearanceText,
  type PresentationPalette,
} from "../presentation/select.ts";
import { NAMED_APPEARANCE_PRESETS, type NamedAppearancePresetName } from "../presentation/full.tsx";
import { createModelBrowser, type ModelDraftState } from "../providers/model-browser.tsx";
import { createMcpSettingsEditor } from "../mcp/settings-editor.tsx";
import { allocateNodeId } from "../presentation/node-id.ts";

export interface ProfileEditorIdentity {
  readonly id: string;
  readonly label: string;
}

export interface ProfileAppearancePreview {
  readonly profileId: string;
  readonly theme: string;
  readonly settings: OptionalAppearanceSettings;
}

export interface ProfileEditorPeer {
  openWorkspace?: RemoteProfilePeer["openWorkspace"];
  listReportedModels?: RemoteProfilePeerWithProviderBindings["listReportedModels"];
  getMcpSettings?: RemoteProfilePeer["getMcpSettings"];
  setMcpSettings?: RemoteProfilePeer["setMcpSettings"];
  clearMcpSettings?: RemoteProfilePeer["clearMcpSettings"];
  openDraft(profileId: string): void;
  loadDraft?(profileId: string): Promise<ResolvedProfile>;
  resolveDraft(profileId: string): ResolvedProfile;
  getDraftName?(profileId: string): string | undefined;
  updateDraftName?(
    profileId: string,
    displayName: string,
  ): ProfileDraftNameResult | Promise<ProfileDraftNameResult>;
  hasUnsavedChanges(profileId: string): boolean | Promise<boolean>;
  setAppearanceTheme(profileId: string, theme: "light" | "dark"): void | Promise<void>;
  setAppearanceSettings?(
    profileId: string,
    patch: {
      readonly updates?: OptionalAppearanceSettings;
      readonly clear?: readonly AppearanceSettingName[];
    },
  ): Promise<ResolvedProfile>;
  getAuthReferencesSourceKind?(profileId: string): "follow" | "snapshot" | "none" | undefined;
  getAuthReferencesFollowSourceId?(profileId: string): string | undefined;
  setAuthReferencesFollowSource?(
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftAuthReferencesFollowResult | Promise<ProfileDraftAuthReferencesFollowResult>;
  freezeFollowedAuthReferences?(
    profileId: string,
  ): ProfileDraftAuthReferencesFreezeResult | Promise<ProfileDraftAuthReferencesFreezeResult>;
  detachAuthReferencesSource?(
    profileId: string,
  ): ProfileDraftAuthReferencesDetachResult | Promise<ProfileDraftAuthReferencesDetachResult>;
  listProfiles?(): readonly ProfileEditorIdentity[];
  profileCommandId?(profileId: string): string;
  selectProfile?(profileId: string): Promise<RemoteWorkspaceSnapshot>;
  listProviderBindings?: RemoteProfilePeerWithProviderBindings["listProviderBindings"];
  selectProviderBinding?: RemoteProfilePeerWithProviderBindings["selectProviderBinding"];
  getAppearanceSourceKind?(profileId: string): "follow" | "snapshot" | "none" | undefined;
  getAppearanceFollowSourceId?(profileId: string): string | undefined;
  setAppearanceFollowSource?(
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftAppearanceFollowResult | Promise<ProfileDraftAppearanceFollowResult>;
  freezeFollowedAppearance?(
    profileId: string,
  ): ProfileDraftAppearanceFreezeResult | Promise<ProfileDraftAppearanceFreezeResult>;
  detachAppearanceSource?(
    profileId: string,
  ): ProfileDraftAppearanceDetachResult | Promise<ProfileDraftAppearanceDetachResult>;
  getPluginConfigurationSourceKind?(profileId: string): "follow" | "snapshot" | "none" | undefined;
  getPluginConfigurationFollowSourceId?(profileId: string): string | undefined;
  setPluginConfigurationFollowSource?(
    profileId: string,
    sourceProfileId: string,
  ):
    | ProfileDraftPluginConfigurationFollowResult
    | Promise<ProfileDraftPluginConfigurationFollowResult>;
  freezeFollowedPluginConfiguration?(
    profileId: string,
  ):
    | ProfileDraftPluginConfigurationFreezeResult
    | Promise<ProfileDraftPluginConfigurationFreezeResult>;
  detachPluginConfigurationSource?(
    profileId: string,
  ):
    | ProfileDraftPluginConfigurationDetachResult
    | Promise<ProfileDraftPluginConfigurationDetachResult>;
  getSkillsSourceKind?(profileId: string): "follow" | "snapshot" | "none" | undefined;
  getSkillsFollowSourceId?(profileId: string): string | undefined;
  setSkillsSelection?(profileId: string, selectedSkillIds: readonly string[]): void | Promise<void>;
  clearSkillsSelection?(profileId: string): void | Promise<void>;
  setSkillsFollowSource?(
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftSkillsFollowResult | Promise<ProfileDraftSkillsFollowResult>;
  freezeFollowedSkills?(
    profileId: string,
  ): ProfileDraftSkillsFreezeResult | Promise<ProfileDraftSkillsFreezeResult>;
  detachSkillsSource?(
    profileId: string,
  ): ProfileDraftSkillsDetachResult | Promise<ProfileDraftSkillsDetachResult>;
  getInstructionsSourceKind?(profileId: string): "follow" | "snapshot" | "none" | undefined;
  getInstructionsFollowSourceId?(profileId: string): string | undefined;
  setInstructionsText?(profileId: string, text: string): void | Promise<void>;
  setInstructionsFollowSource?(
    profileId: string,
    sourceProfileId: string,
  ): ProfileDraftInstructionsFollowResult | Promise<ProfileDraftInstructionsFollowResult>;
  freezeFollowedInstructions?(
    profileId: string,
  ): ProfileDraftInstructionsFreezeResult | Promise<ProfileDraftInstructionsFreezeResult>;
  detachInstructionsSource?(
    profileId: string,
  ): ProfileDraftInstructionsDetachResult | Promise<ProfileDraftInstructionsDetachResult>;
  revertAppearanceTheme?(profileId: string): boolean | Promise<boolean>;
  discardDraft(profileId: string): boolean | Promise<boolean>;
  saveDraft(profileId: string): ProfileDraftSaveResult | Promise<ProfileDraftSaveResult>;
  createProfile(displayName: string): ProfileDraftCreateResult | Promise<ProfileDraftCreateResult>;
  deleteProfile?(
    profileId: string,
  ): void | RemoteWorkspaceSnapshot | Promise<void | RemoteWorkspaceSnapshot>;
  saveDraftAsCopy(
    sourceProfileId: string,
    displayName: string,
  ): ProfileDraftCopyResult | Promise<ProfileDraftCopyResult>;
}

type ConfiguredProviderBinding = Awaited<
  ReturnType<RemoteProfilePeerWithProviderBindings["listProviderBindings"]>
>[number];

interface ProviderBindingChoice {
  readonly id: string;
  readonly label: string;
  readonly binding: ConfiguredProviderBinding;
}

function themeValue(profile: ResolvedProfile | null): string {
  const value = profile?.sections.appearance.values["theme"];
  return typeof value === "string" ? value : "unavailable";
}

function optionalAppearanceSettings(profile: ResolvedProfile | null): OptionalAppearanceSettings {
  if (!profile) return {};
  const values = profile.sections.appearance.values;
  const settings: {
    colors?: Partial<Record<AppearanceColorRole, string>>;
    contrast?: "normal" | "high";
    spacing?: "compact" | "comfortable";
    textDisplay?: "unicode" | "ascii";
  } = {};
  const colorsValue = values["colors"];
  if (colorsValue !== null && typeof colorsValue === "object" && !Array.isArray(colorsValue)) {
    const colors: Partial<Record<AppearanceColorRole, string>> = {};
    for (const role of APPEARANCE_COLOR_ROLES) {
      const value = (colorsValue as Record<string, unknown>)[role];
      if (typeof value === "string" && /^#[\da-f]{6}$/iu.test(value)) colors[role] = value;
    }
    if (Object.keys(colors).length > 0) settings.colors = colors;
  }
  const contrast = values["contrast"];
  if (contrast === "normal" || contrast === "high") settings.contrast = contrast;
  const spacing = values["spacing"];
  if (spacing === "compact" || spacing === "comfortable") settings.spacing = spacing;
  const textDisplay = values["textDisplay"];
  if (textDisplay === "unicode" || textDisplay === "ascii") settings.textDisplay = textDisplay;
  return settings;
}

function appearanceColor(profile: ResolvedProfile | null, role: AppearanceColorRole): string {
  return optionalAppearanceSettings(profile).colors?.[role] ?? "";
}

function hasLocalAppearanceOverride(
  identity: ProfileEditorIdentity,
  profile: ResolvedProfile | null,
  path: string,
): boolean {
  const source = profile?.sections.appearance.provenance[path];
  return source?.profileId === identity.id && (source.kind === "saved" || source.kind === "draft");
}

function lowContrastWarning(
  role: AppearanceColorRole,
  value: string,
  palette: PresentationPalette | undefined,
): string | undefined {
  if (!palette) return undefined;
  if (role === "ink") {
    const ratio = colorContrastRatio(value, palette.coral);
    return ratio !== undefined && ratio < 4.5
      ? `Low contrast ${ratio.toFixed(1)}:1 for ink on coral; stored color stays unchanged`
      : undefined;
  }
  if (role === "muted") {
    const backgrounds = [
      ["canvas", palette.canvas],
      ["surface", palette.surface],
      ["raised", palette.raised],
    ] as const;
    const lowestContrast = backgrounds
      .flatMap(([background, color]) => {
        const ratio = colorContrastRatio(value, color);
        return ratio !== undefined && ratio < 4.5 ? [{ background, ratio }] : [];
      })
      .toSorted((left, right) => left.ratio - right.ratio)[0];
    return lowestContrast
      ? `Low contrast ${lowestContrast.ratio.toFixed(1)}:1 for ${role} on ${lowestContrast.background}; stored color stays unchanged`
      : undefined;
  }
  const pair: readonly [string, string, number] = (() => {
    switch (role) {
      case "canvas":
        return [palette.mist, value, 4.5];
      case "surface":
      case "raised":
        return [palette.mist, value, 4.5];
      case "indigo":
        return [palette.selectionForeground, value, 4.5];
      case "mist":
        return [value, palette.indigo, 4.5];
      case "coral":
        return [palette.actionForeground, value, 4.5];
      case "border":
        return [value, palette.surface, 3];
    }
  })();
  const ratio = colorContrastRatio(pair[0], pair[1]);
  return ratio !== undefined && ratio < pair[2]
    ? `Low contrast ${ratio.toFixed(1)}:1 for ${role}; stored color stays unchanged`
    : undefined;
}

function instructionsValue(profile: ResolvedProfile | null): string {
  const value = profile?.sections.instructions.values["text"];
  return typeof value === "string" ? value : "";
}

function sourceLabel(identity: ProfileEditorIdentity, source: FieldProvenance | undefined): string {
  if (!source) return "unavailable";
  if (source.profileId === null) return source.kind === "configured" ? "configured" : "built-in";
  if (source.profileId !== identity.id) return `inherited from ${source.profileId}`;
  return source.kind === "draft" ? "temporary draft" : "saved here";
}

function sourceText(
  identity: ProfileEditorIdentity,
  source: FieldProvenance | undefined,
  columns: number,
  compact: boolean,
): string {
  const label = sourceLabel(identity, source);
  if (!compact || label.length + "Source: ".length <= columns - 2) return `Source: ${label}`;
  if (!source || source.profileId === null || source.profileId === identity.id)
    return `Source: ${label}`;
  const short = `Source: from ${source.profileId}`;
  return short.length <= columns - 2 ? short : `Source: from\n${source.profileId}`;
}

function sectionSourceLabel(
  kind: "follow" | "snapshot" | "none" | undefined,
  profileId: string | undefined,
): string {
  if (kind === "follow")
    return profileId === undefined ? "follow source unavailable" : `follow ${profileId}`;
  if (kind === "snapshot") return "frozen snapshot";
  return kind === "none" ? "local / configured" : "unavailable";
}

function pluginConfigurationProvenanceBlocks(
  profile: ResolvedProfile | null,
  compact: boolean,
): readonly { readonly kind: "paragraph"; readonly text: string }[] {
  const provenance = profile?.sections.pluginConfiguration.provenance;
  if (!provenance) return [{ kind: "paragraph", text: "Plugin provenance unavailable" }];
  const namespaces = Object.entries(provenance)
    .filter(([path]) => path.startsWith("/") && !path.slice(1).includes("/"))
    .toSorted(([left], [right]) => left.localeCompare(right));
  if (namespaces.length === 0)
    return [{ kind: "paragraph", text: "No plugin namespaces configured" }];
  return namespaces.flatMap(([path, source]) => {
    const name = path.slice(1).replace(/~1/gu, "/").replace(/~0/gu, "~");
    return authReferenceProvenanceBlocks(name, source, compact);
  });
}

function authReferenceProvenanceBlocks(
  label: string,
  source: FieldProvenance | undefined,
  compact = false,
): readonly { readonly kind: "paragraph"; readonly text: string }[] {
  if (!source) return [{ kind: "paragraph", text: `${label}: unavailable` }];
  if (compact) return [{ kind: "paragraph", text: `${label}: ${source.kind}` }];
  const owner = source.profileId ?? "configured";
  const state = source.state === "removed" ? " · removed" : "";
  return [
    { kind: "paragraph", text: `${label}: ${source.kind}` },
    { kind: "paragraph", text: `${owner} @ ${source.revision}${state}` },
  ];
}

function followSourceRejection(reason: unknown): string {
  switch (reason) {
    case "missing-source":
      return "Source missing";
    case "deleted-source":
      return "Source deleted";
    case "unavailable-source":
      return "Source unavailable";
    case "identity-mismatch":
      return "Source identity mismatch";
    case "cycle":
      return "Source cycle rejected";
    case "invalid-draft":
      return "Source rejected";
    default:
      return "Source rejected";
  }
}

function hasLocalThemeOverride(
  identity: ProfileEditorIdentity,
  profile: ResolvedProfile | null,
): boolean {
  const source = profile?.sections.appearance.provenance["/theme"];
  return source?.profileId === identity.id && (source.kind === "saved" || source.kind === "draft");
}

export function createProfileEditor(
  initial: ProfileEditorIdentity,
  peer: ProfileEditorPeer,
  onClose: () => void,
  onProfileSelected?: (snapshot: RemoteWorkspaceSnapshot) => void,
  onProfilesChanged?: (snapshot?: RemoteWorkspaceSnapshot) => void,
  isConnected: () => boolean = () => true,
  getPalette?: () => PresentationPalette | undefined,
  modelDraftState: ModelDraftState = { unknownDrafts: new Set(), pendingDrafts: new Set() },
  renderTaskControls?: (columns: number) => UIElement,
  getSettingsOwner?: () => string,
) {
  type SettingsDialog = "models" | "mcp";
  let settingsDialog: SettingsDialog | undefined;
  let settingsGeneration = 0;
  let settingsOpening = false;
  let settingsRevision = -1;
  let settingsProfileId = "";
  let settingsSessionId = "";
  let settingsOwner: string | undefined;
  let models: ReturnType<typeof createModelBrowser> | undefined;
  let mcp: ReturnType<typeof createMcpSettingsEditor> | undefined;
  let unsubscribeModels: (() => void) | undefined;
  let unsubscribeMcp: (() => void) | undefined;
  let settingsColumns = 80;
  let settingsEditableProfile = initial.id;
  let settingsEditableRevision = 0;
  let settingsControlIds = {
    models: allocateNodeId(),
    mcp: allocateNodeId(),
    back: allocateNodeId(),
  };
  let settingsOrigins: readonly Readonly<{ commandId: string; nodeId: string }>[] = [];
  const profileControlIds = new Map<string, string>();
  const profilePromptIds = new Map<string, string>();
  let profileOriginScope: string | undefined;
  let profilePromptScope: string | undefined;
  let profileOriginsAvailability: string | undefined;
  let profilePromptGeneration = 0;
  let profileOrigins: readonly Readonly<{ commandId: string; nodeId: string }>[] = [];
  let identity = initial;
  let resolved: ResolvedProfile | null = null;
  let status = "Temporary preview · Save to publish";
  let selectionRevision = 0;
  let saving = false;
  let disposed = false;
  let closed = false;
  let closePromptOpen = false;
  let closeStatus = "";
  let deletePromptOpen = false;
  let deletePromptProfileId: string | null = null;
  let deletePromptRevision = -1;
  let profilesOpen = false;
  let profileState: "available" | "pending" | "deleted" | "unknown" = "available";
  let appearanceSourceError: string | undefined;
  let authReferencesSourceError: string | undefined;
  let providerBindingChoices: readonly ProviderBindingChoice[] = [];
  let providerBindingChoicesProfileId: string | undefined;
  let providerBindingChoicesSelectionRevision = -1;
  let providerBindingChoicesRevision = 0;
  let providerBindingChoicesState: "unavailable" | "loading" | "ready" | "error" = "unavailable";
  let selectedProviderBindingChoiceId: string | undefined;
  let providerBindingSelectionError = false;
  const providerBindingSelection = new ListController({
    items: [],
    activeId: null,
    selectedId: null,
    controlled: true,
  });
  let pluginConfigurationSourceError: string | undefined;
  let instructionsSourceError: string | undefined;
  let compactSection: "appearance" | "authReferences" | "pluginConfiguration" | "instructions" =
    "appearance";
  let optionalAppearanceOpen = false;
  let settingsSearchOpen = false;
  let settingsSearchGeneration = 0;
  let settingsSearchQueryRevision = 0;
  let settingsSearchSelection: string | undefined;
  const settingsSearch = new TextInputController({ maxLength: 128 });
  const settingsSearchRef = createInputRef(settingsSearch);
  const settingsSearchResults = new ListController({ items: [], controlled: true });
  type SearchField = {
    id: string;
    label: string;
    section: "appearance" | "authReferences" | "pluginConfiguration" | "instructions";
    value: string;
    source: string;
    color?: AppearanceColorRole;
  };
  let searchFields: readonly SearchField[] = [];
  let settingsSearchValue = settingsSearch.snapshot.value;
  const unsubscribeSettingsSearch = settingsSearch.subscribe?.(() => {
    const value = settingsSearch.snapshot.value;
    if (value === settingsSearchValue) return;
    settingsSearchValue = value;
    settingsSearchQueryRevision++;
    settingsSearchSelection = undefined;
    if (settingsSearchOpen) refresh();
  });
  let optionalAppearanceTab: "colors" | "modes" = "colors";
  let compactAuthReferenceDetail: "credentialReference" | "modelReference" = "credentialReference";
  const profileDeletionStates = new Map<string, "pending" | "deleted" | "unknown">();
  const draftName = new TextInputController({ maxLength: 120 });
  const profileName = new TextInputController({ maxLength: 120 });
  const instructionsText = new TextInputController({ multiline: true });
  const appearanceSourceId = new TextInputController();
  const authReferencesSourceId = new TextInputController();
  const pluginConfigurationSourceId = new TextInputController();
  const instructionsSourceId = new TextInputController();
  let skillsVisible = true;
  let skillsVisibilityGeneration = 0;
  let skillsWorkspaceIdentity: string | undefined;
  const skillsSourceId = new TextInputController();
  const skillsSelection = new TextInputController();
  let skillsUpdates = Promise.resolve();
  let skillsError: string | undefined;
  let suppressSkillsUpdate = false;
  let lastSkillsText = "";
  function resetSkillsInput() {
    suppressSkillsUpdate = true;
    lastSkillsText = JSON.stringify(resolved?.sections.skills?.values["selectedSkillIds"] ?? []);
    skillsSelection.setValue(lastSkillsText);
    skillsSourceId.setValue(peer.getSkillsFollowSourceId?.(identity.id) ?? "");
    suppressSkillsUpdate = false;
  }
  const unsubscribeSkills = skillsSelection.subscribe?.(() => {
    if (editorMutationBlocked()) return;
    const value = skillsSelection.snapshot.value;
    if (
      suppressSkillsUpdate ||
      value === lastSkillsText ||
      !skillsVisible ||
      disposed ||
      closed ||
      saving ||
      !isConnected() ||
      !peer.setSkillsSelection
    )
      return;
    lastSkillsText = value;
    const setSkillsSelection = peer.setSkillsSelection.bind(peer);
    const profileId = identity.id,
      revision = selectionRevision,
      visibility = skillsVisibilityGeneration;
    skillsUpdates = skillsUpdates.then(async () => {
      if (
        disposed ||
        closed ||
        revision !== selectionRevision ||
        visibility !== skillsVisibilityGeneration ||
        !skillsVisible ||
        identity.id !== profileId ||
        !isConnected()
      )
        return undefined;
      try {
        const ids: unknown = JSON.parse(value);
        if (
          !Array.isArray(ids) ||
          ids.length > 4096 ||
          ids.some((id) => typeof id !== "string" || !id.trim() || id.length > 4096) ||
          new Set(ids).size !== ids.length
        )
          throw new Error("Use a JSON array of unique Skill IDs");
        skillsError = undefined;
        await setSkillsSelection(profileId, ids);
        if (
          disposed ||
          closed ||
          revision !== selectionRevision ||
          visibility !== skillsVisibilityGeneration ||
          !skillsVisible ||
          identity.id !== profileId ||
          !isConnected()
        )
          return undefined;
        resolved = peer.resolveDraft(profileId);
        status = "Skills draft updated · Save to publish";
      } catch {
        if (
          disposed ||
          closed ||
          revision !== selectionRevision ||
          visibility !== skillsVisibilityGeneration ||
          !skillsVisible ||
          !isConnected() ||
          identity.id !== profileId
        )
          return undefined;
        skillsError = "Skills update rejected · use a JSON array of unique IDs";
        status = mutationFailure("Skills update failed · draft kept");
      }
      refresh();
      return undefined;
    });
  });
  let suppressDraftNameUpdate = false;
  let lastDraftName = initial.label;
  let draftNameInvalid = false;
  let draftNameUpdateFailed = false;
  let draftNameUpdates = Promise.resolve();
  let suppressInstructionsUpdate = false;
  let lastInstructionsText = "";
  let instructionsUpdateFailed = false;
  let instructionWriteRevision = 0;
  let instructionsUpdates = Promise.resolve();
  let selectedAppearanceColorRole: AppearanceColorRole = "indigo";
  let appearanceColorRoleOpen = false;
  const appearanceColorInput = new TextInputController({ maxLength: 64 });

  function setAppearanceColorInput(profile: ResolvedProfile | null): void {
    appearanceColorInput.setValue(appearanceColor(profile, selectedAppearanceColorRole));
  }

  function setDraftNameInput(value: string): void {
    suppressDraftNameUpdate = true;
    draftName.setValue(value);
    suppressDraftNameUpdate = false;
    lastDraftName = value;
    draftNameInvalid = false;
    draftNameUpdateFailed = false;
  }

  function setInstructionsInput(value: string): void {
    suppressInstructionsUpdate = true;
    instructionsText.setValue(value);
    suppressInstructionsUpdate = false;
    lastInstructionsText = value;
    instructionsUpdateFailed = false;
  }

  function updateInstructionsFromInput(): void {
    if (editorMutationBlocked()) return;
    const text = instructionsText.snapshot.value;
    if (suppressInstructionsUpdate || text === lastInstructionsText) return;
    lastInstructionsText = text;
    instructionsUpdateFailed = false;
    const profileId = identity.id;
    const revision = selectionRevision;
    const writeRevision = ++instructionWriteRevision;
    instructionsUpdates = instructionsUpdates.then(async () => {
      if (
        writeRevision !== instructionWriteRevision ||
        disposed ||
        revision !== selectionRevision ||
        identity.id !== profileId
      )
        return undefined;
      if (!isConnected() || !peer.setInstructionsText) {
        instructionsUpdateFailed = true;
        status = !isConnected()
          ? "Disconnected · profile instructions outcome unknown"
          : "Instructions editing unsupported · draft kept";
        refresh();
        return undefined;
      }
      try {
        await peer.setInstructionsText(profileId, text);
        if (
          disposed ||
          revision !== selectionRevision ||
          identity.id !== profileId ||
          writeRevision !== instructionWriteRevision
        )
          return undefined;
        resolved = peer.resolveDraft(profileId);
        instructionsUpdateFailed = false;
        status = resolved.draftError
          ? "Preview rejected · saved value kept"
          : "Temporary preview · Save to publish";
      } catch {
        if (
          disposed ||
          revision !== selectionRevision ||
          identity.id !== profileId ||
          writeRevision !== instructionWriteRevision
        )
          return undefined;
        instructionsUpdateFailed = true;
        status = mutationFailure("Instructions update failed · draft kept");
      }
      refresh();
      return undefined;
    });
  }

  const unsubscribeInstructions = instructionsText.subscribe?.(updateInstructionsFromInput);

  async function flushInstructions(profileId: string): Promise<boolean> {
    while (true) {
      const pending = skillsUpdates;
      await pending;
      if (pending === skillsUpdates) break;
    }
    if (skillsError) {
      status = skillsError;
      refresh();
      return false;
    }

    while (true) {
      const pending = instructionsUpdates;
      await pending;
      if (pending === instructionsUpdates) break;
    }
    if (disposed || identity.id !== profileId) return false;
    if (!isConnected()) {
      status = "Disconnected · profile instructions outcome unknown";
      refresh();
      return false;
    }
    if (instructionsUpdateFailed) {
      status = "Instructions update failed · draft kept";
      refresh();
      return false;
    }
    return true;
  }

  function mutationFailure(message: string): string {
    return isConnected() ? message : "Connection lost · profile outcome unknown";
  }

  function updateDraftNameFromInput(): void {
    if (editorMutationBlocked()) return;
    const displayName = draftName.snapshot.value;
    if (suppressDraftNameUpdate || displayName === lastDraftName) return;
    lastDraftName = displayName;
    draftNameInvalid = false;
    if (!peer.updateDraftName) return;
    if (!isConnected()) {
      draftNameUpdateFailed = true;
      status = "Disconnected · profile name outcome unknown";
      refresh();
      return;
    }
    const profileId = identity.id;
    const revision = selectionRevision;
    draftNameUpdates = draftNameUpdates.then(async () => {
      try {
        const result = await peer.updateDraftName?.(profileId, displayName);
        if (!result || disposed || revision !== selectionRevision || identity.id !== profileId)
          return undefined;
        draftNameInvalid = result.status === "invalid";
        draftNameUpdateFailed = false;
        status = draftNameInvalid
          ? "Profile name required · draft kept"
          : "Temporary preview · Save to publish";
      } catch {
        if (disposed || revision !== selectionRevision || identity.id !== profileId)
          return undefined;
        draftNameUpdateFailed = true;
        status = mutationFailure("Profile name update failed · draft kept");
      }
      refresh();
      return undefined;
    });
  }

  async function flushDraftName(profileId: string): Promise<boolean> {
    if (!(await flushInstructions(profileId))) return false;
    await draftNameUpdates;
    if (!isConnected()) {
      status = "Disconnected · profile outcome unknown";
      refresh();
      return false;
    }
    if (draftNameInvalid) {
      status = "Profile name required · draft kept";
      refresh();
      return false;
    }
    if (!draftNameUpdateFailed || !peer.updateDraftName) return true;
    try {
      const result = await peer.updateDraftName(profileId, draftName.snapshot.value);
      draftNameInvalid = result.status === "invalid";
      draftNameUpdateFailed = false;
      status = draftNameInvalid
        ? "Profile name required · draft kept"
        : "Temporary preview · Save to publish";
    } catch {
      status = mutationFailure("Profile name update failed · draft kept");
    }
    refresh();
    return !draftNameInvalid && !draftNameUpdateFailed;
  }

  const unsubscribeDraftName = draftName.subscribe?.(updateDraftNameFromInput);
  const unsubscribeAppearanceColor = appearanceColorInput.subscribe?.(() => refresh());

  const appSource = createAppSource({
    initialState: null,
    render: (_state, context) => {
      const columns = context?.viewport.columns ?? 80;
      const rows = context?.viewport.rows ?? 24;
      const compact = columns <= 40 || rows < 42;
      const compactAppearanceEditor = compact && optionalAppearanceOpen;
      const showAllSettings = !compact && compactSection !== "instructions";
      const showFullInstructions = !compact && compactSection === "instructions";
      const showAppearanceControls = showAllSettings || compactSection === "appearance";
      const showAuthReferencesControls = showAllSettings || compactSection === "authReferences";
      const showPluginConfigurationControls =
        showAllSettings || compactSection === "pluginConfiguration";
      const showInstructionsControls = compactSection === "instructions";
      const appearanceSourceInputWidth = Math.min(48, Math.max(10, columns - 22));
      const theme = themeValue(resolved);
      const optionalAppearance = optionalAppearanceSettings(resolved);
      const palette = getPalette?.();
      const canWrite = isConnected() && !editorMutationBlocked();
      const displayStatus = displayAppearanceText(
        !isConnected()
          ? "Disconnected · profile controls unavailable"
          : !canPublishSettingsDraft()
            ? "Destination outcome unresolved · Models: Read back draft before Save"
            : status,
        palette?.textDisplay,
      );
      const provenance = resolved?.sections.appearance.provenance["/theme"];
      const deleteAvailable = typeof peer.deleteProfile === "function";
      const profileEditable =
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !resolved.draftError &&
        !appearanceSourceError &&
        !instructionsSourceError;
      const canEdit = canWrite && profileEditable;
      const hasAppearanceSettings = typeof peer.setAppearanceSettings === "function";
      const canUpdateAppearanceSettings =
        canEdit && !saving && !closePromptOpen && !deletePromptOpen && hasAppearanceSettings;
      const selectedColor = optionalAppearance.colors?.[selectedAppearanceColorRole];
      const colorText = appearanceColorInput.snapshot.value;
      const colorIsValid = /^#[\da-f]{6}$/iu.test(colorText);
      const colorWarning = colorIsValid
        ? lowContrastWarning(selectedAppearanceColorRole, colorText, palette)
        : undefined;
      const colorFeedback =
        colorText.length === 0
          ? "Enter #rrggbb to preview a custom color"
          : !colorIsValid
            ? "Invalid color; use exactly #rrggbb. Preview unchanged"
            : (colorWarning ?? "Color is ready to preview");
      const contrast = optionalAppearance.contrast ?? "normal";
      const spacing = optionalAppearance.spacing ?? "comfortable";
      const textDisplay = optionalAppearance.textDisplay ?? "unicode";
      const selectedColorPath = `/colors/${selectedAppearanceColorRole}`;
      const colorSource = sourceText(
        identity,
        resolved?.sections.appearance.provenance[selectedColorPath],
        columns,
        compact,
      );
      const canUseCurrent =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id;
      const appearanceSourceKind = peer.getAppearanceSourceKind?.(identity.id);
      const hasAppearanceFreeze = typeof peer.freezeFollowedAppearance === "function";
      const hasAppearanceFollow = typeof peer.setAppearanceFollowSource === "function";
      const canFreezeAppearance =
        canEdit && !saving && hasAppearanceFreeze && appearanceSourceKind === "follow";
      const hasAppearanceDetach = typeof peer.detachAppearanceSource === "function";
      const canDetachAppearance =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !saving &&
        !closePromptOpen &&
        !deletePromptOpen &&
        hasAppearanceDetach &&
        (appearanceSourceKind === "follow" || appearanceSourceKind === "snapshot");
      const appearanceDetachLabel = !hasAppearanceDetach
        ? "Detach unsupported"
        : appearanceSourceKind === "follow" || appearanceSourceKind === "snapshot"
          ? "Detach appearance"
          : appearanceSourceKind === "none"
            ? "Already detached"
            : "Appearance source unavailable";
      const canChooseAppearanceSource =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !saving &&
        !closePromptOpen &&
        !deletePromptOpen &&
        hasAppearanceFollow;
      const authReferencesSourceKind = peer.getAuthReferencesSourceKind?.(identity.id);
      const authReferencesFollowSourceId = peer.getAuthReferencesFollowSourceId?.(identity.id);
      const authReferencesSource = sectionSourceLabel(
        authReferencesSourceKind,
        authReferencesFollowSourceId,
      );
      const pluginConfigurationSourceKind = peer.getPluginConfigurationSourceKind?.(identity.id);
      const pluginConfigurationFollowSourceId = peer.getPluginConfigurationFollowSourceId?.(
        identity.id,
      );
      const pluginConfigurationSource = sectionSourceLabel(
        pluginConfigurationSourceKind,
        pluginConfigurationFollowSourceId,
      );
      const instructionsSourceKind = peer.getInstructionsSourceKind?.(identity.id);
      const instructionsFollowSourceId = peer.getInstructionsFollowSourceId?.(identity.id);
      const instructionsSource = sectionSourceLabel(
        instructionsSourceKind,
        instructionsFollowSourceId,
      );
      const instructionsProvenance = resolved?.sections.instructions.provenance["/text"];
      const credentialReferenceSource =
        resolved?.sections.authReferences.provenance["/credentialReference"];
      const modelReferenceSource = resolved?.sections.authReferences.provenance["/modelReference"];
      const selectedProviderBindingChoice = providerBindingChoices.find(
        ({ id }) => id === selectedProviderBindingChoiceId,
      );
      const canUseSelectedProviderBinding =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !resolved.draftError &&
        !saving &&
        !providerBindingSelectionError &&
        !closePromptOpen &&
        !deletePromptOpen &&
        selectedProviderBindingChoice !== undefined &&
        typeof peer.selectProviderBinding === "function";
      const hasAuthReferencesFollow = typeof peer.setAuthReferencesFollowSource === "function";
      const hasAuthReferencesFreeze = typeof peer.freezeFollowedAuthReferences === "function";
      const hasAuthReferencesDetach = typeof peer.detachAuthReferencesSource === "function";
      const canChooseAuthReferencesSource =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !saving &&
        !closePromptOpen &&
        !deletePromptOpen &&
        hasAuthReferencesFollow;
      const canFreezeAuthReferences =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !resolved.draftError &&
        !saving &&
        hasAuthReferencesFreeze &&
        authReferencesSourceKind === "follow";
      const canDetachAuthReferences =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !saving &&
        !closePromptOpen &&
        !deletePromptOpen &&
        hasAuthReferencesDetach &&
        (authReferencesSourceKind === "follow" || authReferencesSourceKind === "snapshot");
      const hasInstructionsFollow = typeof peer.setInstructionsFollowSource === "function";
      const hasInstructionsFreeze = typeof peer.freezeFollowedInstructions === "function";
      const hasInstructionsDetach = typeof peer.detachInstructionsSource === "function";
      const canEditInstructions =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !resolved.draftError &&
        !instructionsSourceError &&
        !saving &&
        !closePromptOpen &&
        !deletePromptOpen &&
        typeof peer.setInstructionsText === "function";
      const canChooseInstructionsSource =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !saving &&
        !closePromptOpen &&
        !deletePromptOpen &&
        hasInstructionsFollow;
      const canFreezeInstructions =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !resolved.draftError &&
        !instructionsSourceError &&
        !saving &&
        hasInstructionsFreeze &&
        instructionsSourceKind === "follow";
      const canDetachInstructions =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !saving &&
        !closePromptOpen &&
        !deletePromptOpen &&
        hasInstructionsDetach &&
        (instructionsSourceKind === "follow" || instructionsSourceKind === "snapshot");
      const instructionsFreezeLabel = !hasInstructionsFreeze
        ? "Instructions snapshot unsupported"
        : instructionsSourceKind === "follow"
          ? "Freeze instructions"
          : instructionsSourceKind === "snapshot"
            ? "Instructions frozen"
            : "No followed instructions";
      const instructionsFreezeText = compact
        ? instructionsSourceKind === "follow"
          ? "Freeze"
          : instructionsSourceKind === "snapshot"
            ? "Frozen"
            : "No follow"
        : instructionsFreezeLabel;
      const instructionsDetachLabel = !hasInstructionsDetach
        ? "Instructions detach unsupported"
        : instructionsSourceKind === "follow" || instructionsSourceKind === "snapshot"
          ? "Detach instructions"
          : instructionsSourceKind === "none"
            ? "Instructions detached"
            : "Instructions source unavailable";
      const instructionsDetachText = compact
        ? instructionsSourceKind === "follow" || instructionsSourceKind === "snapshot"
          ? "Detach"
          : instructionsSourceKind === "none"
            ? "Detached"
            : "Unavailable"
        : instructionsDetachLabel;
      const appearanceFreezeLabel = !hasAppearanceFreeze
        ? "Snapshot unsupported"
        : appearanceSourceKind === "follow"
          ? "Freeze appearance"
          : appearanceSourceKind === "snapshot"
            ? "Already a snapshot"
            : appearanceSourceKind === "none"
              ? "No followed appearance"
              : "Appearance source unavailable";
      const appearanceFreezeText = compact
        ? appearanceSourceKind === "follow"
          ? "Freeze"
          : appearanceSourceKind === "snapshot"
            ? "Snapshot"
            : appearanceSourceKind === "none"
              ? "No follow"
              : hasAppearanceFreeze
                ? "Unavailable"
                : "Unsupported"
        : appearanceFreezeLabel;
      const appearanceDetachText = compact
        ? appearanceSourceKind === "follow" || appearanceSourceKind === "snapshot"
          ? "Detach"
          : appearanceSourceKind === "none"
            ? "Detached"
            : hasAppearanceDetach
              ? "Unavailable"
              : "Unsupported"
        : appearanceDetachLabel;
      const authReferencesFreezeLabel = !hasAuthReferencesFreeze
        ? "Auth snapshot unsupported"
        : authReferencesSourceKind === "follow"
          ? "Freeze auth references"
          : authReferencesSourceKind === "snapshot"
            ? "Auth references frozen"
            : authReferencesSourceKind === "none"
              ? "No followed auth references"
              : "Auth source unavailable";
      const authReferencesDetachLabel = !hasAuthReferencesDetach
        ? "Auth detach unsupported"
        : authReferencesSourceKind === "follow" || authReferencesSourceKind === "snapshot"
          ? "Detach auth references"
          : authReferencesSourceKind === "none"
            ? "Auth references detached"
            : "Auth source unavailable";
      const authReferencesFreezeText = compact
        ? authReferencesSourceKind === "follow"
          ? "Freeze auth"
          : authReferencesSourceKind === "snapshot"
            ? "Frozen"
            : authReferencesSourceKind === "none"
              ? "No auth follow"
              : "Unavailable"
        : authReferencesFreezeLabel;
      const authReferencesDetachText = compact
        ? authReferencesSourceKind === "follow" || authReferencesSourceKind === "snapshot"
          ? "Detach auth"
          : authReferencesSourceKind === "none"
            ? "Detached"
            : "Unavailable"
        : authReferencesDetachLabel;
      const hasPluginConfigurationFollow =
        typeof peer.setPluginConfigurationFollowSource === "function";
      const hasPluginConfigurationFreeze =
        typeof peer.freezeFollowedPluginConfiguration === "function";
      const hasPluginConfigurationDetach =
        typeof peer.detachPluginConfigurationSource === "function";
      const canChoosePluginConfigurationSource =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !saving &&
        !closePromptOpen &&
        !deletePromptOpen &&
        hasPluginConfigurationFollow;
      const canFreezePluginConfiguration =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !resolved.draftError &&
        !saving &&
        hasPluginConfigurationFreeze &&
        pluginConfigurationSourceKind === "follow";
      const canDetachPluginConfiguration =
        canWrite &&
        profileState === "available" &&
        resolved !== null &&
        resolved.profileId === identity.id &&
        !saving &&
        !closePromptOpen &&
        !deletePromptOpen &&
        hasPluginConfigurationDetach &&
        (pluginConfigurationSourceKind === "follow" ||
          pluginConfigurationSourceKind === "snapshot");
      const pluginConfigurationFreezeLabel = !hasPluginConfigurationFreeze
        ? "Plugin snapshot unsupported"
        : pluginConfigurationSourceKind === "follow"
          ? "Freeze plugin configuration"
          : pluginConfigurationSourceKind === "snapshot"
            ? "Plugin configuration frozen"
            : pluginConfigurationSourceKind === "none"
              ? "No followed plugin configuration"
              : "Plugin configuration source unavailable";
      const pluginConfigurationFreezeText = compact
        ? pluginConfigurationSourceKind === "follow"
          ? "Freeze"
          : pluginConfigurationSourceKind === "snapshot"
            ? "Frozen"
            : pluginConfigurationSourceKind === "none"
              ? "No follow"
              : "Unavailable"
        : pluginConfigurationFreezeLabel;
      const pluginConfigurationDetachLabel = !hasPluginConfigurationDetach
        ? "Plugin detach unsupported"
        : pluginConfigurationSourceKind === "follow" || pluginConfigurationSourceKind === "snapshot"
          ? "Detach plugin configuration"
          : pluginConfigurationSourceKind === "none"
            ? "Plugin configuration detached"
            : "Plugin configuration source unavailable";
      const pluginConfigurationDetachText = compact
        ? pluginConfigurationSourceKind === "follow" || pluginConfigurationSourceKind === "snapshot"
          ? "Detach"
          : pluginConfigurationSourceKind === "none"
            ? "Detached"
            : "Unavailable"
        : pluginConfigurationDetachLabel;
      const hasThemeRevert = typeof peer.revertAppearanceTheme === "function";
      const canRevertTheme =
        canEdit && !saving && hasLocalThemeOverride(identity, resolved) && hasThemeRevert;
      // ponytail: compact labels are fixed ASCII; measure cell width if they become variable.
      const compactButtonProps = (text: string, primary = false) =>
        palette || compact
          ? {
              style: {
                ...(palette
                  ? {
                      paint: {
                        background: primary ? palette.indigo : palette.raised,
                        foreground: appearanceTextColor(
                          primary ? palette.selectionForeground : palette.mist,
                          primary ? palette.indigo : palette.raised,
                          palette.contrast,
                        ),
                      },
                    }
                  : {}),
                ...(compact
                  ? {
                      layout: {
                        width: { kind: "cells" as const, value: text.length + 4 },
                        height: { kind: "cells" as const, value: 1 },
                        padding: 0,
                      },
                    }
                  : {}),
              },
            }
          : {};
      const closeButtonProps = compactButtonProps("Close");
      const compactInputStyle = compact
        ? { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } }
        : undefined;
      const compactInputProps = compactInputStyle === undefined ? {} : { style: compactInputStyle };
      const compactSectionTitle =
        compactSection === "appearance" && compactAppearanceEditor
          ? "Optional appearance"
          : compactSection === "appearance"
            ? `Appearance: ${theme}`
            : compactSection === "authReferences"
              ? "Auth"
              : compactSection === "pluginConfiguration"
                ? "Plugins"
                : "Instructions";
      const compactSectionButtonText = !compact
        ? "Settings"
        : compactSection === "appearance"
          ? "Auth"
          : "Appearance";
      const compactSectionButtonLabel = !compact
        ? "Show full profile settings"
        : compactSection === "appearance"
          ? "Show authentication controls"
          : "Show appearance controls";
      const compactAuthReferenceSource =
        compactAuthReferenceDetail === "credentialReference"
          ? credentialReferenceSource
          : modelReferenceSource;
      const compactAuthReferenceLabel =
        compactAuthReferenceDetail === "credentialReference"
          ? "Credential reference source"
          : "Model reference source";
      const compactAuthReferenceToggleText =
        compactAuthReferenceDetail === "credentialReference" ? "Model" : "Credential";
      const compactAuthReferenceToggleLabel =
        compactAuthReferenceDetail === "credentialReference"
          ? "Show model reference provenance"
          : "Show credential reference provenance";
      const failed = /conflict|failed|invalid|required/u.test(status);
      const searchProfile = resolved?.profileId === identity.id ? resolved : null;
      searchFields = [
        {
          id: "name",
          label: "Profile name",
          section: "appearance",
          value: draftName.snapshot.value,
          source: "Draft name · effective name provenance unavailable",
        },
        ...(
          [
            ["theme", "Dark appearance"],
            ["contrast", "High contrast"],
            ["spacing", "Compact spacing"],
            ["textDisplay", "ASCII text"],
          ] as const
        ).map(([id, label]) => ({
          id,
          label,
          section: "appearance" as const,
          value:
            typeof searchProfile?.sections.appearance.values[id] === "string"
              ? searchProfile.sections.appearance.values[id]
              : "unavailable",
          source: sourceLabel(identity, searchProfile?.sections.appearance.provenance[`/${id}`]),
        })),
        ...APPEARANCE_COLOR_ROLES.map((color) => ({
          id: `color.${color}`,
          label: `Appearance color ${color}`,
          section: "appearance" as const,
          color,
          value:
            appearanceColor(searchProfile, color) || "theme default · resolved color unavailable",
          source: sourceLabel(
            identity,
            searchProfile?.sections.appearance.provenance[`/colors/${color}`],
          ),
        })),
        ...(["credentialReference", "modelReference"] as const).map((id) => ({
          id,
          label: id === "credentialReference" ? "Credential reference" : "Model reference",
          section: "authReferences" as const,
          value:
            typeof searchProfile?.sections.authReferences.values[id] === "string"
              ? searchProfile.sections.authReferences.values[id]
              : "unavailable",
          source: sourceLabel(
            identity,
            searchProfile?.sections.authReferences.provenance[`/${id}`],
          ),
        })),
        {
          id: "instructions",
          label: "Profile instructions",
          section: "instructions",
          value: "Instruction contents are not shown in search",
          source: sourceLabel(identity, searchProfile?.sections.instructions.provenance["/text"]),
        },
        ...(
          [
            [
              "appearance",
              "Appearance follow source ID",
              peer.getAppearanceFollowSourceId?.(identity.id),
              peer.getAppearanceSourceKind?.(identity.id),
            ],
            [
              "authReferences",
              "Auth reference follow source ID",
              peer.getAuthReferencesFollowSourceId?.(identity.id),
              peer.getAuthReferencesSourceKind?.(identity.id),
            ],
            [
              "pluginConfiguration",
              "Plugin configuration follow source ID",
              peer.getPluginConfigurationFollowSourceId?.(identity.id),
              peer.getPluginConfigurationSourceKind?.(identity.id),
            ],
            [
              "instructions",
              "Instructions follow source ID",
              peer.getInstructionsFollowSourceId?.(identity.id),
              peer.getInstructionsSourceKind?.(identity.id),
            ],
          ] as const
        ).map(([section, label, sourceId, sourceKind]) => ({
          id: `${section}.source`,
          label,
          section,
          value: sourceId ?? "No follow source / unavailable",
          source: sectionSourceLabel(sourceKind, sourceId),
        })),
      ];
      const matchingFields = searchFields.filter((field) =>
        field.label
          .toLocaleLowerCase()
          .includes(settingsSearch.snapshot.value.trim().toLocaleLowerCase()),
      );
      if (
        settingsSearchResults.snapshot.items.map((item) => item.id).join("\n") !==
        matchingFields.map((field) => field.id).join("\n")
      ) {
        settingsSearchResults.setItemsAndState(
          matchingFields.map(({ id, label }) => ({ id, label })),
          { activeId: matchingFields[0]?.id ?? null, selectedIds: [] },
        );
      }
      const searchSelection = matchingFields.find((field) => field.id === settingsSearchSelection);
      for (const field of matchingFields)
        settingsActions[`profile.search.select.${field.id}`] = (input) => {
          if (!input || !settingsSearchOpen) return;
          if (
            !dispatchControllerAction(settingsSearchResults, input, {
              commandId: "selection.select",
              index: matchingFields.indexOf(field),
            }).ok
          )
            return;
          settingsSearchSelection = field.id;
          refresh();
        };

      return (
        <AppShell
          {...(palette
            ? {
                style: {
                  paint: {
                    background: palette.canvas,
                    foreground: appearanceTextColor(palette.mist, palette.canvas, palette.contrast),
                  },
                },
              }
            : {})}
          className={cx("col", compact ? undefined : "gap-1", "bg-canvas")}
          columns={columns}
          rows={rows}
          label="SyPi profile editor"
          navbar={
            <Stack
              className={cx("row", "gap-1", "bg-raised")}
              direction="row"
              gap={1}
              style={{
                layout: { width: { kind: "fraction", weight: 1 } },
                ...(palette
                  ? {
                      paint: {
                        background: palette.raised,
                        foreground: appearanceTextColor(
                          palette.mist,
                          palette.raised,
                          palette.contrast,
                        ),
                      },
                    }
                  : {}),
              }}
            >
              <Button
                id={profileActionId("profile.search.open")}
                label="Search profile settings"
                commandId="profile.search.open"
                disabled={
                  !isConnected() ||
                  settingsOpening ||
                  settingsDialog !== undefined ||
                  !profileEditable ||
                  saving ||
                  closePromptOpen ||
                  deletePromptOpen ||
                  profilesOpen ||
                  appearanceColorRoleOpen
                }
                style={{
                  layout: {
                    width: { kind: "cells", value: 10 },
                    height: { kind: "cells", value: 1 },
                    padding: 0,
                  },
                }}
              >
                Search
              </Button>
              {!compact ? (
                <>
                  <Text
                    className="fg-accent bold"
                    text="SyPi"
                    tone="accent"
                    {...(palette
                      ? {
                          style: {
                            paint: {
                              foreground: appearanceTextColor(
                                palette.indigo,
                                palette.raised,
                                palette.contrast,
                              ),
                            },
                          },
                        }
                      : {})}
                  />
                  <Text
                    className="fg-muted"
                    text="profile settings"
                    tone="muted"
                    {...(palette
                      ? {
                          style: {
                            paint: {
                              foreground: appearanceTextColor(
                                palette.muted,
                                palette.raised,
                                palette.contrast,
                              ),
                            },
                          },
                        }
                      : {})}
                  />
                </>
              ) : null}
              <Button
                id={profileActionId("profile.close.request")}
                label="Close editor"
                commandId="profile.close.request"
                disabled={!canWrite || saving || profileState === "pending"}
                className="bg-surface"
                {...closeButtonProps}
                {...(palette
                  ? {
                      style: {
                        ...closeButtonProps.style,
                        paint: {
                          background: palette.surface,
                          foreground: appearanceTextColor(
                            palette.mist,
                            palette.surface,
                            palette.contrast,
                          ),
                        },
                      },
                    }
                  : {})}
              >
                Close
              </Button>
              <Button
                id={settingsControlIds.models}
                label="Models"
                commandId="profile.settings.models"
                disabled={!canFocusSettings("models")}
                {...compactButtonProps("Models")}
              >
                Models
              </Button>
              <Button
                id={settingsControlIds.mcp}
                label="MCP preferences"
                commandId="profile.settings.mcp"
                disabled={!canFocusSettings("mcp")}
                {...compactButtonProps(compact ? "MCP" : "MCP preferences")}
              >
                {compact ? "MCP" : "MCP preferences"}
              </Button>
            </Stack>
          }
          navbarLabel="profile editor header"
          contentLabel="profile editor content"
          statusBar={
            <StatusBar
              columns={columns}
              compact={compact}
              label="profile status"
              items={[
                {
                  id: "draft",
                  label: "profile",
                  value: displayStatus,
                  tone: failed ? "danger" : "muted",
                  required: true,
                },
              ]}
            />
          }
          statusBarLabel="profile editor status"
        >
          <Panel
            className={cx(
              "col",
              compact ? undefined : "gap-1",
              "p-1",
              "bg-surface",
              "border-border",
              "grow",
            )}
            label="profile settings"
            {...(palette
              ? {
                  style: {
                    paint: {
                      background: palette.surface,
                      foreground: appearanceTextColor(
                        palette.mist,
                        palette.surface,
                        palette.contrast,
                      ),
                      border: palette.border,
                    },
                  },
                }
              : {})}
          >
            {peer.listProfiles ? (
              <Select
                id={profileActionId("profile.select")}
                label="Saved profiles"
                items={peer.listProfiles().map((profile) => {
                  const commandId = peer.profileCommandId?.(profile.id);
                  return {
                    id: profile.id,
                    label: profile.label,
                    ...(commandId === undefined ? {} : { commandId }),
                  };
                })}
                selectedId={identity.id}
                disabled={!canWrite || saving || profileState !== "available"}
                open={profilesOpen}
                openCommandId="profile.select.open"
                closeCommandId="profile.select.close"
                typeahead
                selectCommandId="profile.select"
                className="bg-raised"
                {...(palette
                  ? {
                      style: {
                        paint: {
                          background: palette.raised,
                          foreground: appearanceTextColor(
                            palette.mist,
                            palette.raised,
                            palette.contrast,
                          ),
                        },
                      },
                    }
                  : {})}
              />
            ) : null}
            <Dialog
              id={profileActionId(`profile.search.dialog.${settingsSearchGeneration}`)}
              label="Search profile settings"
              title="Search profile settings"
              open={settingsSearchOpen}
              columns={columns}
              dismissible
              closeCommandId="profile.search.close"
              closeLabel="Close search"
              closeId={profileActionId(`profile.search.close.${settingsSearchGeneration}`)}
              invokerId={profileActionId("profile.search.open")}
            >
              <Stack direction="column" gap={0}>
                {renderTaskControls?.(columns) ?? null}
                {settingsSearchRef.attach(
                  <Input label="Search fields" controller={settingsSearch} />,
                )}
                <List
                  id={profileActionId(`profile.search.results.${settingsSearchGeneration}`)}
                  label="Matching profile fields"
                  controller={settingsSearchResults}
                  navigation={false}
                  maxVisibleItems={5}
                  scrollCommandId="profile.search.navigate"
                  bindings={[
                    createActionBinding({
                      commandId: "profile.search.navigate",
                      title: "Navigate matching profile fields",
                      keyboardRoutes: ["ArrowUp", "ArrowDown", "Home", "End"].map((key) => ({
                        keys: [key],
                      })),
                      pointerRoutes: [{ gesture: "scroll", button: null }],
                    }),
                  ]}
                  emptyLabel="No matching profile fields"
                  items={matchingFields.map((field) => ({
                    id: field.id,
                    label: field.label,
                    commandId: `profile.search.select.${field.id}`,
                  }))}
                />
                {searchSelection ? (
                  <>
                    <Text text={`${searchSelection.label}: ${searchSelection.value}`} />
                    <Text text={`Source: ${searchSelection.source}`} />
                    <Button
                      id={profileActionId(`profile.search.show.${settingsSearchGeneration}`)}
                      label="Show section"
                      commandId="profile.search.show"
                    />
                  </>
                ) : (
                  <Text text="Choose a field to inspect its effective value and source" />
                )}
                <Text text="Exact-field focus is unavailable; Show section does not focus or edit the field." />
              </Stack>
            </Dialog>
            <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
              <Text
                className="fg-accent bold"
                text={`Profile: ${draftName.snapshot.value || identity.label}`}
                tone="accent"
              />
              <Text className="fg-muted" text={`ID: ${identity.id}`} tone="muted" />
            </Stack>
            {!compactAppearanceEditor ? (
              <Input
                controller={draftName}
                disabled={
                  !canWrite ||
                  saving ||
                  resolved === null ||
                  resolved.profileId !== identity.id ||
                  profileState !== "available" ||
                  closePromptOpen ||
                  deletePromptOpen ||
                  !peer.updateDraftName
                }
                label="Profile name"
                placeholder="Profile name"
                {...compactInputProps}
              />
            ) : null}
            <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
              <Button
                label="Discard"
                id={profileActionId("profile.discard")}
                commandId="profile.discard"
                disabled={
                  !canWrite || resolved === null || resolved.profileId !== identity.id || saving
                }
                className="bg-raised"
                {...compactButtonProps("Discard")}
              >
                Discard
              </Button>
              <Button
                label="Save"
                id={profileActionId("profile.save")}
                commandId="profile.save"
                disabled={
                  !canEdit || saving || providerBindingSelectionError || !canPublishSettingsDraft()
                }
                className="bg-accent fg-text"
                {...compactButtonProps("Save", true)}
              >
                Save
              </Button>
              <Button
                id={profileActionId("profile.delete.request")}
                label={deleteAvailable ? "Delete profile" : "Delete unsupported"}
                commandId="profile.delete.request"
                disabled={!canWrite || !deleteAvailable || profileState !== "available" || saving}
                className="bg-raised"
                {...compactButtonProps(deleteAvailable ? "Delete" : "Delete unsupported")}
              >
                {deleteAvailable ? "Delete" : "Delete unsupported"}
              </Button>
            </Stack>
            {!compactAppearanceEditor ? (
              <>
                <Input
                  controller={profileName}
                  disabled={!canWrite || saving || profileState === "pending"}
                  label="New profile name"
                  placeholder="Profile name"
                  {...compactInputProps}
                />
                <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                  <Button
                    label="Create profile"
                    id={profileActionId("profile.create")}
                    commandId="profile.create"
                    disabled={!canWrite || saving || profileState === "pending"}
                    className="bg-raised"
                    {...compactButtonProps("Create profile")}
                  >
                    Create profile
                  </Button>
                  <Button
                    label="Save as copy"
                    id={profileActionId("profile.copy")}
                    commandId="profile.copy"
                    disabled={
                      !canUseCurrent ||
                      saving ||
                      providerBindingSelectionError ||
                      !canPublishSettingsDraft()
                    }
                    className="bg-raised"
                    {...compactButtonProps("Save as copy")}
                  >
                    Save as copy
                  </Button>
                </Stack>
              </>
            ) : null}
            {compact || showFullInstructions ? (
              <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                <Text className="fg-accent bold" text={compactSectionTitle} tone="accent" />
                {compactSection === "authReferences" ? (
                  <Button
                    label={compactAuthReferenceToggleLabel}
                    commandId="profile.authReferences.detail.toggle"
                    id={profileActionId("profile.authReferences.detail.toggle")}
                    disabled={
                      saving || profileState !== "available" || closePromptOpen || deletePromptOpen
                    }
                    className="bg-raised"
                    {...compactButtonProps(compactAuthReferenceToggleText)}
                  >
                    {compactAuthReferenceToggleText}
                  </Button>
                ) : null}
                {compactSection === "appearance" && !compactAppearanceEditor ? (
                  <Button
                    label="Show plugin configuration controls"
                    commandId="profile.pluginConfiguration.section"
                    id={profileActionId("profile.pluginConfiguration.section")}
                    disabled={
                      saving || profileState !== "available" || closePromptOpen || deletePromptOpen
                    }
                    className="bg-raised"
                    {...compactButtonProps("Plugins")}
                  >
                    Plugins
                  </Button>
                ) : null}
                {!compactAppearanceEditor ? (
                  <Button
                    label={compactSectionButtonLabel}
                    commandId="profile.section.toggle"
                    id={profileActionId("profile.section.toggle")}
                    disabled={
                      saving || profileState !== "available" || closePromptOpen || deletePromptOpen
                    }
                    className="bg-raised"
                    {...compactButtonProps(compactSectionButtonText)}
                  >
                    {compactSectionButtonText}
                  </Button>
                ) : null}
              </Stack>
            ) : (
              <Text text={`Appearance: ${theme}`} />
            )}
            {compact && compactSection === "appearance" && hasAppearanceSettings ? (
              <Button
                label={
                  compactAppearanceEditor
                    ? "Show theme and appearance source controls"
                    : "Edit optional appearance"
                }
                commandId="profile.appearance.optional.toggle"
                id={profileActionId("profile.appearance.optional.toggle")}
                disabled={saving || closePromptOpen || deletePromptOpen}
                className="bg-raised"
                {...compactButtonProps(
                  compactAppearanceEditor ? "Theme/source" : "Optional appearance",
                )}
              >
                {compactAppearanceEditor ? "Theme/source" : "Optional settings"}
              </Button>
            ) : null}
            {compact && compactSection !== "instructions" && !compactAppearanceEditor ? (
              <Button
                label="Show instructions controls"
                commandId="profile.instructions.section"
                id={profileActionId("profile.instructions.section")}
                disabled={
                  saving || profileState !== "available" || closePromptOpen || deletePromptOpen
                }
                className="bg-raised"
                {...compactButtonProps("Instructions")}
              >
                Instructions
              </Button>
            ) : showAllSettings ? (
              <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                <Text
                  className="fg-muted"
                  text={`Instructions: ${instructionsSource}`}
                  tone="muted"
                />
                <Button
                  label="Show instructions controls"
                  commandId="profile.instructions.section"
                  id={profileActionId("profile.instructions.section")}
                  disabled={
                    saving || profileState !== "available" || closePromptOpen || deletePromptOpen
                  }
                  className="bg-raised"
                >
                  Edit instructions
                </Button>
              </Stack>
            ) : null}
            {resolved?.draftError ? (
              <Text
                className="fg-danger"
                text="Preview rejected · saved value kept"
                tone="danger"
              />
            ) : null}
            {showAppearanceControls ? (
              <>
                {!compactAppearanceEditor ? (
                  <>
                    <Text
                      className="fg-muted"
                      text={sourceText(identity, provenance, columns, compact)}
                      tone="muted"
                    />
                    <Switch
                      columns={columns}
                      label="Dark appearance"
                      checked={theme === "dark"}
                      disabled={!canEdit || saving}
                      commandId="profile.theme.toggle"
                      id={profileActionId("profile.theme.toggle")}
                      {...compactInputProps}
                    />
                    <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                      <Button
                        label={hasThemeRevert ? "Revert theme" : "Theme revert unsupported"}
                        commandId="profile.theme.revert"
                        id={profileActionId("profile.theme.revert")}
                        disabled={!canRevertTheme}
                        className="bg-raised"
                        {...compactButtonProps(
                          hasThemeRevert ? "Revert theme" : "Revert unsupported",
                        )}
                      >
                        {hasThemeRevert ? "Revert theme" : "Revert unsupported"}
                      </Button>
                      <Button
                        label={appearanceFreezeLabel}
                        commandId="profile.appearance.freeze"
                        id={profileActionId("profile.appearance.freeze")}
                        disabled={!canFreezeAppearance}
                        className="bg-raised"
                        {...compactButtonProps(appearanceFreezeText)}
                      >
                        {appearanceFreezeText}
                      </Button>
                      <Button
                        label={appearanceDetachLabel}
                        commandId="profile.appearance.detach"
                        id={profileActionId("profile.appearance.detach")}
                        disabled={!canDetachAppearance}
                        className="bg-raised"
                        {...compactButtonProps(appearanceDetachText)}
                      >
                        {appearanceDetachText}
                      </Button>
                    </Stack>
                    <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                      <Text className="fg-muted" text="Follow ID:" tone="muted" />
                      <Input
                        controller={appearanceSourceId}
                        disabled={!canChooseAppearanceSource}
                        label="Appearance follow source ID"
                        placeholder="Saved profile ID"
                        style={{
                          layout: {
                            width: { kind: "cells", value: appearanceSourceInputWidth },
                            ...compactInputStyle?.layout,
                          },
                        }}
                      />
                      <Button
                        label={
                          hasAppearanceFollow
                            ? "Follow appearance source"
                            : "Source choice unsupported"
                        }
                        commandId="profile.appearance.follow"
                        id={profileActionId("profile.appearance.follow")}
                        disabled={!canChooseAppearanceSource}
                        className="bg-raised"
                        style={{ layout: { width: { kind: "cells", value: 8 } } }}
                      >
                        Set
                      </Button>
                    </Stack>
                  </>
                ) : null}
                {hasAppearanceSettings && (!compact || compactAppearanceEditor) ? (
                  <>
                    <Text className="fg-accent bold" text="Optional appearance" tone="accent" />
                    <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                      {NAMED_APPEARANCE_PRESETS.map(({ name }) => (
                        <Button
                          label={`Preview ${name} palette`}
                          commandId={`profile.appearance.preset.${name.toLowerCase()}`}
                          id={profileActionId(`profile.appearance.preset.${name.toLowerCase()}`)}
                          disabled={!canUpdateAppearanceSettings}
                          className="bg-raised"
                          {...compactButtonProps(name)}
                        >
                          {name}
                        </Button>
                      ))}
                    </Stack>
                    {compactAppearanceEditor ? (
                      <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                        <Button
                          label="Optional appearance colors"
                          commandId="profile.appearance.optional.colors"
                          id={profileActionId("profile.appearance.optional.colors")}
                          disabled={saving || closePromptOpen || deletePromptOpen}
                          className="bg-raised"
                          {...compactButtonProps("Colors", optionalAppearanceTab === "colors")}
                        >
                          Colors
                        </Button>
                        <Button
                          label="Optional appearance modes"
                          commandId="profile.appearance.optional.modes"
                          id={profileActionId("profile.appearance.optional.modes")}
                          disabled={saving || closePromptOpen || deletePromptOpen}
                          className="bg-raised"
                          {...compactButtonProps("Modes", optionalAppearanceTab === "modes")}
                        >
                          Modes
                        </Button>
                      </Stack>
                    ) : null}
                    {!compactAppearanceEditor || optionalAppearanceTab === "colors" ? (
                      <>
                        <Text
                          className="fg-muted"
                          text={displayAppearanceText(
                            `Color ${selectedAppearanceColorRole}: ${selectedColor ?? "theme default"} · ${colorSource}`,
                            palette?.textDisplay,
                          )}
                          tone="muted"
                        />
                        <Select
                          label="Appearance color role"
                          id={profileActionId("profile.appearance.color-role")}
                          items={APPEARANCE_COLOR_ROLES.map((role) => ({
                            id: role,
                            label: role,
                            commandId: `profile.appearance.color-role.${role}`,
                          }))}
                          selectedId={selectedAppearanceColorRole}
                          disabled={!canUpdateAppearanceSettings}
                          open={appearanceColorRoleOpen}
                          openCommandId="profile.appearance.color-role.open"
                          closeCommandId="profile.appearance.color-role.close"
                          typeahead
                          className="bg-raised"
                          {...compactButtonProps(selectedAppearanceColorRole)}
                        />
                        <Input
                          controller={appearanceColorInput}
                          disabled={!canUpdateAppearanceSettings}
                          label="Appearance color"
                          placeholder="#rrggbb"
                          style={{
                            layout: {
                              width: {
                                kind: "cells",
                                value: Math.min(24, Math.max(10, columns - 12)),
                              },
                              ...compactInputStyle?.layout,
                            },
                          }}
                        />
                        <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                          <Button
                            label="Preview appearance color"
                            commandId="profile.appearance.color.preview"
                            id={profileActionId("profile.appearance.color.preview")}
                            disabled={!canUpdateAppearanceSettings || !colorIsValid}
                            className="bg-raised"
                            {...compactButtonProps("Preview color", true)}
                          >
                            {compact ? "Preview" : "Preview color"}
                          </Button>
                          <Button
                            label="Reset appearance color override"
                            commandId="profile.appearance.color.reset"
                            id={profileActionId("profile.appearance.color.reset")}
                            disabled={
                              !canUpdateAppearanceSettings ||
                              !hasLocalAppearanceOverride(identity, resolved, selectedColorPath)
                            }
                            className="bg-raised"
                            {...compactButtonProps("Reset color")}
                          >
                            Reset color
                          </Button>
                        </Stack>
                        <Text
                          className={colorWarning || !colorIsValid ? "fg-danger" : "fg-muted"}
                          text={displayAppearanceText(colorFeedback, palette?.textDisplay)}
                          tone={colorWarning || !colorIsValid ? "danger" : "muted"}
                        />
                      </>
                    ) : null}
                    {!compactAppearanceEditor || optionalAppearanceTab === "modes" ? (
                      <>
                        <Text
                          className="fg-muted"
                          text={displayAppearanceText(
                            `Contrast: ${contrast} · ${sourceText(identity, resolved?.sections.appearance.provenance["/contrast"], columns, compact)}`,
                            palette?.textDisplay,
                          )}
                          tone="muted"
                        />
                        <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                          <Switch
                            columns={columns}
                            label="High contrast"
                            checked={contrast === "high"}
                            disabled={!canUpdateAppearanceSettings}
                            commandId="profile.appearance.contrast.toggle"
                            id={profileActionId("profile.appearance.contrast.toggle")}
                            {...compactInputProps}
                          />
                          <Button
                            label="Reset contrast override"
                            commandId="profile.appearance.contrast.reset"
                            id={profileActionId("profile.appearance.contrast.reset")}
                            disabled={
                              !canUpdateAppearanceSettings ||
                              !hasLocalAppearanceOverride(identity, resolved, "/contrast")
                            }
                            className="bg-raised"
                            {...compactButtonProps("Reset")}
                          >
                            Reset
                          </Button>
                        </Stack>
                        <Text
                          className="fg-muted"
                          text={displayAppearanceText(
                            `Spacing: ${spacing} · ${sourceText(identity, resolved?.sections.appearance.provenance["/spacing"], columns, compact)}`,
                            palette?.textDisplay,
                          )}
                          tone="muted"
                        />
                        <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                          <Switch
                            columns={columns}
                            label="Compact spacing"
                            checked={spacing === "compact"}
                            disabled={!canUpdateAppearanceSettings}
                            commandId="profile.appearance.spacing.toggle"
                            id={profileActionId("profile.appearance.spacing.toggle")}
                            {...compactInputProps}
                          />
                          <Button
                            label="Reset spacing override"
                            commandId="profile.appearance.spacing.reset"
                            id={profileActionId("profile.appearance.spacing.reset")}
                            disabled={
                              !canUpdateAppearanceSettings ||
                              !hasLocalAppearanceOverride(identity, resolved, "/spacing")
                            }
                            className="bg-raised"
                            {...compactButtonProps("Reset")}
                          >
                            Reset
                          </Button>
                        </Stack>
                        <Text
                          className="fg-muted"
                          text={displayAppearanceText(
                            `Text display: ${textDisplay} · ${sourceText(identity, resolved?.sections.appearance.provenance["/textDisplay"], columns, compact)}`,
                            palette?.textDisplay,
                          )}
                          tone="muted"
                        />
                        <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                          <Switch
                            columns={columns}
                            label="ASCII text"
                            checked={textDisplay === "ascii"}
                            disabled={!canUpdateAppearanceSettings}
                            commandId="profile.appearance.text-display.toggle"
                            id={profileActionId("profile.appearance.text-display.toggle")}
                            {...compactInputProps}
                          />
                          <Button
                            label="Reset text display override"
                            commandId="profile.appearance.text-display.reset"
                            id={profileActionId("profile.appearance.text-display.reset")}
                            disabled={
                              !canUpdateAppearanceSettings ||
                              !hasLocalAppearanceOverride(identity, resolved, "/textDisplay")
                            }
                            className="bg-raised"
                            {...compactButtonProps("Reset")}
                          >
                            Reset
                          </Button>
                        </Stack>
                      </>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}
            {showAuthReferencesControls ? (
              <>
                {!compact ? <Text text={`Auth references: ${authReferencesSource}`} /> : null}
                {compact ? (
                  <RichText
                    className="fg-muted"
                    label={compactAuthReferenceLabel}
                    columns={Math.max(1, columns - 4)}
                    wrap
                    gap={0}
                    blocks={authReferenceProvenanceBlocks(
                      compactAuthReferenceLabel,
                      compactAuthReferenceSource,
                    )}
                  />
                ) : (
                  <>
                    <RichText
                      className="fg-muted"
                      label="Credential reference source"
                      columns={Math.max(1, columns - 4)}
                      wrap
                      gap={0}
                      blocks={authReferenceProvenanceBlocks(
                        "Credential reference source",
                        credentialReferenceSource,
                      )}
                    />
                    <RichText
                      className="fg-muted"
                      label="Model reference source"
                      columns={Math.max(1, columns - 4)}
                      wrap
                      gap={0}
                      blocks={authReferenceProvenanceBlocks(
                        "Model reference source",
                        modelReferenceSource,
                      )}
                    />
                  </>
                )}
                {authReferencesSourceError ? (
                  <Text
                    className="fg-danger"
                    text="Auth reference source rejected · draft kept"
                    tone="danger"
                  />
                ) : null}
                <Text className="fg-accent bold" text="Configured providers" tone="accent" />
                {providerBindingChoicesState === "loading" ? (
                  <Text className="fg-muted" text="Loading configured providers" tone="muted" />
                ) : providerBindingChoicesState === "unavailable" ? (
                  <Text
                    className="fg-muted"
                    text="Configured provider selection unavailable"
                    tone="muted"
                  />
                ) : providerBindingChoicesState === "error" ? (
                  <Text
                    className="fg-danger"
                    text="Configured providers could not be loaded"
                    tone="danger"
                  />
                ) : providerBindingChoices.length === 0 ? (
                  <Text className="fg-muted" text="No configured providers" tone="muted" />
                ) : (
                  <>
                    <List
                      label="Configured provider choices"
                      id={profileActionId("profile.authReferences.binding.choose")}
                      items={providerBindingChoices.map(({ id, label }) => ({
                        id,
                        label,
                        commandId: "profile.authReferences.binding.choose",
                      }))}
                      controller={providerBindingSelection}
                      navigation={false}
                      focusAllItems
                      className="bg-raised"
                      style={{
                        interaction: {
                          disabled:
                            !canWrite ||
                            profileState !== "available" ||
                            resolved === null ||
                            resolved.profileId !== identity.id ||
                            saving ||
                            providerBindingSelectionError ||
                            closePromptOpen ||
                            deletePromptOpen,
                        },
                      }}
                    />
                    {selectedProviderBindingChoice ? (
                      <Text
                        className="fg-muted"
                        text={`Selected: ${selectedProviderBindingChoice.label}`}
                        tone="muted"
                      />
                    ) : null}
                    <Button
                      label="Use configured provider"
                      commandId="profile.authReferences.binding.use"
                      id={profileActionId("profile.authReferences.binding.use")}
                      disabled={!canUseSelectedProviderBinding}
                      className="bg-raised"
                    >
                      Use provider
                    </Button>
                  </>
                )}
                {providerBindingSelectionError ? (
                  <Text
                    className="fg-danger"
                    text="Provider selection outcome unknown · discard to recover"
                    tone="danger"
                  />
                ) : null}
                <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                  <Button
                    label={authReferencesFreezeLabel}
                    commandId="profile.authReferences.freeze"
                    id={profileActionId("profile.authReferences.freeze")}
                    disabled={!canFreezeAuthReferences}
                    className="bg-raised"
                    {...compactButtonProps(authReferencesFreezeText)}
                  >
                    {authReferencesFreezeText}
                  </Button>
                  <Button
                    label={authReferencesDetachLabel}
                    commandId="profile.authReferences.detach"
                    id={profileActionId("profile.authReferences.detach")}
                    disabled={!canDetachAuthReferences}
                    className="bg-raised"
                    {...compactButtonProps(authReferencesDetachText)}
                  >
                    {authReferencesDetachText}
                  </Button>
                </Stack>
                <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                  <Text className="fg-muted" text="Follow auth:" tone="muted" />
                  <Input
                    controller={authReferencesSourceId}
                    disabled={!canChooseAuthReferencesSource}
                    label="Auth reference follow source ID"
                    placeholder="Saved profile ID"
                    style={{
                      layout: {
                        width: { kind: "cells", value: appearanceSourceInputWidth },
                        ...compactInputStyle?.layout,
                      },
                    }}
                  />
                  <Button
                    label={
                      hasAuthReferencesFollow
                        ? "Follow auth references"
                        : "Auth source choice unsupported"
                    }
                    commandId="profile.authReferences.follow"
                    id={profileActionId("profile.authReferences.follow")}
                    disabled={!canChooseAuthReferencesSource}
                    className="bg-raised"
                    style={{ layout: { width: { kind: "cells", value: 8 } } }}
                  >
                    Set
                  </Button>
                </Stack>
              </>
            ) : null}
            {showPluginConfigurationControls ? (
              <>
                {!compact ? (
                  <Text text={`Plugin configuration: ${pluginConfigurationSource}`} />
                ) : null}
                <RichText
                  className="fg-muted"
                  label="Plugin configuration provenance"
                  columns={Math.max(1, columns - 4)}
                  wrap
                  gap={0}
                  blocks={pluginConfigurationProvenanceBlocks(resolved, columns <= 40)}
                />
                {pluginConfigurationSourceError ? (
                  <Text
                    className="fg-danger"
                    text="Plugin configuration source rejected · draft kept"
                    tone="danger"
                  />
                ) : null}
                <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                  <Button
                    label={pluginConfigurationFreezeLabel}
                    commandId="profile.pluginConfiguration.freeze"
                    id={profileActionId("profile.pluginConfiguration.freeze")}
                    disabled={!canFreezePluginConfiguration}
                    className="bg-raised"
                    {...compactButtonProps(pluginConfigurationFreezeText)}
                  >
                    {pluginConfigurationFreezeText}
                  </Button>
                  <Button
                    label={pluginConfigurationDetachLabel}
                    commandId="profile.pluginConfiguration.detach"
                    id={profileActionId("profile.pluginConfiguration.detach")}
                    disabled={!canDetachPluginConfiguration}
                    className="bg-raised"
                    {...compactButtonProps(pluginConfigurationDetachText)}
                  >
                    {pluginConfigurationDetachText}
                  </Button>
                </Stack>
                <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                  <Text
                    className="fg-muted"
                    text={compact ? "Plugins:" : "Follow plugins:"}
                    tone="muted"
                  />
                  <Input
                    controller={pluginConfigurationSourceId}
                    disabled={!canChoosePluginConfigurationSource}
                    label="Plugin configuration follow source ID"
                    placeholder="Saved profile ID"
                    style={{
                      layout: {
                        width: { kind: "cells", value: appearanceSourceInputWidth },
                        ...compactInputStyle?.layout,
                      },
                    }}
                  />
                  <Button
                    label={
                      hasPluginConfigurationFollow
                        ? "Follow plugin configuration"
                        : "Plugin configuration source choice unsupported"
                    }
                    commandId="profile.pluginConfiguration.follow"
                    id={profileActionId("profile.pluginConfiguration.follow")}
                    disabled={!canChoosePluginConfigurationSource}
                    className="bg-raised"
                    style={{ layout: { width: { kind: "cells", value: 8 } } }}
                  >
                    Set
                  </Button>
                </Stack>
              </>
            ) : null}
            {(showAllSettings || showInstructionsControls) &&
            (!resolved?.sections.skills || !peer.setSkillsSelection) ? (
              <Text className="fg-muted" text="Profile Skills controls unsupported by this peer" />
            ) : null}
            {(showAllSettings || showInstructionsControls) &&
            resolved?.sections.skills &&
            peer.setSkillsSelection ? (
              <>
                <Text
                  text={`Profile Skills: ${sectionSourceLabel(peer.getSkillsSourceKind?.(identity.id), peer.getSkillsFollowSourceId?.(identity.id))}`}
                />
                <Text
                  className="fg-muted"
                  text="Future admissions only · selection grants no file, script or MCP rights"
                />
                <RichText
                  label="Profile Skills provenance"
                  columns={Math.max(1, columns - 4)}
                  wrap
                  gap={0}
                  blocks={authReferenceProvenanceBlocks(
                    "Skills",
                    resolved?.sections.skills?.provenance["/selectedSkillIds"],
                  )}
                />
                <Input
                  controller={skillsSelection}
                  label="Profile selected Skill IDs (JSON array)"
                  disabled={
                    !canEdit ||
                    saving ||
                    closePromptOpen ||
                    deletePromptOpen ||
                    !peer.setSkillsSelection
                  }
                />
                {skillsError ? <Text className="fg-danger" text={skillsError} /> : null}
                <Input
                  controller={skillsSourceId}
                  label="Skills follow source ID"
                  placeholder="Saved profile ID"
                  disabled={
                    !canWrite ||
                    saving ||
                    profileState !== "available" ||
                    closePromptOpen ||
                    deletePromptOpen
                  }
                />
                <Stack direction="row" gap={1}>
                  <Button
                    label="Follow Skills source"
                    commandId="profile.skills.follow"
                    id={profileActionId("profile.skills.follow")}
                    disabled={!canWrite || saving || !peer.setSkillsFollowSource}
                  >
                    Follow
                  </Button>
                  <Button
                    label="Freeze followed Skills"
                    commandId="profile.skills.freeze"
                    id={profileActionId("profile.skills.freeze")}
                    disabled={
                      !canWrite ||
                      saving ||
                      !!resolved?.draftError ||
                      peer.getSkillsSourceKind?.(identity.id) !== "follow" ||
                      !peer.freezeFollowedSkills
                    }
                  >
                    Freeze
                  </Button>
                  <Button
                    label="Detach Skills source"
                    commandId="profile.skills.detach"
                    id={profileActionId("profile.skills.detach")}
                    disabled={!canWrite || saving || !peer.detachSkillsSource}
                  >
                    Detach
                  </Button>
                  <Button
                    label="Clear local Skills selection"
                    commandId="profile.skills.clear"
                    id={profileActionId("profile.skills.clear")}
                    disabled={!canWrite || saving || !peer.clearSkillsSelection}
                  >
                    Inherit
                  </Button>
                </Stack>
              </>
            ) : null}
            {showInstructionsControls ? (
              <>
                {!compact ? <Text text={`Instructions: ${instructionsSource}`} /> : null}
                <RichText
                  className="fg-muted"
                  label="Profile instructions provenance"
                  columns={Math.max(1, columns - 4)}
                  wrap
                  gap={0}
                  blocks={authReferenceProvenanceBlocks(
                    "Instructions",
                    instructionsProvenance,
                    compact,
                  )}
                />
                {instructionsSourceError ? (
                  <Text
                    className="fg-danger"
                    text="Instructions source rejected · draft kept"
                    tone="danger"
                  />
                ) : null}
                <Input
                  controller={instructionsText}
                  disabled={!canEditInstructions}
                  label="Profile instructions"
                  multiline
                  placeholder="No profile-specific instructions"
                  style={{
                    layout: {
                      height: { kind: "cells", value: compact ? 4 : 6 },
                      padding: compact ? 0 : 1,
                    },
                  }}
                />
                <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                  <Button
                    label={instructionsFreezeLabel}
                    commandId="profile.instructions.freeze"
                    id={profileActionId("profile.instructions.freeze")}
                    disabled={!canFreezeInstructions}
                    className="bg-raised"
                    {...compactButtonProps(instructionsFreezeText)}
                  >
                    {instructionsFreezeText}
                  </Button>
                  <Button
                    label={instructionsDetachLabel}
                    commandId="profile.instructions.detach"
                    id={profileActionId("profile.instructions.detach")}
                    disabled={!canDetachInstructions}
                    className="bg-raised"
                    {...compactButtonProps(instructionsDetachText)}
                  >
                    {instructionsDetachText}
                  </Button>
                </Stack>
                <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                  <Text className="fg-muted" text="Follow ID:" tone="muted" />
                  <Input
                    controller={instructionsSourceId}
                    disabled={!canChooseInstructionsSource}
                    label="Instructions follow source ID"
                    placeholder="Saved profile ID"
                    style={{
                      layout: {
                        width: { kind: "cells", value: appearanceSourceInputWidth },
                        ...compactInputStyle?.layout,
                      },
                    }}
                  />
                  <Button
                    label="Follow instructions source"
                    commandId="profile.instructions.follow"
                    id={profileActionId("profile.instructions.follow")}
                    disabled={!canChooseInstructionsSource}
                    className="bg-raised"
                    style={{ layout: { width: { kind: "cells", value: 8 } } }}
                  >
                    Set
                  </Button>
                </Stack>
              </>
            ) : null}
          </Panel>
          <ConfirmDialog
            id={profilePromptId("profile.close.dismiss")}
            confirmId={profilePromptId("profile.close.save")}
            cancelId={profilePromptId("profile.close.cancel")}
            columns={columns}
            label="Unsaved profile changes"
            title="Save changes before closing?"
            message="Your profile draft has unsaved changes."
            description={displayAppearanceText(closeStatus, palette?.textDisplay)}
            open={closePromptOpen && canWrite}
            invokerId={profileActionId("profile.close.request")}
            confirmLabel="Save and close"
            cancelLabel="Cancel"
            confirmCommandId="profile.close.save"
            cancelCommandId="profile.close.cancel"
            closeCommandId="profile.close.dismiss"
            defaultAction="cancel"
            loading={saving}
            confirmDisabled={!canPublishSettingsDraft()}
          >
            <Button
              label="Discard changes"
              commandId="profile.close.discard"
              id={profilePromptId("profile.close.discard")}
              disabled={!canWrite || saving}
              className="bg-raised"
            >
              Discard changes
            </Button>
          </ConfirmDialog>
          <ConfirmDialog
            id={profilePromptId("profile.delete.dismiss")}
            confirmId={profilePromptId("profile.delete.confirm")}
            cancelId={profilePromptId("profile.delete.cancel")}
            columns={columns}
            label="Delete profile"
            title={`Delete ${identity.id}?`}
            message="Future uses defaults."
            description="Admitted settings stay unchanged."
            open={deletePromptOpen && canWrite}
            invokerId={profileActionId("profile.delete.request")}
            severity="destructive"
            confirmLabel="Confirm delete"
            cancelLabel="Keep profile"
            confirmCommandId="profile.delete.confirm"
            cancelCommandId="profile.delete.cancel"
            closeCommandId="profile.delete.dismiss"
            defaultAction="cancel"
            loading={saving}
          />
        </AppShell>
      );
    },
  });

  async function loadProfile(statusAfterLoad?: string): Promise<void> {
    appearanceSourceError = undefined;
    authReferencesSourceError = undefined;
    pluginConfigurationSourceError = undefined;
    instructionsSourceError = undefined;
    skillsError = undefined;
    if (!isConnected()) {
      resolved = null;
      setAppearanceColorInput(null);
      status = "Disconnected · profile preview unavailable";
      refresh();
      return;
    }
    if (profileState !== "available") {
      resolved = null;
      setAppearanceColorInput(null);
      return;
    }
    loadProviderBindingChoices(identity.id, selectionRevision);
    if (peer.loadDraft) {
      const profileId = identity.id;
      const revision = selectionRevision;
      resolved = null;
      setAppearanceColorInput(null);
      status = "Loading profile";
      refresh();
      try {
        const current = await peer.loadDraft(profileId);
        if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
        if (
          current.warnings.some(
            ({ profileId: warningProfileId, reason }) =>
              warningProfileId === profileId && reason === "deleted-source",
          )
        ) {
          profileState = "deleted";
          profileDeletionStates.set(profileId, "deleted");
          status = "Profile deleted · future defaults";
          resolved = null;
          setAppearanceColorInput(null);
        } else {
          resolved = current;
          setAppearanceColorInput(current);
          setDraftNameInput(peer.getDraftName?.(profileId) ?? identity.label);
          setInstructionsInput(instructionsValue(current));
          skillsError = undefined;
          resetSkillsInput();
          instructionsSourceId.setValue(peer.getInstructionsFollowSourceId?.(profileId) ?? "");
          appearanceSourceId.setValue(peer.getAppearanceFollowSourceId?.(profileId) ?? "");
          authReferencesSourceId.setValue(peer.getAuthReferencesFollowSourceId?.(profileId) ?? "");
          pluginConfigurationSourceId.setValue(
            peer.getPluginConfigurationFollowSourceId?.(profileId) ?? "",
          );
          status = current.draftError
            ? "Preview rejected · saved value kept"
            : (statusAfterLoad ?? "Temporary preview · Save to publish");
        }
        refresh();
      } catch {
        if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
        resolved = null;
        setAppearanceColorInput(null);
        status = "Profile preview unavailable";
        refresh();
      }
      return;
    }
    let opened = true;
    try {
      peer.openDraft(identity.id);
    } catch {
      opened = false;
    }
    let current: ResolvedProfile;
    try {
      current = peer.resolveDraft(identity.id);
    } catch {
      resolved = null;
      setAppearanceColorInput(null);
      status = "Profile preview unavailable";
      return;
    }
    if (
      current.warnings.some(
        ({ profileId, reason }) => profileId === identity.id && reason === "deleted-source",
      )
    ) {
      profileState = "deleted";
      profileDeletionStates.set(identity.id, "deleted");
      resolved = null;
      setAppearanceColorInput(null);
      status = "Profile deleted · future defaults";
      return;
    }
    if (!opened) {
      resolved = null;
      setAppearanceColorInput(null);
      status = "Profile preview unavailable";
      return;
    }
    resolved = current;
    setAppearanceColorInput(current);
    setDraftNameInput(peer.getDraftName?.(identity.id) ?? identity.label);
    setInstructionsInput(instructionsValue(current));
    resetSkillsInput();
    instructionsSourceId.setValue(peer.getInstructionsFollowSourceId?.(identity.id) ?? "");
    appearanceSourceId.setValue(peer.getAppearanceFollowSourceId?.(identity.id) ?? "");
    authReferencesSourceId.setValue(peer.getAuthReferencesFollowSourceId?.(identity.id) ?? "");
    pluginConfigurationSourceId.setValue(
      peer.getPluginConfigurationFollowSourceId?.(identity.id) ?? "",
    );
  }

  function loadProviderBindingChoices(profileId: string, revision: number): void {
    if (
      providerBindingChoicesProfileId === profileId &&
      providerBindingChoicesSelectionRevision === revision
    )
      return;
    providerBindingChoicesProfileId = profileId;
    providerBindingChoicesSelectionRevision = revision;
    const requestRevision = ++providerBindingChoicesRevision;
    providerBindingChoices = [];
    selectedProviderBindingChoiceId = undefined;
    providerBindingSelectionError = false;
    if (!peer.listProviderBindings || !peer.selectProviderBinding) {
      providerBindingChoicesState = "unavailable";
      refresh();
      return;
    }
    providerBindingChoicesState = "loading";
    refresh();
    void peer.listProviderBindings().then(
      (bindings) => {
        if (
          disposed ||
          revision !== selectionRevision ||
          identity.id !== profileId ||
          requestRevision !== providerBindingChoicesRevision
        )
          return null;
        const choices = bindings.map((binding, index) => {
          const id = `profile.provider-binding.${requestRevision}.${index}`;
          return { id, label: binding.label, binding };
        });
        const selected = providerBindingSelection.setItemsAndState(
          choices.map(({ id, label }) => ({ id, label })),
          { activeId: null, selectedIds: [] },
        );
        if (!selected.ok) {
          providerBindingChoicesState = "error";
          refresh();
          return null;
        }
        providerBindingChoices = choices;
        providerBindingChoicesState = "ready";
        refresh();
        return null;
      },
      () => {
        if (
          disposed ||
          revision !== selectionRevision ||
          identity.id !== profileId ||
          requestRevision !== providerBindingChoicesRevision
        )
          return null;
        providerBindingChoices = [];
        providerBindingChoicesState = "error";
        refresh();
        return null;
      },
    );
  }

  function refresh(): void {
    appSource.invalidate();
  }

  function closeSettingsSearch(): void {
    settingsSearchOpen = false;
    settingsSearchSelection = undefined;
    settingsSearchGeneration++;
    refresh();
  }

  async function updateOptionalAppearance(
    patch: {
      readonly updates?: OptionalAppearanceSettings;
      readonly clear?: readonly AppearanceSettingName[];
    },
    successStatus: string,
  ): Promise<void> {
    if (editorMutationBlocked()) return;
    if (
      disposed ||
      closed ||
      !isConnected() ||
      saving ||
      profileState !== "available" ||
      resolved === null ||
      resolved.profileId !== identity.id ||
      resolved.draftError ||
      appearanceSourceError ||
      closePromptOpen ||
      deletePromptOpen
    )
      return;
    if (!peer.setAppearanceSettings) {
      status = "Optional appearance settings unsupported";
      refresh();
      return;
    }

    const profileId = identity.id;
    const revision = selectionRevision;
    saving = true;
    status = "Updating appearance preview";
    refresh();
    try {
      const updated = await peer.setAppearanceSettings(profileId, patch);
      if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
      resolved = updated;
      setAppearanceColorInput(updated);
      saving = false;
      status = updated.draftError ? "Preview rejected · saved value kept" : successStatus;
    } catch {
      if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
      saving = false;
      status = mutationFailure("Appearance preview failed · draft kept");
    }
    refresh();
  }

  async function updateAppearancePreset(name: NamedAppearancePresetName): Promise<void> {
    if (editorMutationBlocked()) return;
    if (
      disposed ||
      closed ||
      !isConnected() ||
      saving ||
      profileState !== "available" ||
      resolved === null ||
      resolved.profileId !== identity.id ||
      resolved.draftError ||
      appearanceSourceError ||
      closePromptOpen ||
      deletePromptOpen
    )
      return;
    if (!peer.setAppearanceSettings) {
      status = "Optional appearance settings unsupported";
      refresh();
      return;
    }
    const preset = NAMED_APPEARANCE_PRESETS.find((candidate) => candidate.name === name);
    if (!preset) return;

    const profileId = identity.id;
    const revision = selectionRevision;
    const stillSelected = (): boolean =>
      !disposed && !closed && revision === selectionRevision && identity.id === profileId;
    saving = true;
    status = `Previewing ${name} palette`;
    refresh();
    try {
      await peer.setAppearanceTheme(profileId, preset.theme);
      if (!stillSelected()) return;
      const updated = await peer.setAppearanceSettings(profileId, { updates: preset.settings });
      if (!stillSelected()) return;
      resolved = updated;
      setAppearanceColorInput(updated);
      saving = false;
      status = updated.draftError
        ? "Preview rejected · saved value kept"
        : `${name} preview · Save to publish`;
    } catch {
      if (!stillSelected()) return;
      try {
        resolved = peer.resolveDraft(profileId);
        setAppearanceColorInput(resolved);
      } catch {
        resolved = null;
      }
      saving = false;
      status = mutationFailure("Preset preview failed · review the draft before saving");
    }
    refresh();
  }

  function closePresentation(): void {
    closed = true;
    closePromptOpen = false;
    deletePromptOpen = false;
    deletePromptProfileId = null;
    closeStatus = "";
    saving = false;
    selectionRevision++;
    refresh();
    onClose();
  }

  async function createOrCopy(
    profileId: string,
    revision: number,
    operation: "create" | "copy",
    request: () =>
      | ProfileDraftCreateResult
      | ProfileDraftCopyResult
      | Promise<ProfileDraftCreateResult>
      | Promise<ProfileDraftCopyResult>,
  ): Promise<void> {
    if (saving || disposed || closed || !isConnected()) return Promise.resolve();
    if (editorMutationBlocked()) return;
    if (operation === "copy" && !canPublishSettingsDraft()) return;
    saving = true;
    status = operation === "create" ? "Creating profile" : "Saving as copy";
    refresh();
    const stillSelected = (): boolean =>
      !disposed && revision === selectionRevision && identity.id === profileId;
    const fail = (message: string): void => {
      if (!stillSelected()) return;
      saving = false;
      status = message;
      refresh();
    };
    try {
      if (!(await flushInstructions(profileId))) {
        fail("Instructions update failed · draft kept");
        return;
      }
      await draftNameUpdates;
      if (!isConnected()) {
        fail("Connection lost · profile outcome unknown");
        return;
      }
      if (draftNameUpdateFailed) {
        fail("Profile name update failed · draft kept");
        return;
      }
      if (operation === "copy" && !canPublishSettingsDraft()) {
        fail("Destination outcome unresolved · read back draft in Models before copying");
        return;
      }
      const result = await request();
      if (!stillSelected()) return;
      if (result.status === "created" || result.status === "copied") {
        const next = { id: result.profile.id, label: result.profile.displayName };
        onProfilesChanged?.();
        let snapshot: RemoteWorkspaceSnapshot | undefined;
        let selectionFailed = false;
        if (peer.selectProfile) {
          status = "Selecting new profile";
          refresh();
          try {
            snapshot = await peer.selectProfile(next.id);
          } catch {
            selectionFailed = true;
          }
        }
        if (!stillSelected()) return;
        identity = next;
        selectionRevision++;
        profileState = profileDeletionStates.get(next.id) ?? "available";
        profileName.setValue("");
        saving = false;
        status = selectionFailed
          ? "Profile created · session selection failed"
          : operation === "create"
            ? "Profile created"
            : "Saved as copy";
        if (snapshot) onProfileSelected?.(snapshot);
        await loadProfile();
        refresh();
        return;
      }
      saving = false;
      status =
        result.status === "conflict"
          ? "Copy conflict · draft kept"
          : `${operation === "create" ? "Create" : "Copy"} invalid · draft kept`;
      refresh();
    } catch {
      fail(mutationFailure(`${operation === "create" ? "Create" : "Copy"} failed · draft kept`));
    }
  }

  void loadProfile();

  const source = createControllerSource({
    controllers: {
      profileName,
      instructionsText,
      instructionsSourceId,
      skillsSourceId,
      skillsSelection,
      appearanceSourceId,
      authReferencesSourceId,
      pluginConfigurationSourceId,
      appearanceColorInput,
      providerBindingSelection,
      settingsSearch,
      settingsSearchResults,
    },
    source: appSource,
  });

  function canPublishSettingsDraft(): boolean {
    reconcileSettings();
    return (
      !modelDraftState.unknownDrafts.has(identity.id) &&
      !modelDraftState.pendingDrafts.has(identity.id)
    );
  }

  function reconcileProfileOrigins(): void {
    const scope = JSON.stringify([
      getSettingsOwner?.(),
      identity.id,
      selectionRevision,
      isConnected(),
      disposed,
      closed,
    ]);
    if (scope !== profileOriginScope) {
      profileOriginScope = scope;
      profileControlIds.clear();
      profilePromptIds.clear();
      profileOrigins = [];
    }
    const promptScope = JSON.stringify([
      profilePromptGeneration,
      closePromptOpen,
      deletePromptOpen,
      deletePromptProfileId,
      deletePromptRevision,
    ]);
    if (promptScope !== profilePromptScope) {
      profilePromptScope = promptScope;
      profilePromptIds.clear();
      profileOrigins = [];
    }
    const availability = JSON.stringify([
      saving,
      settingsOpening,
      settingsDialog,
      settingsSearchOpen,
      settingsSearchGeneration,
      closePromptOpen,
      deletePromptOpen,
      profilesOpen,
      appearanceColorRoleOpen,
      optionalAppearanceOpen,
      optionalAppearanceTab,
      compactSection,
      skillsVisible,
      profileState,
      resolved !== null,
    ]);
    if (availability !== profileOriginsAvailability) {
      profileOriginsAvailability = availability;
      profileOrigins = [];
    }
  }

  function profileActionId(commandId: string): string {
    reconcileProfileOrigins();
    let id = profileControlIds.get(commandId);
    if (id === undefined) {
      id = allocateNodeId();
      profileControlIds.set(commandId, id);
    }
    return id;
  }

  function profilePromptId(commandId: string): string {
    reconcileProfileOrigins();
    let id = profilePromptIds.get(commandId);
    if (id === undefined) {
      id = allocateNodeId();
      profilePromptIds.set(commandId, id);
    }
    return id;
  }

  function canFocusSettings(dialog: SettingsDialog): boolean {
    reconcileSettings();
    const supported =
      typeof peer.openWorkspace === "function" &&
      (dialog === "models"
        ? typeof peer.listProviderBindings === "function" &&
          typeof peer.selectProviderBinding === "function" &&
          typeof peer.loadDraft === "function"
        : typeof peer.getMcpSettings === "function" &&
          typeof peer.setMcpSettings === "function" &&
          typeof peer.clearMcpSettings === "function");
    return (
      supported &&
      !disposed &&
      !closed &&
      !saving &&
      !settingsSearchOpen &&
      !closePromptOpen &&
      !deletePromptOpen &&
      !profilesOpen &&
      !appearanceColorRoleOpen &&
      isConnected() &&
      profileState === "available"
    );
  }

  function canOpenSettings(dialog: SettingsDialog): boolean {
    return canFocusSettings(dialog) && !settingsOpening && !settingsDialog;
  }

  function settingsContext(dialog: SettingsDialog) {
    reconcileSettings();
    return {
      profileId: settingsProfileId,
      sessionId: settingsSessionId,
      generation: settingsGeneration,
      open:
        !disposed &&
        !closed &&
        !saving &&
        settingsDialog === dialog &&
        settingsRevision === selectionRevision &&
        settingsProfileId === identity.id,
      connected: isConnected(),
    };
  }

  function editorMutationBlocked(): boolean {
    reconcileSettings();
    return settingsOpening || settingsDialog !== undefined || settingsSearchOpen;
  }

  function retireMcp(): void {
    unsubscribeMcp?.();
    unsubscribeMcp = undefined;
    mcp?.dispose();
    mcp = undefined;
  }

  function retireModels(): void {
    unsubscribeModels?.();
    unsubscribeModels = undefined;
    models?.dispose();
    models = undefined;
  }

  function closeSettings(): void {
    settingsDialog = undefined;
    settingsGeneration++;
    settingsOpening = false;
    retireModels();
    retireMcp();
    try {
      resolved = peer.resolveDraft(identity.id);
    } catch {
      resolved = null;
    }
    refresh();
  }

  function reconcileSettings(): void {
    // The host key tracks runtime/history/session/execution and connection, not the editable profile.
    const owner = getSettingsOwner?.() ?? JSON.stringify([selectionRevision, isConnected()]);
    if (
      settingsSearchOpen &&
      (settingsOwner !== owner ||
        settingsEditableProfile !== identity.id ||
        settingsEditableRevision !== selectionRevision ||
        !isConnected() ||
        disposed ||
        closed)
    ) {
      settingsSearchOpen = false;
      settingsSearchSelection = undefined;
      settingsSearchGeneration++;
    }
    if (
      (settingsOwner !== undefined && settingsOwner !== owner) ||
      settingsEditableProfile !== identity.id ||
      settingsEditableRevision !== selectionRevision
    ) {
      settingsDialog = undefined;
      settingsGeneration++;
      settingsOpening = false;
      retireModels();
      retireMcp();
      settingsControlIds = {
        models: allocateNodeId(),
        mcp: allocateNodeId(),
        back: allocateNodeId(),
      };
      settingsOrigins = [];
    }
    settingsOwner = owner;
    settingsEditableProfile = identity.id;
    settingsEditableRevision = selectionRevision;
    if (
      settingsDialog &&
      (!isConnected() ||
        settingsRevision !== selectionRevision ||
        settingsProfileId !== identity.id ||
        disposed ||
        closed)
    ) {
      settingsDialog = undefined;
      settingsGeneration++;
      retireModels();
      retireMcp();
    }
  }

  function settingsTaskControls(columns: number): UIElement {
    return (
      <Stack direction="column" gap={0}>
        <Button
          id={settingsControlIds.back}
          label="Back to settings"
          commandId="profile.settings.back"
          style={{ layout: { height: { kind: "cells", value: 1 }, padding: 0 } }}
        >
          Back to settings
        </Button>
        {renderTaskControls?.(columns) ?? null}
      </Stack>
    );
  }

  async function openSettings(dialog: SettingsDialog): Promise<void> {
    if (!canOpenSettings(dialog)) return;
    const openWorkspace = peer.openWorkspace?.bind(peer);
    const listProviderBindings = peer.listProviderBindings?.bind(peer);
    const selectProviderBinding = peer.selectProviderBinding?.bind(peer);
    const loadDraft = peer.loadDraft?.bind(peer);
    const getMcpSettings = peer.getMcpSettings?.bind(peer);
    const setMcpSettings = peer.setMcpSettings?.bind(peer);
    const clearMcpSettings = peer.clearMcpSettings?.bind(peer);
    if (
      !openWorkspace ||
      (dialog === "models"
        ? !listProviderBindings || !selectProviderBinding || !loadDraft
        : !getMcpSettings || !setMcpSettings || !clearMcpSettings)
    ) {
      status = "Settings methods unavailable · profile draft kept";
      refresh();
      return;
    }
    const profileId = identity.id;
    const revision = selectionRevision;
    const generation = ++settingsGeneration;
    settingsControlIds.back = allocateNodeId();
    settingsOpening = true;
    refresh();
    try {
      const snapshot = await openWorkspace();
      reconcileSettings();
      if (
        disposed ||
        closed ||
        saving ||
        !isConnected() ||
        generation !== settingsGeneration ||
        revision !== selectionRevision ||
        identity.id !== profileId
      )
        return;
      if (snapshot.runtime.connection !== "connected") {
        status = "Settings context changed · reopen from the current profile";
        return;
      }
      settingsProfileId = profileId;
      settingsSessionId = JSON.stringify(snapshot.runtime.projection.identity);
      settingsRevision = revision;
      settingsDialog = dialog;
      settingsControlIds = { ...settingsControlIds, back: allocateNodeId() };
      if (dialog === "models") {
        if (!listProviderBindings || !selectProviderBinding || !loadDraft) return;
        if (!models) {
          models = createModelBrowser(
            {
              listProviderBindings,
              selectProviderBinding,
              loadDraft,
              ...(peer.listReportedModels
                ? { listReportedModels: peer.listReportedModels.bind(peer) }
                : {}),
            },
            () => settingsContext("models"),
            closeSettings,
            settingsControlIds.models,
            {
              ...modelDraftState,
              onPendingSettled: () => {
                modelDraftState.onPendingSettled?.();
                if (!disposed) refresh();
              },
            },
            () => settingsTaskControls(settingsColumns),
          );
          unsubscribeModels = models.source.subscribe(refresh);
        } else models.reopen();
      } else {
        if (!getMcpSettings || !setMcpSettings || !clearMcpSettings) return;
        // MCP's controls retain IDs for an instance; every new owner gets a fresh instance.
        retireMcp();
        mcp = createMcpSettingsEditor({
          peer: {
            getMcpSettings,
            setMcpSettings,
            clearMcpSettings,
          },
          getIdentity: () => settingsContext("mcp"),
          onClose: closeSettings,
          invokerId: settingsControlIds.mcp,
          renderTaskControls: settingsTaskControls,
        });
        unsubscribeMcp = mcp.source.subscribe(refresh);
      }
    } catch {
      if (!disposed && revision === selectionRevision && generation === settingsGeneration)
        status = "Settings unavailable · profile draft kept";
    } finally {
      if (generation === settingsGeneration) settingsOpening = false;
      if (!disposed) refresh();
    }
  }

  function currentSettingsChild() {
    return settingsDialog === "models" ? models : settingsDialog === "mcp" ? mcp : undefined;
  }

  const editorSource = createAppSource({
    initialState: null,
    render: (_state, context) => {
      reconcileSettings();
      reconcileProfileOrigins();
      settingsColumns = context?.viewport.columns ?? 80;
      const editorView = source.render(source.getSnapshot(), context);
      const childView =
        settingsDialog === "models" && models
          ? models.source.render(models.source.getSnapshot(), context)
          : settingsDialog === "mcp" && mcp
            ? mcp.source.render(mcp.source.getSnapshot(), context)
            : null;
      const rendered = (
        <>
          {editorView}
          {childView}
        </>
      );
      const origins: Readonly<{ commandId: string; nodeId: string }>[] = [];
      const producerOrigins: Readonly<{ commandId: string; nodeId: string }>[] = [];
      function visit(node: UIElement, producer: boolean): void {
        const bindings = node.props["bindings"];
        if (node.props["id"] !== undefined && Array.isArray(bindings)) {
          const authoredBindings: readonly unknown[] = bindings;
          for (const binding of authoredBindings) {
            if (
              binding &&
              typeof binding === "object" &&
              "commandId" in binding &&
              typeof binding.commandId === "string" &&
              !("disabled" in binding && binding.disabled === true)
            ) {
              const commandId = binding.commandId;
              const navigation = commandId.startsWith("profile.settings.");
              const searchCommand = commandId.startsWith("profile.search.");
              const closePromptCommand = [
                "profile.close.save",
                "profile.close.cancel",
                "profile.close.dismiss",
                "profile.close.discard",
              ].includes(commandId);
              const deletePromptCommand = [
                "profile.delete.confirm",
                "profile.delete.cancel",
                "profile.delete.dismiss",
              ].includes(commandId);
              const activeProducer =
                producer &&
                !disposed &&
                !closed &&
                isConnected() &&
                commandId.startsWith("profile.") &&
                !navigation &&
                !settingsOpening &&
                !settingsDialog &&
                (!settingsSearchOpen || (searchCommand && commandId !== "profile.search.open")) &&
                (!closePromptCommand || closePromptOpen) &&
                (!deletePromptCommand || deletePromptOpen) &&
                (!closePromptOpen || closePromptCommand) &&
                (!deletePromptOpen || deletePromptCommand);
              for (const nodeId of collectSceneNodeIds({ ...node, children: [] })) {
                const origin = Object.freeze({ commandId, nodeId });
                if (navigation) origins.push(origin);
                else if (activeProducer) producerOrigins.push(origin);
              }
            }
          }
        }
        for (const child of node.children) visit(child, producer);
      }
      visit(editorView, true);
      if (childView) visit(childView, false);
      settingsOrigins = Object.freeze(origins);
      profileOrigins = Object.freeze(producerOrigins);
      return rendered;
    },
  });
  const unsubscribeEditorSource = source.subscribe(() => editorSource.invalidate());
  type SettingsAction = (context?: UIActionContext) => void | Promise<void>;
  const settingsActions: Record<string, SettingsAction> = {
    "profile.search.open": () => {
      if (
        editorMutationBlocked() ||
        saving ||
        closePromptOpen ||
        deletePromptOpen ||
        profilesOpen ||
        appearanceColorRoleOpen ||
        !isConnected() ||
        !resolved ||
        resolved.profileId !== identity.id ||
        profileState !== "available"
      )
        return;
      settingsSearchGeneration++;
      settingsSearchSelection = undefined;
      settingsSearch.setValue("");
      settingsSearchOpen = true;
      refresh();
    },
    "profile.search.close": closeSettingsSearch,
    "profile.search.navigate": (context) => {
      if (!context || !settingsSearchOpen) return;
      dispatchControllerAction(settingsSearchResults, context, { commandId: "selection.scroll" });
      refresh();
    },
    "profile.search.show": () => {
      const field = searchFields.find(
        (candidate) =>
          candidate.id === settingsSearchSelection &&
          candidate.label
            .toLocaleLowerCase()
            .includes(settingsSearch.snapshot.value.trim().toLocaleLowerCase()),
      );
      if (!settingsSearchOpen || !field) return;
      compactSection = field.section;
      compactAuthReferenceDetail =
        field.id === "modelReference" ? "modelReference" : "credentialReference";
      optionalAppearanceOpen =
        field.section === "appearance" &&
        field.id !== "theme" &&
        field.id !== "name" &&
        !field.id.endsWith(".source");
      optionalAppearanceTab = field.color ? "colors" : "modes";
      settingsSearchOpen = false;
      settingsSearchGeneration++;
      refresh();
    },
    "profile.settings.models": () => openSettings("models"),
    "profile.settings.mcp": () => openSettings("mcp"),
    "profile.settings.back": () => closeSettings(),
    "profile.skills.follow": () => changeSkillsSource("follow"),
    "profile.skills.freeze": () => changeSkillsSource("freeze"),
    "profile.skills.detach": () => changeSkillsSource("detach"),
    "profile.skills.clear": () => changeSkillsSource("clear"),
  };
  const actions = new Proxy(settingsActions, {
    get(target, key: string | symbol) {
      reconcileSettings();
      if (typeof key === "string" && key.startsWith("profile.search.")) {
        const handler = target[key];
        if (!handler) return undefined;
        const scope = profileOriginScope;
        const generation = settingsSearchGeneration;
        const queryRevision = settingsSearchQueryRevision;
        const origins = profileOrigins;
        return (input?: UIActionContext) => {
          reconcileSettings();
          reconcileProfileOrigins();
          if (
            !input ||
            input.commandId !== key ||
            (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
            scope !== profileOriginScope ||
            generation !== settingsSearchGeneration ||
            queryRevision !== settingsSearchQueryRevision ||
            disposed ||
            closed ||
            !isConnected() ||
            !origins.some((origin) => origin.commandId === key && origin.nodeId === input.nodeId) ||
            !profileOrigins.some(
              (origin) => origin.commandId === key && origin.nodeId === input.nodeId,
            )
          )
            return;
          return handler(input);
        };
      }
      if (typeof key === "string" && key.startsWith("profile.settings.")) {
        const handler = target[key];
        if (!handler) return undefined;
        const capturedOwner = settingsOwner;
        const capturedProfile = identity.id;
        const capturedRevision = selectionRevision;
        const capturedGeneration = settingsGeneration;
        const origins = settingsOrigins;
        return (input?: UIActionContext) => {
          reconcileSettings();
          if (
            !input ||
            input.commandId !== key ||
            (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
            !origins.some((origin) => origin.commandId === key && origin.nodeId === input.nodeId) ||
            capturedOwner !== settingsOwner ||
            capturedProfile !== identity.id ||
            capturedRevision !== selectionRevision ||
            capturedGeneration !== settingsGeneration ||
            disposed ||
            closed ||
            !isConnected()
          )
            return;
          return handler(input);
        };
      }
      if (typeof key !== "string" || key in target) return Reflect.get(target, key);
      const child = currentSettingsChild();
      const dialog = settingsDialog;
      if (!child || !dialog) return undefined;
      const handler: SettingsAction | undefined = child.actions[key];
      if (!handler) return undefined;
      const captured = settingsContext(dialog);
      const origins = child.getActionOrigins();
      return (input?: UIActionContext) => {
        reconcileSettings();
        const live = settingsContext(dialog);
        if (
          !input ||
          input.commandId !== key ||
          (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
          !origins.some((origin) => origin.commandId === key && origin.nodeId === input.nodeId) ||
          child !== currentSettingsChild() ||
          !live.open ||
          !live.connected ||
          captured.generation !== live.generation ||
          captured.profileId !== live.profileId ||
          captured.sessionId !== live.sessionId ||
          captured.connected !== live.connected
        )
          return;
        // Pending preferences must not hold modal Close or the current-task Stop route.
        void Promise.resolve(handler(input)).then(() => {
          if (!disposed && (key === "models.use" || key === "models.recover")) {
            try {
              resolved = peer.resolveDraft(identity.id);
            } catch {
              resolved = null;
            }
            refresh();
          }
          return null;
        });
      };
    },
    ownKeys(target) {
      reconcileSettings();
      return [
        ...new Set([...Object.keys(target), ...Object.keys(currentSettingsChild()?.actions ?? {})]),
      ];
    },
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
  });

  async function changeSkillsSource(action: "follow" | "freeze" | "detach" | "clear") {
    if (editorMutationBlocked()) return;
    if (
      disposed ||
      closed ||
      !skillsVisible ||
      !isConnected() ||
      saving ||
      profileState !== "available" ||
      !resolved ||
      resolved.profileId !== identity.id ||
      closePromptOpen ||
      deletePromptOpen
    )
      return;
    if (
      (action === "follow" && !peer.setSkillsFollowSource) ||
      (action === "freeze" && !peer.freezeFollowedSkills) ||
      (action === "detach" && !peer.detachSkillsSource) ||
      (action === "clear" && !peer.clearSkillsSelection)
    )
      return;
    if (
      action === "freeze" &&
      (resolved.draftError || peer.getSkillsSourceKind?.(identity.id) !== "follow")
    )
      return;
    const profileId = identity.id,
      revision = selectionRevision,
      visibility = skillsVisibilityGeneration;
    const current = () =>
      !disposed &&
      !closed &&
      isConnected() &&
      skillsVisible &&
      visibility === skillsVisibilityGeneration &&
      revision === selectionRevision &&
      identity.id === profileId;
    saving = true;
    refresh();
    try {
      await skillsUpdates;
      if (!current()) return;
      if (action === "clear") skillsError = undefined;
      if (!(await flushDraftName(profileId)) || !current()) return;
      const result =
        action === "follow"
          ? await peer.setSkillsFollowSource?.(profileId, skillsSourceId.snapshot.value)
          : action === "freeze"
            ? await peer.freezeFollowedSkills?.(profileId)
            : action === "detach"
              ? await peer.detachSkillsSource?.(profileId)
              : await peer.clearSkillsSelection?.(profileId);
      if (!current()) return;
      if (result && (result.status === "invalid" || result.status === "conflict")) {
        status = result.status === "invalid" ? result.error : "Skills source conflict · draft kept";
        resolved = peer.resolveDraft(profileId);
      } else {
        skillsError = undefined;
        resolved = peer.resolveDraft(profileId);
        resetSkillsInput();
        status = "Skills draft updated · Save to publish";
      }
    } catch {
      if (current()) status = mutationFailure("Skills source update failed · draft kept");
    } finally {
      if (!disposed && !closed && revision === selectionRevision && identity.id === profileId) {
        saving = false;
        if (current()) refresh();
      }
    }
  }

  async function changePluginConfigurationSource(
    action: "follow" | "freeze" | "detach",
  ): Promise<void> {
    if (editorMutationBlocked()) return;
    if (
      disposed ||
      closed ||
      !isConnected() ||
      saving ||
      profileState !== "available" ||
      resolved === null ||
      resolved.profileId !== identity.id ||
      (action === "freeze" && (resolved.draftError || pluginConfigurationSourceError)) ||
      (action !== "freeze" && (closePromptOpen || deletePromptOpen))
    )
      return;

    const profileId = identity.id;
    const revision = selectionRevision;
    let sourceProfileId = "";
    if (action === "follow") {
      if (!peer.setPluginConfigurationFollowSource) {
        pluginConfigurationSourceError = "source choice unsupported";
        status = "Plugin configuration source choice unsupported";
        refresh();
        return;
      }
      sourceProfileId = pluginConfigurationSourceId.snapshot.value;
      if (!sourceProfileId.trim()) {
        pluginConfigurationSourceError = "source ID required";
        status = "Plugin configuration source ID required";
        refresh();
        return;
      }
    } else {
      const sourceKind = peer.getPluginConfigurationSourceKind?.(profileId);
      if (action === "freeze") {
        if (!peer.freezeFollowedPluginConfiguration) {
          status = "Plugin configuration snapshot unsupported";
          refresh();
          return;
        }
        if (sourceKind !== "follow") {
          status =
            sourceKind === "snapshot"
              ? "Plugin configuration is already frozen"
              : "No followed plugin configuration to freeze";
          refresh();
          return;
        }
      } else {
        if (!peer.detachPluginConfigurationSource) {
          status = "Plugin configuration detach unsupported";
          refresh();
          return;
        }
        if (sourceKind !== "follow" && sourceKind !== "snapshot") {
          status =
            sourceKind === "none"
              ? "Plugin configuration already detached"
              : "Plugin configuration source unavailable";
          refresh();
          return;
        }
      }
    }

    const stillSelected = (): boolean =>
      !disposed && revision === selectionRevision && identity.id === profileId;
    const preview = (): boolean => {
      try {
        resolved = peer.resolveDraft(profileId);
        return true;
      } catch {
        pluginConfigurationSourceError = "preview unavailable";
        status = "Plugin configuration preview unavailable · draft kept";
        return false;
      }
    };
    saving = true;
    status =
      action === "follow"
        ? "Updating plugin configuration source"
        : action === "freeze"
          ? "Freezing plugin configuration"
          : "Detaching plugin configuration";
    refresh();
    try {
      const result =
        action === "follow"
          ? await (peer.setPluginConfigurationFollowSource?.(profileId, sourceProfileId) ?? {
              status: "invalid",
              reason: "invalid-draft",
              error: "source choice unsupported",
            })
          : action === "freeze"
            ? await (peer.freezeFollowedPluginConfiguration?.(profileId) ?? {
                status: "invalid",
                error: "snapshot unsupported",
              })
            : await (peer.detachPluginConfigurationSource?.(profileId) ?? {
                status: "invalid",
                error: "detach unsupported",
              });
      if (!stillSelected()) return;
      saving = false;

      if (result.status === "conflict") {
        pluginConfigurationSourceError = "source changed since the draft was opened";
        status = `Plugin configuration ${action} conflict · draft kept`;
      } else if (result.status === "invalid") {
        pluginConfigurationSourceError = result.error;
        status =
          "reason" in result
            ? `${followSourceRejection(result.reason)} · draft kept`
            : `Plugin configuration ${action} invalid · draft kept`;
        if (!preview()) {
          refresh();
          return;
        }
      } else if (
        result.status === "updated" ||
        result.status === "frozen" ||
        result.status === "detached"
      ) {
        pluginConfigurationSourceError = undefined;
        pluginConfigurationSourceId.setValue(action === "follow" ? sourceProfileId : "");
        if (!preview()) {
          refresh();
          return;
        }
        status = resolved?.draftError
          ? "Plugin configuration source rejected · draft kept"
          : action === "follow"
            ? `Following plugin configuration from ${sourceProfileId}`
            : `Plugin configuration ${action === "freeze" ? "frozen" : "detached"} in draft · Save to publish`;
      } else {
        status =
          action === "freeze"
            ? "No followed plugin configuration to freeze"
            : "Plugin configuration already detached";
      }
      refresh();
    } catch {
      if (!stillSelected()) return;
      saving = false;
      if (action === "follow") pluginConfigurationSourceError = "source update failed";
      status = mutationFailure(`Plugin configuration ${action} failed · draft kept`);
      refresh();
    }
  }

  async function changeInstructionsSource(action: "follow" | "freeze" | "detach"): Promise<void> {
    if (editorMutationBlocked()) return;
    if (
      disposed ||
      closed ||
      !isConnected() ||
      saving ||
      profileState !== "available" ||
      resolved === null ||
      resolved.profileId !== identity.id ||
      (action === "freeze" && (resolved.draftError || instructionsSourceError)) ||
      (action !== "freeze" && (closePromptOpen || deletePromptOpen))
    )
      return;

    const profileId = identity.id;
    const revision = selectionRevision;
    let sourceProfileId = "";
    if (action === "follow") {
      if (!peer.setInstructionsFollowSource) {
        instructionsSourceError = "source choice unsupported";
        status = "Instructions source choice unsupported";
        refresh();
        return;
      }
      sourceProfileId = instructionsSourceId.snapshot.value;
      if (!sourceProfileId.trim()) {
        instructionsSourceError = "source ID required";
        status = "Instructions source ID required";
        refresh();
        return;
      }
    } else {
      const sourceKind = peer.getInstructionsSourceKind?.(profileId);
      if (action === "freeze") {
        if (!peer.freezeFollowedInstructions) {
          status = "Instructions snapshot unsupported";
          refresh();
          return;
        }
        if (sourceKind !== "follow") {
          status =
            sourceKind === "snapshot"
              ? "Instructions are already frozen"
              : "No followed instructions to freeze";
          refresh();
          return;
        }
      } else {
        if (!peer.detachInstructionsSource) {
          status = "Instructions detach unsupported";
          refresh();
          return;
        }
        if (sourceKind !== "follow" && sourceKind !== "snapshot") {
          status =
            sourceKind === "none"
              ? "Instructions already detached"
              : "Instructions source unavailable";
          refresh();
          return;
        }
      }
    }

    const stillSelected = (): boolean =>
      !disposed && revision === selectionRevision && identity.id === profileId;
    saving = true;
    status =
      action === "follow"
        ? "Updating instructions source"
        : action === "freeze"
          ? "Freezing followed instructions"
          : "Detaching instructions";
    refresh();
    if (!(await flushInstructions(profileId))) {
      if (stillSelected()) {
        saving = false;
        status = "Instructions update failed · draft kept";
        refresh();
      }
      return;
    }
    try {
      const result =
        action === "follow"
          ? await (peer.setInstructionsFollowSource?.(profileId, sourceProfileId) ?? {
              status: "invalid",
              reason: "invalid-draft",
              error: "source choice unsupported",
            })
          : action === "freeze"
            ? await (peer.freezeFollowedInstructions?.(profileId) ?? {
                status: "invalid",
                error: "snapshot unsupported",
              })
            : await (peer.detachInstructionsSource?.(profileId) ?? {
                status: "invalid",
                error: "detach unsupported",
              });
      if (!stillSelected()) return;
      saving = false;
      if (result.status === "conflict") {
        instructionsSourceError = "source changed since the draft was opened";
        status = `Instructions ${action} conflict · draft kept`;
      } else if (result.status === "invalid") {
        instructionsSourceError = result.error;
        status =
          "reason" in result
            ? `${followSourceRejection(result.reason)} · draft kept`
            : `Instructions ${action} invalid · draft kept`;
        try {
          resolved = peer.resolveDraft(profileId);
        } catch {
          status = "Instructions preview unavailable · draft kept";
        }
      } else if (
        result.status === "updated" ||
        result.status === "frozen" ||
        result.status === "detached"
      ) {
        instructionsSourceError = undefined;
        instructionsSourceId.setValue(action === "follow" ? sourceProfileId : "");
        try {
          resolved = peer.resolveDraft(profileId);
          setInstructionsInput(instructionsValue(resolved));
          status = resolved.draftError
            ? "Instructions source rejected · draft kept"
            : action === "follow"
              ? `Following instructions from ${sourceProfileId}`
              : `Instructions ${action === "freeze" ? "frozen" : "detached"} in draft · Save to publish`;
        } catch {
          instructionsSourceError = "preview unavailable";
          status = "Instructions preview unavailable · draft kept";
        }
      } else {
        status =
          action === "freeze"
            ? "No followed instructions to freeze"
            : "Instructions already detached";
      }
      refresh();
    } catch {
      if (!stillSelected()) return;
      saving = false;
      if (action === "follow") instructionsSourceError = "source update failed";
      status = mutationFailure(`Instructions ${action} failed · draft kept`);
      refresh();
    }
  }

  return {
    source: editorSource,
    actions,
    // Native hosts validate each supplied command/node/route against this live projection.
    getActionOrigins(): readonly Readonly<{ commandId: string; nodeId: string }>[] {
      reconcileSettings();
      reconcileProfileOrigins();
      return profileOrigins;
    },
    setSkillsVisible(visible: boolean, workspaceIdentity: string): void {
      if (visible === skillsVisible && workspaceIdentity === skillsWorkspaceIdentity) return;
      skillsVisible = visible;
      skillsWorkspaceIdentity = workspaceIdentity;
      skillsVisibilityGeneration++;
    },
    appearancePreview(): ProfileAppearancePreview | undefined {
      if (
        resolved === null ||
        resolved.profileId !== identity.id ||
        resolved.draftError ||
        appearanceSourceError
      )
        return undefined;
      return {
        profileId: identity.id,
        theme: themeValue(resolved),
        settings: optionalAppearanceSettings(resolved),
      };
    },
    toggleOptionalAppearance(): void {
      if (editorMutationBlocked()) return;
      if (disposed || closed || saving || closePromptOpen || deletePromptOpen) return;
      optionalAppearanceOpen = !optionalAppearanceOpen;
      if (optionalAppearanceOpen) optionalAppearanceTab = "colors";
      appearanceColorRoleOpen = false;
      refresh();
    },
    setOptionalAppearanceTab(tab: "colors" | "modes"): void {
      if (editorMutationBlocked()) return;
      if (disposed || closed || saving || closePromptOpen || deletePromptOpen) return;
      optionalAppearanceTab = tab;
      appearanceColorRoleOpen = false;
      refresh();
    },
    openAppearanceColorRoles(): void {
      if (editorMutationBlocked()) return;
      if (disposed || closed || saving || closePromptOpen || deletePromptOpen) return;
      appearanceColorRoleOpen = true;
      refresh();
    },
    closeAppearanceColorRoles(): void {
      if (editorMutationBlocked()) return;
      if (disposed || closed || saving) return;
      appearanceColorRoleOpen = false;
      refresh();
    },
    selectAppearanceColorRole(role: AppearanceColorRole): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        saving ||
        closePromptOpen ||
        deletePromptOpen ||
        !APPEARANCE_COLOR_ROLES.includes(role)
      )
        return;
      selectedAppearanceColorRole = role;
      appearanceColorRoleOpen = false;
      setAppearanceColorInput(resolved);
      refresh();
    },
    selectProviderBindingChoice(context: UIActionContext): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        saving ||
        profileState !== "available" ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        closePromptOpen ||
        deletePromptOpen ||
        providerBindingChoicesProfileId !== identity.id ||
        providerBindingChoicesState !== "ready" ||
        providerBindingSelectionError
      )
        return;
      const selection = dispatchControllerAction(providerBindingSelection, context, {
        commandId: "selection.select",
      });
      if (!selection.ok) {
        status = "Configured provider choice unavailable";
        refresh();
        return;
      }
      const choiceId = selection.value.snapshot.selectedId;
      const choice = providerBindingChoices.find(({ id }) => id === choiceId);
      if (!choice) {
        status = "Configured provider choice unavailable";
        refresh();
        return;
      }
      selectedProviderBindingChoiceId = choice.id;
      status = "Configured provider choice selected · use provider to preview";
      refresh();
    },
    async useSelectedProviderBinding(): Promise<void> {
      if (editorMutationBlocked()) return;
      if (!canPublishSettingsDraft()) return;
      if (
        disposed ||
        closed ||
        !isConnected() ||
        saving ||
        profileState !== "available" ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        resolved.draftError ||
        closePromptOpen ||
        deletePromptOpen ||
        providerBindingSelectionError
      )
        return;
      const choiceId = selectedProviderBindingChoiceId;
      const choice = choiceId
        ? providerBindingChoices.find(({ id }) => id === choiceId)
        : undefined;
      if (!choice || !peer.selectProviderBinding) {
        status = "Configured provider selection unavailable";
        refresh();
        return;
      }
      const profileId = identity.id;
      const revision = selectionRevision;
      const stillSelected = (): boolean =>
        !disposed && !closed && revision === selectionRevision && identity.id === profileId;
      saving = true;
      status = "Selecting configured provider";
      refresh();
      try {
        const updated = await peer.selectProviderBinding(
          profileId,
          choice.binding.credentialReference,
          choice.binding.modelReference,
        );
        if (!stillSelected()) return;
        const references = updated.sections.authReferences.values;
        if (
          updated.profileId !== profileId ||
          references["credentialReference"] !== choice.binding.credentialReference ||
          references["modelReference"] !== choice.binding.modelReference
        ) {
          saving = false;
          providerBindingSelectionError = true;
          status = "Provider selection preview did not match · draft outcome unknown";
          refresh();
          return;
        }
        resolved = updated;
        authReferencesSourceError = undefined;
        saving = false;
        providerBindingSelectionError = false;
        status = updated.draftError
          ? "Provider binding selected · profile preview rejected"
          : `${choice.label} selected · Save to publish`;
      } catch {
        if (!stillSelected()) return;
        saving = false;
        providerBindingSelectionError = true;
        status = mutationFailure("Provider selection failed · draft outcome unknown");
      }
      refresh();
    },
    async previewAppearanceColor(): Promise<void> {
      if (editorMutationBlocked()) return;
      const color = appearanceColorInput.snapshot.value;
      if (!/^#[\da-f]{6}$/iu.test(color)) {
        status = "Invalid color · use exactly #rrggbb; preview unchanged";
        refresh();
        return;
      }
      const warning = lowContrastWarning(selectedAppearanceColorRole, color, getPalette?.());
      await updateOptionalAppearance(
        { updates: { colors: { [selectedAppearanceColorRole]: color } } },
        warning
          ? "Low contrast preview · inspect before saving"
          : "Temporary preview · Save to publish",
      );
    },
    async previewAppearancePreset(name: NamedAppearancePresetName): Promise<void> {
      await updateAppearancePreset(name);
    },
    async resetAppearanceColor(): Promise<void> {
      await updateOptionalAppearance(
        { clear: [`colors.${selectedAppearanceColorRole}`] },
        "Appearance color reset · Save to publish",
      );
    },
    async toggleAppearanceContrast(): Promise<void> {
      const current = optionalAppearanceSettings(resolved).contrast ?? "normal";
      await updateOptionalAppearance(
        { updates: { contrast: current === "high" ? "normal" : "high" } },
        "Temporary preview · Save to publish",
      );
    },
    async resetAppearanceContrast(): Promise<void> {
      await updateOptionalAppearance({ clear: ["contrast"] }, "Contrast reset · Save to publish");
    },
    async toggleAppearanceSpacing(): Promise<void> {
      const current = optionalAppearanceSettings(resolved).spacing ?? "comfortable";
      await updateOptionalAppearance(
        { updates: { spacing: current === "compact" ? "comfortable" : "compact" } },
        "Temporary preview · Save to publish",
      );
    },
    async resetAppearanceSpacing(): Promise<void> {
      await updateOptionalAppearance({ clear: ["spacing"] }, "Spacing reset · Save to publish");
    },
    async toggleAppearanceTextDisplay(): Promise<void> {
      const current = optionalAppearanceSettings(resolved).textDisplay ?? "unicode";
      await updateOptionalAppearance(
        { updates: { textDisplay: current === "ascii" ? "unicode" : "ascii" } },
        "Temporary preview · Save to publish",
      );
    },
    async resetAppearanceTextDisplay(): Promise<void> {
      await updateOptionalAppearance(
        { clear: ["textDisplay"] },
        "Text display reset · Save to publish",
      );
    },
    toggleCompactSection(): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        saving ||
        profileState !== "available" ||
        closePromptOpen ||
        deletePromptOpen
      )
        return;
      compactSection = compactSection === "appearance" ? "authReferences" : "appearance";
      refresh();
    },
    showPluginConfigurationControls(): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        saving ||
        profileState !== "available" ||
        closePromptOpen ||
        deletePromptOpen
      )
        return;
      compactSection = "pluginConfiguration";
      refresh();
    },
    showInstructionsControls(): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        saving ||
        profileState !== "available" ||
        closePromptOpen ||
        deletePromptOpen
      )
        return;
      compactSection = "instructions";
      refresh();
    },
    toggleCompactAuthReferenceDetail(): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        saving ||
        profileState !== "available" ||
        compactSection !== "authReferences" ||
        closePromptOpen ||
        deletePromptOpen
      )
        return;
      compactAuthReferenceDetail =
        compactAuthReferenceDetail === "credentialReference"
          ? "modelReference"
          : "credentialReference";
      refresh();
    },
    openProfileOptions(): void {
      if (editorMutationBlocked()) return;
      if (disposed || closed || saving || !peer.listProfiles) return;
      profilesOpen = true;
      refresh();
    },
    closeProfileOptions(): void {
      if (editorMutationBlocked()) return;
      if (disposed || closed || saving) return;
      profilesOpen = false;
      refresh();
    },
    async selectProfile(profileId: string): Promise<void> {
      if (editorMutationBlocked()) return;
      if (disposed || closed || saving || !isConnected()) return;
      if (profileId === identity.id) {
        if (profilesOpen) {
          profilesOpen = false;
          refresh();
        }
        return;
      }
      if (!peer.selectProfile) return;
      const next = peer.listProfiles?.().find((profile) => profile.id === profileId);
      if (!next) return;
      const priorRevision = selectionRevision;
      const priorProfileId = identity.id;
      saving = true;
      status = `Selecting ${next.label}`;
      refresh();
      try {
        if (!(await flushDraftName(priorProfileId))) {
          saving = false;
          refresh();
          return;
        }
        const snapshot = await peer.selectProfile(profileId);
        if (
          disposed ||
          closed ||
          priorRevision !== selectionRevision ||
          identity.id !== priorProfileId
        )
          return;
        identity = { id: next.id, label: next.label };
        selectionRevision++;
        profilesOpen = false;
        appearanceColorRoleOpen = false;
        profileState = profileDeletionStates.get(next.id) ?? "available";
        saving = false;
        status = "Temporary preview · Save to publish";
        onProfileSelected?.(snapshot);
        await loadProfile();
        refresh();
      } catch {
        if (disposed || priorRevision !== selectionRevision) return;
        saving = false;
        status = "Profile selection failed · current profile kept";
        refresh();
      }
    },
    requestClose(): void {
      if (settingsSearchOpen) {
        closeSettingsSearch();
        return;
      }
      if (settingsDialog || settingsOpening) {
        closeSettings();
        return;
      }
      if (!canPublishSettingsDraft()) {
        status = "Destination outcome unresolved · read back draft in Models before closing";
        refresh();
        return;
      }
      if (disposed || closed || saving || closePromptOpen || deletePromptOpen || !isConnected())
        return;
      if (profileState === "pending") return;
      if (profileState !== "available") {
        closePresentation();
        return;
      }
      const profileId = identity.id;
      const revision = selectionRevision;
      saving = true;
      status = "Checking profile changes";
      refresh();
      void Promise.resolve()
        .then(() => draftNameUpdates)
        .then(async () => {
          if (draftNameInvalid || draftNameUpdateFailed)
            throw new TypeError("profile name is invalid or unavailable");
          if (!(await flushInstructions(profileId)))
            throw new TypeError("profile instructions update is unavailable");
          return peer.hasUnsavedChanges(profileId);
        })
        .then(
          (changed) => {
            if (disposed || closed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            if (
              changed ||
              draftName.snapshot.value !== (peer.getDraftName?.(profileId) ?? identity.label)
            ) {
              closeStatus = "";
              profilePromptGeneration++;
              closePromptOpen = true;
              status = "Unsaved profile changes";
              refresh();
            } else {
              closePresentation();
            }
            return null;
          },
          () => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            status = draftNameInvalid
              ? "Profile name required · draft kept"
              : draftNameUpdateFailed
                ? "Profile name update failed · draft kept"
                : instructionsUpdateFailed
                  ? "Instructions update failed · draft kept"
                  : "Close check failed · draft kept";
            refresh();
            return null;
          },
        );
    },
    async saveAndClose(): Promise<void> {
      if (editorMutationBlocked()) return;
      if (!canPublishSettingsDraft()) return;
      if (disposed || closed || saving || !closePromptOpen || !isConnected()) return;
      if (providerBindingSelectionError) {
        closeStatus = "Provider selection outcome unknown · discard to recover";
        status = closeStatus;
        refresh();
        return;
      }
      if (
        appearanceSourceError ||
        pluginConfigurationSourceError ||
        instructionsSourceError ||
        skillsError ||
        resolved?.draftError
      ) {
        closeStatus = "Draft invalid · correct the inheritance source before saving";
        status = closeStatus;
        refresh();
        return;
      }
      const profileId = identity.id;
      const revision = selectionRevision;
      const stillSelected = (): boolean =>
        !disposed && !closed && revision === selectionRevision && identity.id === profileId;
      const fail = (message: string): void => {
        if (!stillSelected()) return;
        saving = false;
        status = message;
        closeStatus = message;
        refresh();
      };
      saving = true;
      status = "Saving profile before close";
      closeStatus = "Saving profile";
      refresh();
      try {
        if (!(await flushDraftName(profileId))) {
          fail(
            instructionsUpdateFailed
              ? "Instructions update failed · draft kept"
              : draftNameInvalid
                ? "Profile name required · draft kept"
                : "Profile name update failed · draft kept",
          );
          return;
        }
        if (!canPublishSettingsDraft()) {
          fail("Destination outcome unresolved · read back draft in Models before saving");
          return;
        }
        const result = await peer.saveDraft(profileId);
        if (!stillSelected()) return;
        if (result.status === "saved") {
          identity = { id: profileId, label: result.profile.displayName };
          onProfilesChanged?.();
          closePresentation();
          return;
        }
        fail(
          result.status === "conflict"
            ? "Save conflict · draft kept"
            : "Draft invalid · saved value kept",
        );
      } catch {
        fail(
          isConnected() ? "Save failed · draft kept" : "Connection lost · profile outcome unknown",
        );
      }
    },
    discardAndClose(): void {
      if (editorMutationBlocked()) return;
      if (!canPublishSettingsDraft()) return;
      if (disposed || closed || saving || !closePromptOpen || !isConnected()) return;
      const profileId = identity.id;
      const revision = selectionRevision;
      saving = true;
      status = "Discarding profile changes";
      refresh();
      void Promise.resolve()
        .then(async () => {
          await instructionsUpdates;
          return peer.discardDraft(profileId);
        })
        .then(
          async (discarded) => {
            if (disposed || closed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            if (!discarded) {
              saving = false;
              closeStatus = "Discard failed · draft kept";
              status = closeStatus;
              refresh();
              return null;
            }
            try {
              const restored = peer.loadDraft
                ? await peer.loadDraft(profileId)
                : (peer.openDraft(profileId), peer.resolveDraft(profileId));
              if (disposed || closed || revision !== selectionRevision || identity.id !== profileId)
                return null;
              resolved = restored;
              setAppearanceColorInput(restored);
              appearanceSourceError = undefined;
            } catch {
              if (disposed || closed || revision !== selectionRevision || identity.id !== profileId)
                return null;
              resolved = null;
              saving = false;
              closePromptOpen = false;
              closeStatus = "Discarded · saved profile preview unavailable";
              status = closeStatus;
              refresh();
              return null;
            }
            closePresentation();
            return null;
          },
          () => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            closeStatus = isConnected()
              ? "Discard failed · draft kept"
              : "Connection lost · profile outcome unknown";
            status = closeStatus;
            refresh();
            return null;
          },
        );
    },
    cancelClose(): void {
      if (editorMutationBlocked()) return;
      if (disposed || closed || saving || !closePromptOpen) return;
      closePromptOpen = false;
      closeStatus = "";
      status = "Close canceled · draft kept";
      refresh();
    },
    requestDelete(): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        saving ||
        closePromptOpen ||
        deletePromptOpen ||
        profileState !== "available" ||
        !isConnected()
      )
        return;
      if (!peer.deleteProfile) {
        status = "Deletion unsupported by this client";
        refresh();
        return;
      }
      deletePromptProfileId = identity.id;
      deletePromptRevision = selectionRevision;
      profilePromptGeneration++;
      deletePromptOpen = true;
      status = "Delete confirmation required";
      refresh();
    },
    confirmDelete(): void {
      if (editorMutationBlocked()) return;
      if (disposed || closed || saving || !deletePromptOpen || !isConnected()) return;
      const profileId = deletePromptProfileId;
      const revision = deletePromptRevision;
      if (
        profileId === null ||
        disposed ||
        closed ||
        revision !== selectionRevision ||
        identity.id !== profileId
      )
        return;
      if (!peer.deleteProfile) {
        deletePromptOpen = false;
        deletePromptProfileId = null;
        status = "Deletion unsupported by this client";
        refresh();
        return;
      }
      saving = true;
      profileState = "pending";
      profileDeletionStates.set(profileId, "pending");
      resolved = null;
      status = "Deleting profile";
      deletePromptOpen = false;
      deletePromptProfileId = null;
      refresh();
      const settle = (state: "deleted" | "unknown"): void => {
        if (profileDeletionStates.get(profileId) !== "pending") return;
        profileDeletionStates.set(profileId, state);
        if (disposed || closed || identity.id !== profileId) return;
        saving = false;
        profileState = state;
        resolved = null;
        status =
          state === "deleted"
            ? "Profile deleted · future defaults"
            : "Delete failed · outcome unknown; profile may have changed";
        refresh();
      };
      void (async () => {
        await instructionsUpdates;
        if (disposed || closed || revision !== selectionRevision || identity.id !== profileId)
          return;
        let response: void | RemoteWorkspaceSnapshot | Promise<void | RemoteWorkspaceSnapshot>;
        try {
          response = peer.deleteProfile?.(profileId);
        } catch {
          settle("unknown");
          return;
        }
        void Promise.resolve(response).then(
          (snapshot) => {
            if (snapshot) {
              onProfilesChanged?.(snapshot);
              closePresentation();
            }
            settle("deleted");
            return null;
          },
          () => {
            settle("unknown");
            return null;
          },
        );
      })();
    },
    cancelDelete(): void {
      if (editorMutationBlocked()) return;
      if (disposed || closed || saving || !deletePromptOpen) return;
      const profileId = deletePromptProfileId;
      const revision = deletePromptRevision;
      deletePromptOpen = false;
      deletePromptProfileId = null;
      if (revision !== selectionRevision || profileId !== identity.id) return;
      status = "Deletion canceled · profile kept";
      refresh();
    },
    async toggleTheme(): Promise<void> {
      if (editorMutationBlocked()) return;
      if (
        !isConnected() ||
        closed ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        resolved.draftError ||
        appearanceSourceError ||
        saving
      )
        return;
      const profileId = identity.id;
      const revision = selectionRevision;
      const nextTheme = themeValue(resolved) === "dark" ? "light" : "dark";
      saving = true;
      status = "Updating appearance preview";
      refresh();
      try {
        await peer.setAppearanceTheme(profileId, nextTheme);
        if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
        resolved = peer.resolveDraft(profileId);
        setAppearanceColorInput(resolved);
        saving = false;
        status = resolved.draftError
          ? "Preview rejected · saved value kept"
          : "Temporary preview · Save to publish";
      } catch {
        if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
        saving = false;
        status = mutationFailure("Appearance preview failed · draft kept");
      }
      refresh();
    },
    revertTheme(): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        !isConnected() ||
        profileState !== "available" ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        resolved.draftError ||
        appearanceSourceError ||
        saving
      )
        return;
      if (!peer.revertAppearanceTheme) {
        status = "This client cannot revert";
        refresh();
        return;
      }
      if (!hasLocalThemeOverride(identity, resolved)) return;
      const profileId = identity.id;
      const revision = selectionRevision;
      saving = true;
      status = "Reverting theme preview";
      refresh();
      void Promise.resolve()
        .then(() => peer.revertAppearanceTheme?.(profileId) ?? false)
        .then(
          (changed) => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            if (changed) {
              resolved = peer.resolveDraft(profileId);
              setAppearanceColorInput(resolved);
            }
            saving = false;
            status = changed
              ? resolved?.draftError
                ? "Preview rejected · saved value kept"
                : "Temporary preview · Save to publish"
              : "No saved theme override to revert";
            refresh();
            return null;
          },
          () => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            status = mutationFailure("Theme revert failed · draft kept");
            refresh();
            return null;
          },
        );
    },
    freezeAppearance(): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        !isConnected() ||
        saving ||
        profileState !== "available" ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        resolved.draftError ||
        appearanceSourceError
      )
        return;
      if (!peer.freezeFollowedAppearance || !peer.getAppearanceSourceKind) {
        status = "Appearance snapshot unsupported";
        refresh();
        return;
      }
      const profileId = identity.id;
      const sourceKind = peer.getAppearanceSourceKind(profileId);
      if (sourceKind !== "follow") {
        status =
          sourceKind === "snapshot"
            ? "Appearance is already a snapshot"
            : sourceKind === "none"
              ? "No followed appearance to freeze"
              : "Appearance source unavailable";
        refresh();
        return;
      }
      const revision = selectionRevision;
      saving = true;
      status = "Freezing followed appearance";
      refresh();
      void Promise.resolve()
        .then(
          () =>
            peer.freezeFollowedAppearance?.(profileId) ?? {
              status: "invalid",
              error: "unsupported",
            },
        )
        .then(
          (result) => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            if (result.status === "frozen") {
              resolved = peer.resolveDraft(profileId);
              setAppearanceColorInput(resolved);
              status = "Appearance frozen in draft · Save to publish";
            } else if (result.status === "conflict") {
              status = "Freeze conflict · draft kept";
            } else if (result.status === "invalid") {
              status = "Appearance snapshot invalid · draft kept";
            } else {
              status = "No followed appearance to freeze";
            }
            refresh();
            return null;
          },
          () => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            status = mutationFailure("Appearance snapshot failed · draft kept");
            refresh();
            return null;
          },
        );
    },
    detachAppearance(): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        !isConnected() ||
        saving ||
        profileState !== "available" ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        closePromptOpen ||
        deletePromptOpen
      )
        return;
      if (!peer.detachAppearanceSource || !peer.getAppearanceSourceKind) {
        status = "Appearance detach unsupported";
        refresh();
        return;
      }
      const profileId = identity.id;
      const sourceKind = peer.getAppearanceSourceKind(profileId);
      if (sourceKind !== "follow" && sourceKind !== "snapshot") {
        status =
          sourceKind === "none" ? "Appearance already detached" : "Appearance source unavailable";
        refresh();
        return;
      }
      const revision = selectionRevision;
      saving = true;
      status = "Detaching appearance";
      refresh();
      void Promise.resolve()
        .then(
          () =>
            peer.detachAppearanceSource?.(profileId) ?? { status: "invalid", error: "unsupported" },
        )
        .then(
          (result) => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            if (result.status === "detached") {
              appearanceSourceError = undefined;
              appearanceSourceId.setValue("");
              resolved = peer.resolveDraft(profileId);
              setAppearanceColorInput(resolved);
              status = resolved.draftError
                ? "Appearance detached · correct remaining draft error before saving"
                : "Appearance detached in draft · Save to publish";
            } else if (result.status === "conflict") {
              status = "Detach conflict · draft kept";
            } else if (result.status === "invalid") {
              appearanceSourceError = result.error;
              status = "Appearance detach invalid · draft kept";
            } else {
              status = "Appearance already detached";
            }
            refresh();
            return null;
          },
          () => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            status = mutationFailure("Appearance detach failed · draft kept");
            refresh();
            return null;
          },
        );
    },
    followAppearanceSource(): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        !isConnected() ||
        saving ||
        profileState !== "available" ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        closePromptOpen ||
        deletePromptOpen
      )
        return;
      if (!peer.setAppearanceFollowSource) {
        appearanceSourceError = "source choice unsupported";
        status = "Appearance source choice unsupported";
        refresh();
        return;
      }
      const sourceProfileId = appearanceSourceId.snapshot.value;
      if (!sourceProfileId.trim()) {
        appearanceSourceError = "source ID required";
        status = "Appearance source ID required";
        refresh();
        return;
      }
      const profileId = identity.id;
      const revision = selectionRevision;
      saving = true;
      status = "Updating appearance source";
      refresh();
      void Promise.resolve()
        .then(
          () =>
            peer.setAppearanceFollowSource?.(profileId, sourceProfileId) ??
            ({
              status: "invalid",
              reason: "invalid-draft",
              error: "source choice unsupported",
            } as const),
        )
        .then(
          (result) => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            if (result.status === "conflict") {
              appearanceSourceError = "source changed since the draft opened";
              status = "Appearance source conflict · draft kept";
              refresh();
              return null;
            }
            try {
              resolved = peer.resolveDraft(profileId);
              setAppearanceColorInput(resolved);
            } catch {
              appearanceSourceError = "preview unavailable";
              status = "Appearance preview unavailable · draft kept";
              refresh();
              return null;
            }
            appearanceSourceError =
              result.status === "invalid" ? result.error : (resolved.draftError ?? undefined);
            status =
              result.status === "invalid"
                ? `${followSourceRejection(result.reason)} · draft kept`
                : resolved.draftError
                  ? "Appearance source rejected · draft kept"
                  : `Following ${sourceProfileId} · ${themeValue(resolved)} · ${sourceLabel(identity, resolved.sections.appearance.provenance["/theme"])}`;
            refresh();
            return null;
          },
          () => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            appearanceSourceError = "source update failed";
            status = mutationFailure("Appearance source update failed · draft kept");
            refresh();
            return null;
          },
        );
    },
    freezeAuthReferences(): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        !isConnected() ||
        saving ||
        profileState !== "available" ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        resolved.draftError
      )
        return;
      if (!peer.freezeFollowedAuthReferences || !peer.getAuthReferencesSourceKind) {
        status = "Auth reference snapshot unsupported";
        refresh();
        return;
      }
      const profileId = identity.id;
      const sourceKind = peer.getAuthReferencesSourceKind(profileId);
      if (sourceKind !== "follow") {
        status =
          sourceKind === "snapshot"
            ? "Auth references are already frozen"
            : sourceKind === "none"
              ? "No followed auth references to freeze"
              : "Auth source unavailable";
        refresh();
        return;
      }
      const revision = selectionRevision;
      saving = true;
      status = "Freezing auth references";
      refresh();
      void Promise.resolve()
        .then(
          () =>
            peer.freezeFollowedAuthReferences?.(profileId) ?? {
              status: "invalid",
              error: "unsupported",
            },
        )
        .then(
          (result) => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            if (result.status === "frozen") {
              authReferencesSourceError = undefined;
              authReferencesSourceId.setValue("");
              resolved = peer.resolveDraft(profileId);
              status = "Auth references frozen in draft · Save to publish";
            } else if (result.status === "conflict") {
              authReferencesSourceError = "source changed since the draft opened";
              status = "Auth reference freeze conflict · draft kept";
            } else if (result.status === "invalid") {
              authReferencesSourceError = result.error;
              status = "Auth reference snapshot invalid · draft kept";
            } else {
              status = "No followed auth references to freeze";
            }
            refresh();
            return null;
          },
          () => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            status = mutationFailure("Auth reference snapshot failed · draft kept");
            refresh();
            return null;
          },
        );
    },
    detachAuthReferences(): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        !isConnected() ||
        saving ||
        profileState !== "available" ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        closePromptOpen ||
        deletePromptOpen
      )
        return;
      if (!peer.detachAuthReferencesSource || !peer.getAuthReferencesSourceKind) {
        status = "Auth reference detach unsupported";
        refresh();
        return;
      }
      const profileId = identity.id;
      const sourceKind = peer.getAuthReferencesSourceKind(profileId);
      if (sourceKind !== "follow" && sourceKind !== "snapshot") {
        status =
          sourceKind === "none" ? "Auth references already detached" : "Auth source unavailable";
        refresh();
        return;
      }
      const revision = selectionRevision;
      saving = true;
      status = "Detaching auth references";
      refresh();
      void Promise.resolve()
        .then(
          () =>
            peer.detachAuthReferencesSource?.(profileId) ?? {
              status: "invalid",
              error: "unsupported",
            },
        )
        .then(
          (result) => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            if (result.status === "detached") {
              authReferencesSourceError = undefined;
              authReferencesSourceId.setValue("");
              resolved = peer.resolveDraft(profileId);
              status = resolved.draftError
                ? "Auth references detached · correct remaining draft error before saving"
                : "Auth references detached in draft · Save to publish";
            } else if (result.status === "conflict") {
              authReferencesSourceError = "source changed since the draft opened";
              status = "Auth reference detach conflict · draft kept";
            } else if (result.status === "invalid") {
              authReferencesSourceError = result.error;
              status = "Auth reference detach invalid · draft kept";
            } else {
              status = "Auth references already detached";
            }
            refresh();
            return null;
          },
          () => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            status = mutationFailure("Auth reference detach failed · draft kept");
            refresh();
            return null;
          },
        );
    },
    followAuthReferencesSource(): void {
      if (editorMutationBlocked()) return;
      if (
        disposed ||
        closed ||
        !isConnected() ||
        saving ||
        profileState !== "available" ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        closePromptOpen ||
        deletePromptOpen
      )
        return;
      if (!peer.setAuthReferencesFollowSource) {
        authReferencesSourceError = "source choice unsupported";
        status = "Auth reference source choice unsupported";
        refresh();
        return;
      }
      const sourceProfileId = authReferencesSourceId.snapshot.value;
      if (!sourceProfileId.trim()) {
        authReferencesSourceError = "source ID required";
        status = "Auth reference source ID required";
        refresh();
        return;
      }
      const profileId = identity.id;
      const revision = selectionRevision;
      saving = true;
      status = "Updating auth reference source";
      refresh();
      void Promise.resolve()
        .then(
          () =>
            peer.setAuthReferencesFollowSource?.(profileId, sourceProfileId) ??
            ({
              status: "invalid",
              reason: "invalid-draft",
              error: "source choice unsupported",
            } as const),
        )
        .then(
          (result) => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            if (result.status === "conflict") {
              authReferencesSourceError = "source changed since the draft opened";
              status = "Auth reference source conflict · draft kept";
              refresh();
              return null;
            }
            try {
              resolved = peer.resolveDraft(profileId);
            } catch {
              authReferencesSourceError = "preview unavailable";
              status = "Auth reference preview unavailable · draft kept";
              refresh();
              return null;
            }
            authReferencesSourceError =
              result.status === "invalid" ? result.error : (resolved.draftError ?? undefined);
            if (result.status === "updated") authReferencesSourceId.setValue(sourceProfileId);
            status =
              result.status === "invalid"
                ? `${followSourceRejection(result.reason)} · draft kept`
                : resolved.draftError
                  ? "Auth reference source rejected · draft kept"
                  : `Following auth references from ${sourceProfileId}`;
            refresh();
            return null;
          },
          () => {
            if (disposed || revision !== selectionRevision || identity.id !== profileId)
              return null;
            saving = false;
            authReferencesSourceError = "source update failed";
            status = mutationFailure("Auth reference source update failed · draft kept");
            refresh();
            return null;
          },
        );
    },
    freezePluginConfiguration: () => changePluginConfigurationSource("freeze"),
    detachPluginConfiguration: () => changePluginConfigurationSource("detach"),
    followPluginConfigurationSource: () => changePluginConfigurationSource("follow"),
    freezeInstructions: () => changeInstructionsSource("freeze"),
    detachInstructions: () => changeInstructionsSource("detach"),
    followInstructionsSource: () => changeInstructionsSource("follow"),
    async discard(): Promise<void> {
      if (editorMutationBlocked()) return;
      if (!canPublishSettingsDraft()) return;
      if (
        closed ||
        !isConnected() ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        saving
      )
        return;
      const profileId = identity.id;
      const revision = selectionRevision;
      saving = true;
      status = "Discarding profile changes";
      refresh();
      try {
        await draftNameUpdates;
        await instructionsUpdates;
        await skillsUpdates;
        const discarded = await peer.discardDraft(profileId);
        if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
        if (!discarded) throw new Error("profile draft could not be discarded");
        const restored = peer.loadDraft
          ? await peer.loadDraft(profileId)
          : (peer.openDraft(profileId), peer.resolveDraft(profileId));
        if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
        resolved = restored;
        setAppearanceColorInput(restored);
        const savedName =
          peer.listProfiles?.().find((profile) => profile.id === profileId)?.label ??
          peer.getDraftName?.(profileId) ??
          identity.label;
        identity = { id: profileId, label: savedName };
        setDraftNameInput(peer.getDraftName?.(profileId) ?? savedName);
        setInstructionsInput(instructionsValue(restored));
        skillsError = undefined;
        resetSkillsInput();
        saving = false;
        appearanceSourceError = undefined;
        authReferencesSourceError = undefined;
        providerBindingSelectionError = false;
        pluginConfigurationSourceError = undefined;
        instructionsSourceError = undefined;
        instructionsSourceId.setValue(peer.getInstructionsFollowSourceId?.(profileId) ?? "");
        appearanceSourceId.setValue(peer.getAppearanceFollowSourceId?.(profileId) ?? "");
        authReferencesSourceId.setValue(peer.getAuthReferencesFollowSourceId?.(profileId) ?? "");
        pluginConfigurationSourceId.setValue(
          peer.getPluginConfigurationFollowSourceId?.(profileId) ?? "",
        );
        status = "Changes discarded";
      } catch {
        if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
        saving = false;
        status = mutationFailure("Discard failed · draft kept");
      }
      refresh();
    },
    async save(): Promise<void> {
      if (editorMutationBlocked()) return;
      if (!canPublishSettingsDraft()) return;
      if (
        closed ||
        !isConnected() ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        resolved.draftError ||
        appearanceSourceError ||
        pluginConfigurationSourceError ||
        instructionsSourceError ||
        skillsError ||
        providerBindingSelectionError ||
        saving
      )
        return;
      const profileId = identity.id;
      const revision = selectionRevision;
      saving = true;
      status = "Saving profile";
      refresh();
      try {
        if (!(await flushDraftName(profileId))) {
          saving = false;
          status = instructionsUpdateFailed
            ? "Instructions update failed · draft kept"
            : draftNameInvalid
              ? "Profile name required · draft kept"
              : "Profile name update failed · draft kept";
          refresh();
          return;
        }
        if (!canPublishSettingsDraft()) {
          saving = false;
          refresh();
          return;
        }
        const result = await peer.saveDraft(profileId);
        if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
        saving = false;
        if (result.status === "saved") {
          identity = { id: profileId, label: result.profile.displayName };
          setDraftNameInput(result.profile.displayName);
          onProfilesChanged?.();
          status = "Saved";
          await loadProfile("Saved");
          if (profileState === "available" && resolved) status = "Saved";
        } else if (result.status === "conflict") {
          resolved = peer.resolveDraft(profileId);
          status = "Save conflict · draft kept";
        } else {
          resolved = peer.resolveDraft(profileId);
          status = "Draft invalid · saved value kept";
        }
      } catch {
        if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
        saving = false;
        status = mutationFailure("Save failed · draft kept");
      }
      refresh();
    },
    create(): Promise<void> {
      if (closed || disposed || !isConnected() || profileState === "pending")
        return Promise.resolve();
      const profileId = identity.id;
      const revision = selectionRevision;
      const displayName = profileName.snapshot.value;
      return createOrCopy(profileId, revision, "create", () => peer.createProfile(displayName));
    },
    saveAsCopy(): Promise<void> {
      if (editorMutationBlocked()) return Promise.resolve();
      if (!canPublishSettingsDraft()) return Promise.resolve();
      if (
        closed ||
        disposed ||
        !isConnected() ||
        resolved === null ||
        resolved.profileId !== identity.id ||
        appearanceSourceError ||
        pluginConfigurationSourceError ||
        instructionsSourceError ||
        skillsError ||
        providerBindingSelectionError
      )
        return Promise.resolve();
      const profileId = identity.id;
      const revision = selectionRevision;
      const displayName = profileName.snapshot.value;
      return createOrCopy(profileId, revision, "copy", () =>
        peer.saveDraftAsCopy(profileId, displayName),
      );
    },
    updateSelectedProfile(next: ProfileEditorIdentity): void {
      if (disposed || closed) return;
      closeSettings();
      skillsError = undefined;
      selectionRevision++;
      saving = false;
      closePromptOpen = false;
      deletePromptOpen = false;
      deletePromptProfileId = null;
      closeStatus = "";
      identity = next;
      profileState = profileDeletionStates.get(next.id) ?? "available";
      status =
        profileState === "pending"
          ? "Deletion in progress"
          : profileState === "deleted"
            ? "Profile deleted · future defaults"
            : profileState === "unknown"
              ? "Delete failed · outcome unknown; profile may have changed"
              : "Temporary preview · Save to publish";
      void loadProfile();
      refresh();
    },
    dispose(): void {
      disposed = true;
      selectionRevision++;
      settingsGeneration++;
      unsubscribeModels?.();
      models?.dispose();
      retireMcp();
      unsubscribeEditorSource();
      editorSource.dispose();
      source.dispose();
      providerBindingSelection.dispose();
      unsubscribeDraftName?.();
      unsubscribeSettingsSearch?.();
      settingsSearch.dispose();
      settingsSearchResults.dispose();
      unsubscribeSkills?.();
      unsubscribeAppearanceColor?.();
      unsubscribeInstructions?.();
      draftName.dispose();
      profileName.dispose();
      instructionsText.dispose();
      instructionsSourceId.dispose();
      skillsSourceId.dispose();
      skillsSelection.dispose();
      appearanceSourceId.dispose();
      authReferencesSourceId.dispose();
      pluginConfigurationSourceId.dispose();
      appearanceColorInput.dispose();
    },
  };
}
