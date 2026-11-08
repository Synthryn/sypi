/** @jsxImportSource @sytui/react */
import type { ReactElement, ReactNode } from "react";
import { isPluginSlotSelections } from "../../../../packages/protocol/src/plugin-customization-contract.ts";
import {
  modelCapabilities,
  validateModelControls,
  type ModelControls,
  type ModelCapabilities,
} from "../../../../packages/protocol/src/model-controls.ts";
import type {
  ContributionSnapshot,
  ContributionRecord,
} from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import {
  changeLayoutPreference,
  type LayoutPreferenceAction,
} from "./plugin-layout-preferences.ts";

import { type RenderContext, type UIActionContext } from "sytui";
import {
  AppShell,
  GlyphIcon,
  List,
  Panel,
  ScrollArea,
  Stack,
  StatusBar,
  SwatchGroup,
} from "@sytui/react";
import {
  Button,
  ConfirmDialog,
  Dialog,
  Input,
  RichText,
  Select,
  Switch,
  Text,
} from "./palette-kit.tsx";
import {
  ListController,
  TextInputController,
  cx,
  createActionBinding,
  dispatchControllerAction,
  type ButtonProps,
} from "sytui/ui";
import { createReactView, type TaskControls } from "../presentation/react-bridge.tsx";
import {
  OwnActions,
  OwnedAction,
  boundCommand,
  isDirectInput,
} from "../presentation/owned-actions.tsx";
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
  PrivateProfileEditorState,
  PrivateProfileDraftGuard,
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
  type SidebarLayoutV1,
} from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import type {
  RemoteProfilePeer,
  RemoteProfilePeerWithProviderBindings,
  RemoteProfilePeerWithTransfer,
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
import { createMcpSettingsEditor, type McpSettingsEditor } from "../mcp/settings-editor.tsx";
import type { McpContextPeer, McpContextHistory } from "../mcp/context-view.tsx";
import { allocateNodeId } from "../presentation/node-id.ts";
import {
  contextSettings,
  type ContextSettings,
} from "../../../../packages/runtime/src/profiles/context-settings.ts";
import { selectSidebarModules } from "../shell/sidebar-layout.ts";
import {
  railPreferences,
  RAIL_MIN_WIDTH,
  RAIL_MAX_WIDTH,
  type RailSide,
} from "../shell/workspace-rails.ts";
import {
  PROFILE_SETTING_FIELDS,
  profileSettingDefinition,
  type ProfileSettingDefinition,
} from "./setting-catalogue.ts";
import type { ProfileTransferPreview } from "../../../../packages/runtime/src/profiles/import-export.ts";
import { profileTransferWarningText } from "./transfer-warnings.ts";
import {
  fill,
  ink,
  LayoutCards,
  PaletteProvider,
  rowButton,
  SectionHeading,
  SegmentedField,
  NAV_WIDTH,
  SETTINGS_SECTIONS,
  SettingsShell,
  settingsSectionForField,
  ShellCard,
  ShellText,
  ThemeCards,
  type RailCard,
  type SegmentOption,
  type SettingsSectionId,
} from "./settings-shell.tsx";
import { COMPACT_ROW_BUTTON } from "../presentation/one-row-button.ts";
import { createProfileGrantsView, type ProfileGrantsView } from "./grants.tsx";
import type { Starter, StarterOffer } from "../../../../packages/runtime/src/service/grants.ts";
import {
  isPluginExecutionOrder,
  type PluginOrderEntry,
} from "../../../../packages/runtime/src/profiles/plugin-order.ts";

import {
  isProfilePluginSettings,
  type ProfilePluginSettings,
} from "../../../../packages/runtime/src/profiles/plugin-packages.ts";

/** Narrowest viewport that hosts the reference Settings shell's 26-column nav. */
const SETTINGS_SHELL_COLUMNS = 100;
const SETTINGS_SHELL_ROWS = 24;

const presetColor = (hex: string | undefined) => `truecolor:${(hex ?? "#000000").slice(1)}`;

/** Accent swatches of the reference Appearance page; each previews the `coral` color role. */
const ACCENT_SWATCHES = ["#f16a46", "#8b76e8", "#8e9be8"] as const;

export interface ProfileEditorIdentity {
  readonly id: string;
  readonly label: string;
}

export interface ProfileAppearancePreview {
  readonly profileId: string;
  readonly theme: string;
  readonly settings: OptionalAppearanceSettings;
}

export interface ProfileEditorPeer extends Partial<McpContextPeer> {
  getLayoutSnapshot?(profileId: string): ContributionSnapshot | undefined;
  readonly getMcpContextHistory?: () => McpContextHistory;
  getContextSourceKind?: RemoteProfilePeer["getContextSourceKind"];
  getContextFollowSourceId?: RemoteProfilePeer["getContextFollowSourceId"];
  setContextSettings?: RemoteProfilePeer["setContextSettings"];
  setContextSource?: RemoteProfilePeer["setContextSource"];
  openProfileEditor?: RemoteProfilePeerWithTransfer["openProfileEditor"];
  setSidebarLayout?: RemoteProfilePeerWithTransfer["setSidebarLayout"];
  saveProfileEditor?: RemoteProfilePeerWithTransfer["saveProfileEditor"];
  discardProfileEditor?: RemoteProfilePeerWithTransfer["discardProfileEditor"];
  getProfileEditorState?: RemoteProfilePeerWithTransfer["getProfileEditorState"];
  exportProfile?: RemoteProfilePeerWithTransfer["exportProfile"];
  openWorkspace?: RemoteProfilePeer["openWorkspace"];
  previewInstructions?: RemoteProfilePeer["previewInstructions"];
  listReportedModels?: RemoteProfilePeerWithProviderBindings["listReportedModels"];
  refreshMcpTools?: RemoteProfilePeer["refreshMcpTools"];
  listMcpConnections?: RemoteProfilePeer["listMcpConnections"];
  connectMcpServer?: RemoteProfilePeer["connectMcpServer"];
  disconnectMcpServer?: RemoteProfilePeer["disconnectMcpServer"];
  getMcpSettings?: RemoteProfilePeer["getMcpSettings"];
  setMcpSettings?: RemoteProfilePeer["setMcpSettings"];
  clearMcpSettings?: RemoteProfilePeer["clearMcpSettings"];
  getMcpCredentialStatus?: RemoteProfilePeer["getMcpCredentialStatus"];
  setMcpBearerToken?: RemoteProfilePeer["setMcpBearerToken"];
  clearMcpCredential?: RemoteProfilePeer["clearMcpCredential"];
  listProfileGrants?: RemoteProfilePeer["listProfileGrants"];
  revokeProfileGrant?: RemoteProfilePeer["revokeProfileGrant"];
  migrateLegacyCommandGrant?: RemoteProfilePeer["migrateLegacyCommandGrant"];
  getStarterOffer?: RemoteProfilePeer["getStarterOffer"];
  confirmStarter?: RemoteProfilePeer["confirmStarter"];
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
  providerAuth?: RemoteProfilePeerWithProviderBindings["providerAuth"];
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
  getPluginSettings?: RemoteProfilePeer["getPluginSettings"];
  setPluginSettings?: RemoteProfilePeer["setPluginSettings"];
  getPluginExecutionOrder?: RemoteProfilePeer["getPluginExecutionOrder"];
  setPluginExecutionOrder?: RemoteProfilePeer["setPluginExecutionOrder"];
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
  createProfile(
    displayName: string,
    starter?: Starter,
  ): ProfileDraftCreateResult | Promise<ProfileDraftCreateResult>;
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

function presetColorsMatch(
  colors: OptionalAppearanceSettings["colors"],
  preset: (typeof NAMED_APPEARANCE_PRESETS)[number],
): boolean {
  return APPEARANCE_COLOR_ROLES.every((role) => {
    const wanted = preset.settings.colors?.[role];
    return wanted === undefined || colors?.[role]?.toLowerCase() === wanted;
  });
}

function optionalAppearanceSettings(profile: ResolvedProfile | null): OptionalAppearanceSettings {
  if (!profile) return {};
  const values = profile.sections.appearance.values;
  const settings: {
    colors?: Partial<Record<AppearanceColorRole, string>>;
    contextUsage?: "show" | "hide";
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
  const usage = values["contextUsage"];
  if (usage === "show" || usage === "hide") settings.contextUsage = usage;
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

type MeasuredGeometry = NonNullable<
  NonNullable<ReturnType<NonNullable<RenderContext["measuredScrollFor"]>>>["commit"]["geometry"]
>;
type MeasuredPlacement = MeasuredGeometry["placements"][number];

function scrollPlacement(
  context: RenderContext | undefined,
  nodeId: string,
):
  | {
      readonly placement: MeasuredPlacement;
      readonly geometry: MeasuredGeometry;
    }
  | undefined {
  const geometry = context?.measuredScrollFor?.(nodeId)?.commit.geometry;
  const placement = geometry?.placements.find((candidate) => candidate.node === nodeId);
  return geometry && placement ? { placement, geometry } : undefined;
}

const FIELD_REVEAL_RENDERS = 4;
const SECTIONS_PAGE_ROWS = 5;

function clampScroll(placement: MeasuredPlacement, row: number): number {
  return Math.max(
    0,
    Math.min(Math.max(0, placement.scrollExtent.height - placement.contentRect.height), row),
  );
}

/** Source of the `boundCommand` generations; every owner, prompt and mount takes a fresh one. */
let editorGenerations = 0;
/** The commands whose ids carry the editor's owner, prompt and mount (`boundCommand`). */
const EDITOR_BOUND_COMMANDS: ReadonlySet<string> = new Set([
  "profile.close.request",
  "profile.close.save",
  "profile.close.cancel",
  "profile.close.dismiss",
  "profile.close.discard",
  "profile.delete.request",
  "profile.delete.confirm",
  "profile.delete.cancel",
  "profile.delete.dismiss",
  "profile.discard",
  "profile.save",
  "profile.create",
  "profile.copy",
  "profile.select.open",
  "profile.select.close",
  ...(["left", "right"] as const).flatMap((side) =>
    (["toggle", "narrower", "wider"] as const).map(
      (action) => `profile.sidebar.rail.${side}.${action}`,
    ),
  ),
]);

export function createProfileEditor(
  initial: ProfileEditorIdentity,
  peer: ProfileEditorPeer,
  onClose: () => void,
  onProfileSelected?: (snapshot: RemoteWorkspaceSnapshot) => void,
  onProfilesChanged?: (snapshot?: RemoteWorkspaceSnapshot) => void,
  isConnected: () => boolean = () => true,
  getPalette?: () => PresentationPalette | undefined,
  modelDraftState: ModelDraftState = {
    unknownDrafts: new Set(),
    pendingDrafts: new Set(),
  },
  renderTaskControls?: (columns: number) => TaskControls,
  getSettingsOwner?: () => string,
  deletionLifetime?: {
    readonly ownerScope: () => string;
    readonly isDeleted: (profileId: string) => boolean;
    readonly captureSuccess: (profileId: string) => () => void;
  },
  /** Focuses a control when the frame being rendered publishes. */
  requestFocus: (nodeId: string) => void = () => undefined,
) {
  type SettingsDialog = "models" | "mcp" | "grants";
  let settingsDialog: SettingsDialog | undefined;
  let settingsGeneration = 0;
  let settingsOpening = false;
  let settingsRevision = -1;
  let settingsProfileId = "";
  let settingsSessionId = "";
  let settingsOwner: string | undefined;
  /** What the last render offered the settings controls; a command is only valid for that frame. */
  let renderedSettings: {
    readonly owner: string | undefined;
    readonly profileId: string;
    readonly revision: number;
    readonly generation: number;
  } = { owner: undefined, profileId: "", revision: -1, generation: -1 };
  let models: ReturnType<typeof createModelBrowser> | undefined;
  let mcp: McpSettingsEditor | undefined;
  let mcpContextHistory: McpContextHistory | undefined;
  let grants: ProfileGrantsView | undefined;
  let unsubscribeGrants: (() => void) | undefined;
  let unsubscribeModels: (() => void) | undefined;
  let unsubscribeMcp: (() => void) | undefined;
  let settingsColumns = 80;
  let settingsEditableProfile = initial.id;
  let settingsEditableRevision = 0;
  let settingsControlIds = {
    models: allocateNodeId(),
    mcp: allocateNodeId(),
    grants: allocateNodeId(),
    back: allocateNodeId(),
  };
  const profileControlIds = new Map<string, string>();
  const profilePromptIds = new Map<string, string>();
  let profileOriginScope: string | undefined;
  let profilePromptScope: string | undefined;
  let profileOriginsAvailability: string | undefined;
  let profilePromptGeneration = 0;
  /** Changes with the node ids the controls are issued: the owner, a reopened prompt or a mount. */
  let commandGeneration = ++editorGenerations;
  let identity = initial;
  let resolved: ResolvedProfile | null = null;
  let status = deletionLifetime?.isDeleted(initial.id)
    ? "Profile deleted · future defaults"
    : "Temporary preview · Save to publish";
  let selectionRevision = 0;
  let saving = false;
  let deletionPreparation: object | undefined;
  let disposed = false;
  let closed = false;
  const openProfileEditor = peer.openProfileEditor?.bind(peer);
  const setSidebarLayout = peer.setSidebarLayout?.bind(peer);
  const saveProfileEditor = peer.saveProfileEditor?.bind(peer);
  const discardProfileEditor = peer.discardProfileEditor?.bind(peer);
  const getProfileEditorState = peer.getProfileEditorState?.bind(peer);
  const guarded =
    openProfileEditor &&
    setSidebarLayout &&
    saveProfileEditor &&
    discardProfileEditor &&
    getProfileEditorState
      ? {
          openProfileEditor,
          setSidebarLayout,
          saveProfileEditor,
          discardProfileEditor,
          getProfileEditorState,
        }
      : undefined;
  const guardedEditor = [
    openProfileEditor,
    setSidebarLayout,
    saveProfileEditor,
    discardProfileEditor,
    getProfileEditorState,
  ].some((method) => method !== undefined);
  let editorCompleted = false;
  let editorReadbackRequired = false;
  let editorState: PrivateProfileEditorState | undefined;
  let sidebarOpen = false;
  let sidebarMenuOpen = false;
  let sidebarModuleKey: "core.runtime-context" | "core.approvals" = "core.runtime-context";
  let railsOpen = false;
  let railSide: RailSide = "left";
  let exportPreview: ProfileTransferPreview | undefined;
  let exportPreviewOpen = false;
  let exportWarningsConfirmed = false;
  let sidebarGeneration = 0;
  let draftMutationTail: Promise<void> = Promise.resolve();
  let pendingDraftMutations = 0;

  function enqueueDraftMutation<T>(request: () => T | Promise<T>): Promise<T> {
    pendingDraftMutations++;
    const job = draftMutationTail.then(request);
    draftMutationTail = job
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        pendingDraftMutations--;
        if (!disposed) refresh();
      });
    return job;
  }

  async function drainDraftMutations(): Promise<void> {
    while (true) {
      const pending = draftMutationTail;
      await pending;
      if (pending === draftMutationTail) return;
    }
  }

  function wholeProfileSummary(): string {
    if (pendingDraftMutations) return "Updating whole profile draft";
    const state = guardedEditor ? peer.getProfileEditorState?.(identity.id) : undefined;
    if (!state || state.profileId !== identity.id) return "Whole profile changes unavailable";
    return `ALL profile changes: ${
      [...(state.nameChanged ? ["name"] : []), ...state.changedSections].join(", ") || "none"
    }`;
  }
  let closePromptOpen = false;
  let closeStatus = "";
  let deletePromptOpen = false;
  let deletePromptProfileId: string | null = null;
  let deletePromptRevision = -1;
  let profilesOpen = false;
  let profileState: "available" | "pending" | "deleted" | "unknown" = deletionLifetime?.isDeleted(
    initial.id,
  )
    ? "deleted"
    : "available";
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
  const instructionPreviewScrollBinding = createActionBinding({
    commandId: "profile.instructions.preview.scroll",
    title: "Scroll composed instructions",
    keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["ArrowDown"] }],
    pointerRoutes: [{ gesture: "scroll", button: null }],
  });
  const contextScrollBinding = createActionBinding({
    commandId: "profile.settings.context.scroll",
    title: "Scroll Context settings",
    keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["ArrowDown"] }],
    pointerRoutes: [{ gesture: "scroll", button: null }],
  });
  let contextScrollRow = 0;
  let contextScrollDelta = 0;
  const sectionsScrollBinding = createActionBinding({
    commandId: "profile.sections.scroll",
    title: "Scroll profile settings",
    // Arrow keys stay with lists and fields; the viewport pages and takes the wheel.
    keyboardRoutes: [{ keys: ["PageUp"] }, { keys: ["PageDown"] }],
    pointerRoutes: [{ gesture: "scroll", button: null }],
  });
  let sectionsScrollRow = 0;
  let sectionsScrollDelta = 0;
  // Settings search reveals a field over two renders: the first shows its section, the
  // second reads that commit's geometry to scroll the control into view. The focus request
  // is published only once the control is on screen.
  let fieldReveal:
    | { readonly nodeId: string; readonly scrolls: boolean; renders: number }
    | undefined;
  let instructionPreviewOpen = false;
  let instructionPreviewGeneration = 0;
  let instructionPreviewText: string | undefined;
  let instructionPreviewSources = "";
  let instructionPreviewMetadata = "";
  let instructionPreviewStatus = "Instruction preview unavailable";
  let instructionPreviewProfile: ResolvedProfile | null = null;
  let instructionPreviewOwner: string | undefined;
  let instructionPreviewScrollRow = 0;
  let instructionPreviewScrollNodeId: string | undefined;
  let instructionPreviewScroll: { readonly nodeId: string; readonly delta: number } | undefined;

  function clearInstructionPreview(): void {
    instructionPreviewGeneration++;
    instructionPreviewOpen = false;
    instructionPreviewText = undefined;
    instructionPreviewSources = "";
    instructionPreviewMetadata = "";
    instructionPreviewStatus = "Instruction preview unavailable";
    instructionPreviewProfile = null;
    instructionPreviewScrollRow = 0;
    instructionPreviewScrollNodeId = undefined;
    instructionPreviewScroll = undefined;
  }
  let compactSection:
    | "appearance"
    | "authReferences"
    | "pluginConfiguration"
    | "instructions"
    | "context"
    | "skills" = "appearance";
  /** Nav selection of the reference Settings shell; the stacked editor ignores it. */
  let shellSection: SettingsSectionId = "appearance";
  /** Whether the last render showed the Layout page, whose cards edit the rails without the dialog. */
  let shellLayoutRendered = false;
  let optionalAppearanceOpen = false;
  /** Whether the Appearance page shows its Advanced group (follow source, custom colour override). */
  let advancedAppearanceOpen = false;
  let settingsSearchOpen = false;
  let pendingSettingInspection:
    | Readonly<{
        field: ProfileSettingDefinition;
        profileId: string;
        revision: number;
        current: () => boolean;
      }>
    | undefined;
  let settingsSearchGeneration = 0;
  let settingsSearchQueryRevision = 0;
  let settingsSearchSelection: string | undefined;
  const settingsSearch = new TextInputController({ maxLength: 128 });
  const settingsSearchResults = new ListController({
    items: [],
    controlled: true,
  });
  type SearchField = ProfileSettingDefinition & {
    readonly value: string;
    readonly source: string;
  };
  const emptySearchFields: readonly SearchField[] = [];
  let searchFields: readonly SearchField[] = emptySearchFields;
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
  function deletionKey(profileId: string): string {
    return JSON.stringify([deletionLifetime?.ownerScope() ?? "", profileId]);
  }
  function deletionState(profileId: string): "available" | "pending" | "deleted" | "unknown" {
    return (
      profileDeletionStates.get(deletionKey(profileId)) ??
      (deletionLifetime?.isDeleted(profileId) ? "deleted" : "available")
    );
  }
  const draftName = new TextInputController({ maxLength: 120 });
  const profileName = new TextInputController({ maxLength: 120 });
  let starterOffer: StarterOffer | null = null;
  let starterStatus = "";
  let starterPending = false;
  const instructionsText = new TextInputController({ multiline: true });
  const appearanceSourceId = new TextInputController();
  const contextThreshold = new TextInputController({ maxLength: 5 });
  const contextPrompt = new TextInputController({
    multiline: true,
    maxLength: 16384,
  });
  const contextSource = new TextInputController({ maxLength: 256 });
  const layoutSelection = new TextInputController();
  let selectedLayout: ContributionRecord | undefined;
  let layoutRecords: readonly ContributionRecord[] = [];
  const authReferencesSourceId = new TextInputController();
  const pluginConfigurationSourceId = new TextInputController();
  const instructionsSourceId = new TextInputController();
  let skillsVisible = true;
  let skillsVisibilityGeneration = 0;
  let skillsWorkspaceIdentity: string | undefined;
  const skillsSourceId = new TextInputController();
  const skillsSelection = new TextInputController();
  const pluginSettingsInput = new TextInputController({ maxLength: 65536 });
  let pluginSettingsPreview:
    | {
        profileId: string;
        selectionRevision: number;
        guard: PrivateProfileDraftGuard;
        settings: readonly ProfilePluginSettings[];
      }
    | undefined;
  const pluginOrderInput = new TextInputController({ maxLength: 32768 });
  let pluginOrderPreview:
    | {
        profileId: string;
        order: readonly PluginOrderEntry[];
        conflicts: readonly string[];
      }
    | undefined;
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
    skillsUpdates = enqueueDraftMutation(async () => {
      if (
        disposed ||
        closed ||
        visibility !== skillsVisibilityGeneration ||
        !skillsVisible ||
        !isConnected()
      )
        return undefined;
      try {
        let ids: unknown;
        try {
          ids = JSON.parse(value);
        } catch {
          ids = undefined;
        }
        if (
          !Array.isArray(ids) ||
          ids.length > 4096 ||
          ids.some((id) => typeof id !== "string" || !id.trim() || id.length > 4096) ||
          new Set(ids).size !== ids.length
        ) {
          if (revision === selectionRevision && identity.id === profileId) {
            skillsError = "Skills update rejected · use a JSON array of unique IDs";
            status = skillsError;
            refresh();
          }
          return undefined;
        }
        if (revision === selectionRevision && identity.id === profileId) skillsError = undefined;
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

  // Typed, unpreviewed colour input for roles other than the selected one.
  const pendingColorInputs = new Map<AppearanceColorRole, string>();
  /** A preview refreshes the active role only; loads, resets and discards drop every role. */
  function setAppearanceColorInput(profile: ResolvedProfile | null, previewOnly = false): void {
    if (!previewOnly) pendingColorInputs.clear();
    appearanceColorInput.setValue(appearanceColor(profile, selectedAppearanceColorRole));
  }
  /** Switch the colour editor's role, keeping each role's typed input until it is used. */
  function switchAppearanceColorRole(role: AppearanceColorRole): void {
    if (role === selectedAppearanceColorRole) return;
    const typed = appearanceColorInput.snapshot.value;
    if (typed !== appearanceColor(resolved, selectedAppearanceColorRole))
      pendingColorInputs.set(selectedAppearanceColorRole, typed);
    else pendingColorInputs.delete(selectedAppearanceColorRole);
    selectedAppearanceColorRole = role;
    appearanceColorInput.setValue(pendingColorInputs.get(role) ?? appearanceColor(resolved, role));
    pendingColorInputs.delete(role);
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
    if (editorMutationBlocked() || saving || closed || disposed) return;
    const text = instructionsText.snapshot.value;
    if (suppressInstructionsUpdate || text === lastInstructionsText) return;
    clearInstructionPreview();
    lastInstructionsText = text;
    instructionsUpdateFailed = false;
    const profileId = identity.id;
    const revision = selectionRevision;
    const writeRevision = ++instructionWriteRevision;
    instructionsUpdates = enqueueDraftMutation(async () => {
      if (
        (identity.id === profileId &&
          revision === selectionRevision &&
          writeRevision !== instructionWriteRevision) ||
        disposed ||
        closed
      )
        return undefined;
      if (!isConnected() || !peer.setInstructionsText) {
        if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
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
    await drainDraftMutations();
    if (skillsError) {
      status = skillsError;
      refresh();
      return false;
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
    if (guardedEditor) {
      editorState = peer.getProfileEditorState?.(identity.id) ?? editorState;
      editorReadbackRequired = true;
      return "Profile outcome unknown · explicit draft readback required";
    }
    return isConnected() ? message : "Connection lost · profile outcome unknown";
  }

  function updateDraftNameFromInput(): void {
    if (editorMutationBlocked() || saving || closed || disposed) return;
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
    draftNameUpdates = enqueueDraftMutation(async () => {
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
    if (guardedEditor) return false;
    const updateDraftName = peer.updateDraftName.bind(peer);
    try {
      const displayName = draftName.snapshot.value;
      const result = await enqueueDraftMutation(() => updateDraftName(profileId, displayName));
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

  // Shared by a normal open and by recovery after an invalid saved sidebar is reset, so
  // recovered editors show the saved name, instructions and appearance, not stale input.
  function loadDraftInputs(profileId: string, revision: number): void {
    resolved = peer.resolveDraft(profileId);
    setDraftNameInput(peer.getDraftName?.(profileId) ?? identity.label);
    setInstructionsInput(instructionsValue(resolved));
    resetSkillsInput();
    setAppearanceColorInput(resolved);
    appearanceSourceError = undefined;
    authReferencesSourceError = undefined;
    pluginConfigurationSourceError = undefined;
    instructionsSourceError = undefined;
    skillsError = undefined;
    loadProviderBindingChoices(profileId, revision);
  }

  let profileRead: Promise<void> | undefined;
  function loadProfile(statusAfterLoad?: string): Promise<void> {
    const pending = readProfile(statusAfterLoad);
    profileRead = pending;
    return pending;
  }

  async function readProfile(statusAfterLoad?: string): Promise<void> {
    clearInstructionPreview();
    if (profileState !== "available") {
      resolved = null;
      setAppearanceColorInput(null);
      return;
    }
    if (guardedEditor && (!guarded || !isConnected())) {
      resolved = null;
      editorReadbackRequired = true;
      status = "Guarded profile editor unavailable";
      refresh();
      return;
    }
    if (guarded) {
      const profileId = identity.id;
      const revision = selectionRevision;
      saving = true;
      resolved = null;
      refresh();
      try {
        const reply = await enqueueDraftMutation(() => guarded.openProfileEditor(profileId));
        if (disposed || closed || revision !== selectionRevision || identity.id !== profileId)
          return;
        if (!("result" in reply)) throw new Error("stale profile reply");
        const result = reply.result;
        if (result.editorState?.guard && result.editorState.sidebar.status === "invalid") {
          editorState = result.editorState;
          editorCompleted = false;
          editorReadbackRequired = false;
          status = "Invalid sidebar · reset the private layout override to repair";
          return;
        }
        if (result.status !== "opened" || !result.editorState.guard) {
          editorReadbackRequired = true;
          status = "reason" in result ? result.reason : "Profile draft unavailable";
        } else {
          editorState = result.editorState;
          editorCompleted = false;
          editorReadbackRequired = false;
          loadDraftInputs(profileId, revision);
          status = statusAfterLoad ?? "Temporary preview · Save ALL profile changes to publish";
        }
      } catch {
        if (disposed || closed || revision !== selectionRevision || identity.id !== profileId)
          return;
        editorReadbackRequired = true;
        status = "Profile outcome unknown · explicit draft readback required";
      } finally {
        if (!disposed && revision === selectionRevision && identity.id === profileId) {
          saving = false;
          refresh();
        }
      }
      return;
    }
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
          profileDeletionStates.set(deletionKey(profileId), "deleted");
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
      profileDeletionStates.set(deletionKey(identity.id), "deleted");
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

  function reconcileInstructionPreview(): void {
    if (
      instructionPreviewOpen &&
      (disposed ||
        closed ||
        !isConnected() ||
        saving ||
        settingsOpening ||
        settingsDialog !== undefined ||
        settingsSearchOpen ||
        closePromptOpen ||
        deletePromptOpen ||
        compactSection !== "instructions" ||
        instructionPreviewOwner !== getSettingsOwner?.() ||
        (instructionPreviewProfile !== null && instructionPreviewProfile !== resolved))
    )
      clearInstructionPreview();
  }

  const previewActions = {
    invalidateInstructionPreview(): void {
      clearInstructionPreview();
      refresh();
    },
    closeInstructionPreview(): void {
      clearInstructionPreview();
      refresh();
    },
    scrollInstructionPreview(input?: UIActionContext): void {
      if (
        !input ||
        !instructionPreviewOpen ||
        instructionPreviewText === undefined ||
        !isConnected()
      )
        return;
      const delta =
        input.inputRoute === "keyboard"
          ? input.key === "up"
            ? -1
            : input.key === "down"
              ? 1
              : 0
          : (input.pointer?.wheel?.deltaRow ?? input.pointer?.dy ?? 0);
      if (!Number.isFinite(delta) || delta === 0) return;
      instructionPreviewScrollNodeId = input.nodeId;
      instructionPreviewScroll = { nodeId: input.nodeId, delta };
      refresh();
    },
    async previewInstructions(): Promise<void> {
      if (
        disposed ||
        closed ||
        saving ||
        editorMutationBlocked() ||
        closePromptOpen ||
        deletePromptOpen ||
        sidebarOpen ||
        exportPreviewOpen
      )
        return;
      clearInstructionPreview();
      instructionPreviewOpen = true;
      instructionPreviewOwner = getSettingsOwner?.();
      compactSection = "instructions";
      if (!isConnected() || !peer.previewInstructions || profileState !== "available") {
        refresh();
        return;
      }
      const profileId = identity.id;
      const revision = selectionRevision;
      const generation = instructionPreviewGeneration;
      const writeRevision = instructionWriteRevision;
      const current = (): boolean => {
        reconcileInstructionPreview();
        return (
          instructionPreviewOpen &&
          generation === instructionPreviewGeneration &&
          revision === selectionRevision &&
          writeRevision === instructionWriteRevision &&
          profileId === identity.id
        );
      };
      instructionPreviewStatus = "Loading instruction preview";
      refresh();
      try {
        if (!(await flushInstructions(profileId))) {
          if (current()) {
            instructionPreviewStatus = "Instruction preview unavailable";
            refresh();
          }
          return;
        }
        if (!current()) {
          refresh();
          return;
        }
        instructionPreviewProfile = resolved;
        const result = await peer.previewInstructions(profileId);
        if (!current()) {
          refresh();
          return;
        }
        if (
          result["status"] === "ready" &&
          result["profileId"] === profileId &&
          result["scope"] === "current-draft-configuration-snapshot" &&
          typeof result["instructions"] === "string" &&
          typeof result["settingsRevision"] === "number" &&
          Number.isSafeInteger(result["settingsRevision"]) &&
          result["settingsRevision"] >= 0
        ) {
          instructionPreviewText = result["instructions"];
          const sources = result["sources"];
          const sourceLines = Array.isArray(sources)
            ? sources.map((value: unknown, index) =>
                value !== null &&
                typeof value === "object" &&
                "kind" in value &&
                (value.kind === "profile-instructions" || value.kind === "skill-instructions") &&
                "id" in value &&
                typeof value.id === "string"
                  ? `${index + 1}. ${value.kind}: ${value.id}`
                  : null,
              )
            : null;
          instructionPreviewSources =
            sourceLines && sourceLines.every((line) => line !== null)
              ? `Composition sources (in returned order):\n${sourceLines.join("\n")}`
              : "Composition sources unavailable";
          const revisions = result["revisions"];
          const revisionLines = Array.isArray(revisions)
            ? revisions.map((value: unknown) => {
                if (
                  !value ||
                  typeof value !== "object" ||
                  !("profileId" in value) ||
                  typeof value.profileId !== "string" ||
                  !("status" in value)
                )
                  return null;
                if (
                  value.status === "available" &&
                  "revision" in value &&
                  typeof value.revision === "string"
                )
                  return `${value.profileId} @ ${value.revision}`;
                return ["missing", "deleted", "corrupt", "unreadable"].includes(
                  String(value.status),
                )
                  ? `${value.profileId}: ${String(value.status)}`
                  : null;
              })
            : null;
          instructionPreviewSources +=
            revisionLines && revisionLines.every((line) => line !== null)
              ? `\nProfile revisions (in returned order):\n${revisionLines.join("\n")}`
              : "\nProfile revisions unavailable";
          instructionPreviewMetadata = `Settings revision ${result["settingsRevision"]} · used by this client's next message; sent and queued messages keep their captured instructions`;
          instructionPreviewStatus = "Snapshot only · server checks each read";
        } else instructionPreviewStatus = "Instruction preview unavailable";
      } catch {
        if (!current()) {
          refresh();
          return;
        }
        instructionPreviewStatus = "Instruction preview refused or unavailable";
      }
      if (current()) refresh();
    },
  };

  async function updatePluginSettings(apply: boolean): Promise<void> {
    const getSettings = peer.getPluginSettings?.bind(peer);
    const setSettings = peer.setPluginSettings?.bind(peer);
    if (editorMutationBlocked() || saving || !isConnected() || !getSettings || !setSettings) return;
    const profileId = identity.id;
    const revision = selectionRevision;
    const preview = pluginSettingsPreview;
    let settings: unknown;
    if (apply) {
      if (!preview || preview.profileId !== profileId || preview.selectionRevision !== revision)
        return;
      try {
        settings = JSON.parse(pluginSettingsInput.snapshot.value) as unknown;
        if (!isProfilePluginSettings(settings)) throw new Error("invalid package settings");
      } catch {
        status =
          "Invalid package settings · use unique {origin, packageId, value} entries (8 KiB each)";
        refresh();
        return;
      }
    }
    saving = true;
    refresh();
    try {
      const result = await enqueueDraftMutation(async () => {
        if (apply && preview && isProfilePluginSettings(settings))
          await setSettings(profileId, settings, preview.guard);
        return getSettings(profileId);
      });
      if (disposed || closed || identity.id !== profileId || selectionRevision !== revision) return;
      const guard = peer.getProfileEditorState?.(profileId)?.guard;
      if (!guard) throw new Error("Package settings draft guard unavailable");
      resolved = peer.resolveDraft(profileId);
      pluginSettingsPreview = {
        profileId,
        selectionRevision: revision,
        guard,
        settings: result,
      };
      pluginSettingsInput.setValue(JSON.stringify(result));
      status = apply
        ? "Package settings updated in draft · Save to publish"
        : "Package settings read back";
    } catch {
      if (!disposed && identity.id === profileId && selectionRevision === revision) {
        pluginSettingsPreview = undefined;
        status = "Package settings changed or unavailable · Review again before editing";
      }
    } finally {
      if (!disposed && identity.id === profileId && selectionRevision === revision) {
        saving = false;
        refresh();
      }
    }
  }
  async function updatePluginOrder(apply: boolean): Promise<void> {
    const getOrder = peer.getPluginExecutionOrder?.bind(peer);
    const setOrder = peer.setPluginExecutionOrder?.bind(peer);
    if (editorMutationBlocked() || saving || !isConnected() || !getOrder || !setOrder) return;
    const profileId = identity.id;
    const revision = selectionRevision;
    let order: unknown;
    if (apply) {
      try {
        order = JSON.parse(pluginOrderInput.snapshot.value) as unknown;
        if (!isPluginExecutionOrder(order)) throw new Error("invalid package list");
      } catch {
        status = "Invalid plugin order · use a JSON array of {origin, packageId} entries";
        refresh();
        return;
      }
    }
    saving = true;
    refresh();
    try {
      const result = await enqueueDraftMutation(async () => {
        if (apply && isPluginExecutionOrder(order)) await setOrder(profileId, order);
        return getOrder(profileId);
      });
      if (disposed || closed || identity.id !== profileId || selectionRevision !== revision) return;
      resolved = peer.resolveDraft(profileId);
      pluginOrderPreview = { profileId, ...result };
      if (!apply) pluginOrderInput.setValue(JSON.stringify(result.order));
      status = apply
        ? "Plugin order updated in draft · Save to publish"
        : "Plugin order resolved; unlisted plugins follow by identity";
    } catch {
      if (!disposed && identity.id === profileId && selectionRevision === revision)
        status = "Plugin order unavailable · read back draft before retrying";
    } finally {
      if (!disposed && identity.id === profileId && selectionRevision === revision) {
        saving = false;
        refresh();
      }
    }
  }
  function refresh(): void {
    reconcileInstructionPreview();
    source.invalidate();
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
    const setAppearanceSettings = peer.setAppearanceSettings.bind(peer);
    try {
      const updated = await enqueueDraftMutation(() => setAppearanceSettings(profileId, patch));
      if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
      resolved = updated;
      setAppearanceColorInput(updated, true);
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
    const setAppearanceSettings = peer.setAppearanceSettings.bind(peer);
    try {
      const updated = await enqueueDraftMutation(async () => {
        await peer.setAppearanceTheme(profileId, preset.theme);
        return setAppearanceSettings(profileId, { updates: preset.settings });
      });
      if (!stillSelected()) return;
      resolved = updated;
      setAppearanceColorInput(updated, true);
      saving = false;
      status = updated.draftError
        ? "Preview rejected · saved value kept"
        : `${name} preview · Save to publish`;
    } catch {
      if (!stillSelected()) return;
      try {
        resolved = peer.resolveDraft(profileId);
        setAppearanceColorInput(resolved, true);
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
    deletionPreparation = undefined;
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
    starter?: Starter,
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
        const next = {
          id: result.profile.id,
          label: result.profile.displayName,
        };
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
        setDraftNameInput(next.label);
        deletionPreparation = undefined;
        selectionRevision++;
        profileState = deletionState(next.id);
        profileName.setValue("");
        saving = false;
        status = selectionFailed
          ? "Profile created · session selection failed"
          : operation === "create"
            ? "Profile created"
            : "Saved as copy";
        if (snapshot) onProfileSelected?.(snapshot);
        await loadProfile(status);
        starterOffer = null;
        starterStatus = "";
        if (starter && peer.getStarterOffer) {
          try {
            const offer = await peer.getStarterOffer(next.id);
            if (!disposed && identity.id === next.id) starterOffer = offer;
          } catch (error) {
            if (!disposed && identity.id === next.id)
              starterStatus = `Starter setup unavailable; no grants confirmed: ${String(error)}`;
          }
        }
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

  const editorRootId = allocateNodeId();
  /** Whether a `profile.*` command may fire in the editor's present state. */
  function profileCommandAllowed(commandId: string): boolean {
    if (commandId.startsWith("profile.settings.")) return true;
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
    return (
      !disposed &&
      !closed &&
      // Leaving Settings needs no connection; the draft stays in the peer.
      (isConnected() || commandId === "profile.close.request") &&
      commandId.startsWith("profile.") &&
      !settingsOpening &&
      !settingsDialog &&
      (!settingsSearchOpen || (searchCommand && commandId !== "profile.search.open")) &&
      (!closePromptCommand || closePromptOpen) &&
      (!deletePromptCommand || deletePromptOpen) &&
      (!closePromptOpen || closePromptCommand) &&
      (!deletePromptOpen || deletePromptCommand)
    );
  }
  /** The skills commands of one visibility lifetime: a replaced lifetime releases the old id. */
  function skillsCommand(commandId: string): string {
    return boundCommand(commandId, skillsVisibilityGeneration);
  }
  /** The generation of the present owner and prompt; it changes whenever either does. */
  function editorGeneration(): number {
    reconcileProfileOrigins();
    return commandGeneration;
  }
  /** `commandId` for the present owner, prompt and mount: a replacement releases the old id. */
  function editorCommand(commandId: string): string {
    return boundCommand(commandId, editorGeneration());
  }
  /** A command the editor owns while a control that offers it is rendered. */
  function resolveEditorAction(boundId: string) {
    const skillsSuffix = boundCommand("", skillsVisibilityGeneration);
    const editorSuffix = boundCommand("", editorGeneration());
    const editorBase = boundId.endsWith(editorSuffix)
      ? boundId.slice(0, -editorSuffix.length)
      : undefined;
    const commandId =
      boundId.startsWith("profile.skills.") && boundId.endsWith(skillsSuffix)
        ? boundId.slice(0, -skillsSuffix.length)
        : editorBase !== undefined && EDITOR_BOUND_COMMANDS.has(editorBase)
          ? editorBase
          : boundId;
    // An unbound or stale id of a bound command is refused.
    if (EDITOR_BOUND_COMMANDS.has(commandId) && commandId === boundId) return undefined;
    if (Object.hasOwn(settingsActions, commandId))
      return profileCommandAllowed(commandId) ? actions[commandId] : undefined;
    // A saved-profile row owns the command id the host peer assigned to its profile.
    const profile = peer
      .listProfiles?.()
      .find((candidate) => peer.profileCommandId?.(candidate.id) === commandId);
    if (!profile || !profileCommandAllowed(commandId)) return undefined;
    return (input?: UIActionContext) => {
      if (!input || input.commandId !== commandId || !isDirectInput(input)) return;
      return editor.selectProfile(profile.id);
    };
  }

  const source = createReactView({
    initialState: null,
    controllers: {
      profileName,
      contextThreshold,
      contextPrompt,
      contextSource,
      instructionsText,
      instructionsSourceId,
      skillsSourceId,
      skillsSelection,
      pluginOrderInput,
      appearanceSourceId,
      layoutSelection,
      authReferencesSourceId,
      pluginConfigurationSourceId,
      appearanceColorInput,
      providerBindingSelection,
      settingsSearch,
      settingsSearchResults,
    },
    render: (_state, context) => (
      <OwnActions resolve={resolveEditorAction}>{renderEditor(context)}</OwnActions>
    ),
  });

  function renderEditor(context: RenderContext): ReactNode {
    reconcileSettings();
    renderedSettings = {
      owner: settingsOwner,
      profileId: identity.id,
      revision: selectionRevision,
      generation: settingsGeneration,
    };
    const inspection = pendingSettingInspection;
    pendingSettingInspection = undefined;
    if (
      inspection &&
      inspection.current() &&
      inspection.profileId === identity.id &&
      inspection.revision === selectionRevision &&
      !settingsSearchOpen &&
      canSearchSettings()
    ) {
      // Consume a user navigation only after the host has adopted this presentation.
      const generation = ++settingsSearchGeneration;
      settingsSearchSelection = inspection.field.id;
      settingsSearchOpen = true;
      // The controller notifies the workspace, which React forbids while this view renders.
      queueMicrotask(() => {
        if (disposed || !settingsSearchOpen || settingsSearchGeneration !== generation) return;
        settingsSearch.setValue(inspection.field.label);
        settingsSearchSelection = inspection.field.id;
        refresh();
      });
    }
    reconcileProfileOrigins();
    settingsColumns = context.viewport.columns;
    const childView =
      settingsDialog === "models" && models ? (
        <models.source.Component />
      ) : settingsDialog === "mcp" && mcp ? (
        <mcp.source.Component />
      ) : settingsDialog === "grants" && grants ? (
        <grants.source.Component />
      ) : null;
    reconcileInstructionPreview();
    const scroll = instructionPreviewScroll;
    // An eager render sees the previous frame; only a measured render consumes the queued scroll.
    const scrollNodeId = instructionPreviewScrollNodeId;
    const measured = scrollNodeId ? context.measuredScrollFor?.(scrollNodeId) : undefined;
    const target = measured?.target;
    const placement = target
      ? measured?.commit.geometry?.placements.find(
          (candidate) =>
            candidate.node === scrollNodeId &&
            candidate.node === target.node &&
            candidate.generation === target.generation &&
            candidate.nativeNode === target.nativeNode,
        )
      : undefined;
    if (placement) {
      instructionPreviewScroll = undefined;
      instructionPreviewScrollRow = Math.max(
        0,
        Math.min(
          Math.max(0, placement.scrollExtent.height - placement.contentRect.height),
          scroll && scroll.nodeId === scrollNodeId
            ? placement.scrollOffset.rows + scroll.delta
            : instructionPreviewScrollRow,
        ),
      );
    }
    const contextPlacement = context
      ?.measuredScrollFor?.(profileActionId("profile.settings.context.scroll"))
      ?.commit.geometry?.placements.find(
        (candidate) => candidate.node === profileActionId("profile.settings.context.scroll"),
      );
    // A render outside a frame reads stale geometry; keep the movement for the frame's render.
    if (contextPlacement) {
      contextScrollRow = Math.max(
        0,
        Math.min(
          Math.max(0, contextPlacement.scrollExtent.height - contextPlacement.contentRect.height),
          contextScrollRow + contextScrollDelta,
        ),
      );
      contextScrollDelta = 0;
    }
    const sectionsPlacement = scrollPlacement(context, profileActionId("profile.sections.scroll"));
    // Movement starts from the applied offset, which a shrunken section may have clamped.
    if (sectionsPlacement) {
      sectionsScrollRow = clampScroll(
        sectionsPlacement.placement,
        sectionsScrollDelta === 0
          ? sectionsScrollRow
          : sectionsPlacement.placement.scrollOffset.rows + sectionsScrollDelta,
      );
      // A render outside a frame reads stale geometry; keep the movement for the frame's render.
      sectionsScrollDelta = 0;
    }
    if (fieldReveal && fieldReveal.renders++ > 0) {
      const { nodeId, scrolls } = fieldReveal;
      const candidates = scrolls
        ? [
            [
              scrollPlacement(context, profileActionId("profile.settings.context.scroll")),
              (row: number) => (contextScrollRow = row),
            ] as const,
            [sectionsPlacement, (row: number) => (sectionsScrollRow = row)] as const,
          ]
        : [];
      let revealed = !scrolls;
      for (const [owner, apply] of candidates) {
        const control = owner?.geometry.placements.find((candidate) => candidate.node === nodeId);
        if (!owner || !control) continue;
        revealed = true;
        const viewport = owner.placement.contentRect;
        const current = owner.placement.scrollOffset.rows;
        const top = control.rect.row - viewport.row + current;
        apply(
          clampScroll(
            owner.placement,
            top < current
              ? top
              : top + control.rect.height > current + viewport.height
                ? top + control.rect.height - viewport.height
                : current,
          ),
        );
      }
      // The measured geometry trails the render that switched sections; wait a bounded
      // number of commits for the control to appear before publishing the request.
      if (revealed) {
        fieldReveal = undefined;
        requestFocus(nodeId);
      } else if (fieldReveal.renders > FIELD_REVEAL_RENDERS) fieldReveal = undefined;
      else queueMicrotask(refresh);
    } else if (fieldReveal) queueMicrotask(refresh);
    const columns = context.viewport.columns;
    const rows = context.viewport.rows;
    // Wide terminals get the Settings shell down to ~100x30; only shorter or narrower panes fall back.
    const compact =
      columns <= 40 || rows < (columns >= SETTINGS_SHELL_COLUMNS ? SETTINGS_SHELL_ROWS : 42);
    const compactHeader = columns <= 60;
    // The wide editor stacks every section; padding it would push later sections off screen.
    const dense = compact || rows < 64 || compactSection !== "instructions";
    const compactAppearanceEditor = compact && optionalAppearanceOpen;
    // The reference Settings shell needs room for its 26-column nav; narrower terminals keep the stacked editor.
    const shell = !compact && columns >= SETTINGS_SHELL_COLUMNS;
    // The shell content column loses the nav and its padding; wrapped text must fit what is left.
    const paneColumns = shell ? columns - NAV_WIDTH - 4 : columns;
    shellLayoutRendered = shell && shellSection === "layout";
    const showAllSettings = !shell && !compact && compactSection !== "instructions";
    const showFullInstructions = !shell && !compact && compactSection === "instructions";
    const showAppearanceControls = shell
      ? shellSection === "appearance"
      : showAllSettings || compactSection === "appearance";
    const showAuthReferencesControls = shell
      ? shellSection === "models"
      : showAllSettings || compactSection === "authReferences";
    const showPluginConfigurationControls = shell
      ? shellSection === "tools"
      : showAllSettings || compactSection === "pluginConfiguration";
    const showInstructionsControls = shell
      ? shellSection === "general"
      : compactSection === "instructions";
    const showSkillsControls = shell
      ? shellSection === "tools"
      : compact
        ? compactSection === "skills"
        : showAllSettings || showInstructionsControls;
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
    const profileEditable = isProfileEditable();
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
    const hasPluginConfigurationDetach = typeof peer.detachPluginConfigurationSource === "function";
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
      (pluginConfigurationSourceKind === "follow" || pluginConfigurationSourceKind === "snapshot");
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
    const compactButtonProps = (text: string, primary = false): Pick<ButtonProps, "style"> =>
      palette || dense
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
              ...(dense
                ? {
                    layout: {
                      width: { kind: "cells" as const, value: text.length + 2 },
                      height: { kind: "cells" as const, value: 1 },
                      padding: 0,
                    },
                  }
                : {}),
            },
          }
        : {};
    const closeButtonProps = compactButtonProps("Close");
    const compactInputStyle = dense
      ? { layout: { height: { kind: "cells" as const, value: 1 }, padding: 0 } }
      : undefined;
    const compactInputProps: Pick<ButtonProps, "style"> =
      compactInputStyle === undefined ? {} : { style: compactInputStyle };
    const compactSectionTitle =
      compactSection === "appearance" && compactAppearanceEditor
        ? "Optional appearance"
        : compactSection === "appearance"
          ? `Appearance: ${theme}`
          : compactSection === "authReferences"
            ? "Auth"
            : compactSection === "pluginConfiguration"
              ? "Plugins"
              : compactSection === "context"
                ? "Context"
                : compactSection === "skills"
                  ? "Skills"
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
    const searchSidebarState = settingsSearchOpen
      ? peer.getProfileEditorState?.(identity.id)
      : undefined;
    const searchSidebar =
      searchSidebarState?.profileId === identity.id && searchSidebarState.sidebar.status === "ready"
        ? selectSidebarModules(searchSidebarState.sidebar.value?.modules).find(
            ({ preference }) => preference.key === "core.runtime-context",
          )
        : undefined;
    const searchSkills = settingsSearchOpen
      ? searchProfile?.sections.skills?.values["selectedSkillIds"]
      : undefined;
    const layoutSnapshot =
      showAppearanceControls || shellLayoutRendered
        ? peer.getLayoutSnapshot?.(identity.id)
        : undefined;
    layoutRecords = (layoutSnapshot?.records ?? []).filter(
      (record) => record.state === "eligible" && record.descriptor.kind === "layout",
    );
    const contextSourceVisible = settingsSearchOpen || compactSection === "context";
    const contextSourceKind = contextSourceVisible
      ? peer.getContextSourceKind?.(identity.id)
      : undefined;
    const contextFollowSourceId = contextSourceVisible
      ? peer.getContextFollowSourceId?.(identity.id)
      : undefined;
    let requestedModelControls: ModelControls | undefined;
    let requestedModelCapabilities: ModelCapabilities | undefined;
    if (
      settingsSearchOpen &&
      searchProfile &&
      providerBindingChoicesState === "ready" &&
      providerBindingChoicesProfileId === identity.id &&
      providerBindingChoicesSelectionRevision === selectionRevision
    ) {
      const references = searchProfile.sections.authReferences.values;
      const configuredModel = providerBindingChoices.find(
        ({ binding }) =>
          binding.credentialReference === references["credentialReference"] &&
          binding.modelReference === references["modelReference"],
      )?.binding;
      if (configuredModel?.family && configuredModel.model) {
        requestedModelCapabilities = modelCapabilities(
          configuredModel.family,
          configuredModel.model,
        );
        try {
          const raw = references["modelControls"];
          requestedModelControls = validateModelControls(
            configuredModel.family,
            configuredModel.model,
            raw === undefined ? {} : typeof raw === "string" ? JSON.parse(raw) : raw,
          );
        } catch {
          /* Invalid requested values are not previewed as applied controls. */
        }
      }
    }
    let searchContext: ContextSettings | undefined;
    if (settingsSearchOpen && searchProfile?.sections.context) {
      try {
        searchContext = contextSettings(searchProfile.sections.context.values);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
      }
    }
    searchFields = settingsSearchOpen
      ? [
          {
            ...PROFILE_SETTING_FIELDS.name,
            value: draftName.snapshot.value,
            source: "Draft name · effective name provenance unavailable",
          },
          ...PROFILE_SETTING_FIELDS.appearance.map((field) => {
            const value = searchProfile?.sections.appearance.values[field.id];
            return {
              ...field,
              value: typeof value === "string" ? value : "unavailable",
              source: sourceLabel(
                identity,
                searchProfile?.sections.appearance.provenance[`/${field.id}`],
              ),
            };
          }),
          ...PROFILE_SETTING_FIELDS.indicators.map((field) => {
            const value = searchProfile?.sections.appearance.values[field.id];
            return {
              ...field,
              value: !searchProfile
                ? "unavailable"
                : typeof value === "string"
                  ? value
                  : field.id === "contextUsage"
                    ? "show (default)"
                    : "hide (default)",
              source: sourceLabel(
                identity,
                searchProfile?.sections.appearance.provenance[`/${field.id}`],
              ),
            };
          }),
          ...PROFILE_SETTING_FIELDS.colors.map((field) => ({
            ...field,
            value:
              appearanceColor(searchProfile, field.color) ||
              "theme default · resolved color unavailable",
            source: sourceLabel(
              identity,
              searchProfile?.sections.appearance.provenance[`/colors/${field.color}`],
            ),
          })),
          ...PROFILE_SETTING_FIELDS.authReferences.map((field) => {
            const value = searchProfile?.sections.authReferences.values[field.id];
            return {
              ...field,
              value: typeof value === "string" ? value : "unavailable",
              source: sourceLabel(
                identity,
                searchProfile?.sections.authReferences.provenance[`/${field.id}`],
              ),
            };
          }),
          ...PROFILE_SETTING_FIELDS.modelControls.map((field) => ({
            ...field,
            value: !requestedModelCapabilities
              ? "Unavailable (configured model not loaded)"
              : !requestedModelCapabilities[field.capabilityKey]
                ? "Unsupported for configured model"
                : !requestedModelControls
                  ? "Unavailable (invalid requested controls)"
                  : String(requestedModelControls[field.key] ?? "Provider default (no override)"),
            source: sourceLabel(
              identity,
              searchProfile?.sections.authReferences.provenance["/modelControls"],
            ),
          })),
          {
            ...PROFILE_SETTING_FIELDS.instructions,
            value: "Instruction contents are not shown in search",
            source: sourceLabel(identity, searchProfile?.sections.instructions.provenance["/text"]),
          },
          ...(searchProfile?.sections.context && peer.setContextSettings
            ? [
                ...PROFILE_SETTING_FIELDS.context.map((field) => ({
                  ...field,
                  value: searchContext
                    ? String(searchContext[field.key])
                    : "unavailable (invalid Context policy)",
                  source: sourceLabel(
                    identity,
                    searchProfile.sections.context?.provenance[`/${field.key}`],
                  ),
                })),
                {
                  ...PROFILE_SETTING_FIELDS.contextPrompt,
                  value: "Prompt contents are not shown in search",
                  source: sourceLabel(
                    identity,
                    searchProfile.sections.context.provenance["/summaryPrompt"],
                  ),
                },
                {
                  ...PROFILE_SETTING_FIELDS.contextSource,
                  value:
                    contextSourceKind === undefined
                      ? "Unavailable"
                      : (contextFollowSourceId ?? "No follow source"),
                  source: sectionSourceLabel(contextSourceKind, contextFollowSourceId),
                },
              ]
            : []),
          ...(searchProfile?.sections.skills && peer.setSkillsSelection
            ? [
                {
                  ...PROFILE_SETTING_FIELDS.skills,
                  value:
                    Array.isArray(searchSkills) &&
                    searchSkills.every((value) => typeof value === "string")
                      ? JSON.stringify(searchSkills)
                      : "unavailable",
                  source: sourceLabel(
                    identity,
                    searchProfile.sections.skills.provenance["/selectedSkillIds"],
                  ),
                },
              ]
            : []),
          ...(guarded && searchSidebarState?.profileId === identity.id
            ? PROFILE_SETTING_FIELDS.sidebar.map((field) => ({
                ...field,
                value: searchSidebar ? String(searchSidebar.preference[field.key]) : "unavailable",
                source: sourceLabel(
                  identity,
                  searchSidebarState.sidebar.status === "ready"
                    ? (searchSidebarState.sidebar.provenance[`/sidebar/modules/0/${field.key}`] ??
                        searchSidebarState.sidebar.provenance["/sidebar/modules"] ??
                        searchSidebarState.sidebar.provenance["/sidebar"])
                    : undefined,
                ),
              }))
            : []),
          ...(
            [
              [
                PROFILE_SETTING_FIELDS.sources.appearance,
                peer.getAppearanceFollowSourceId?.(identity.id),
                peer.getAppearanceSourceKind?.(identity.id),
              ],
              [
                PROFILE_SETTING_FIELDS.sources.authReferences,
                peer.getAuthReferencesFollowSourceId?.(identity.id),
                peer.getAuthReferencesSourceKind?.(identity.id),
              ],
              [
                PROFILE_SETTING_FIELDS.sources.pluginConfiguration,
                peer.getPluginConfigurationFollowSourceId?.(identity.id),
                peer.getPluginConfigurationSourceKind?.(identity.id),
              ],
              [
                PROFILE_SETTING_FIELDS.sources.instructions,
                peer.getInstructionsFollowSourceId?.(identity.id),
                peer.getInstructionsSourceKind?.(identity.id),
              ],
              [
                PROFILE_SETTING_FIELDS.sources.skills,
                peer.getSkillsFollowSourceId?.(identity.id),
                peer.getSkillsSourceKind?.(identity.id),
              ],
            ] as const
          ).map(([field, sourceId, sourceKind]) => ({
            ...field,
            value: sourceId ?? "No follow source / unavailable",
            source: sectionSourceLabel(sourceKind, sourceId),
          })),
        ]
      : emptySearchFields;
    const matchingFields = settingsSearchOpen
      ? searchFields.filter((field) =>
          field.label
            .toLocaleLowerCase()
            .includes(settingsSearch.snapshot.value.trim().toLocaleLowerCase()),
        )
      : emptySearchFields;
    const searchResultIds = matchingFields.map((field) => field.id).join("\n");
    if (
      settingsSearchResults.snapshot.items.map((item) => item.id).join("\n") !== searchResultIds
    ) {
      // The controller notifies the workspace, which React forbids while this view renders.
      queueMicrotask(() => {
        if (
          disposed ||
          settingsSearchResults.snapshot.items.map((item) => item.id).join("\n") === searchResultIds
        )
          return;
        settingsSearchResults.setItemsAndState(
          matchingFields.map(({ id, label }) => ({ id, label })),
          { activeId: matchingFields[0]?.id ?? null, selectedIds: [] },
        );
        refresh();
      });
    }
    const searchSelection = matchingFields.find((field) => field.id === settingsSearchSelection);
    const searchDialog = (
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
          {renderTaskControls?.(columns)}
          <Input label="Search fields" controller={settingsSearch} />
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
          <Text text="Show section scrolls to the field and focuses its control (model controls: Models); it never edits the field." />
        </Stack>
      </Dialog>
    );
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

    if (instructionPreviewOpen) {
      return (
        <AppShell
          id={editorRootId}
          columns={columns}
          rows={rows}
          label="SyPi profile editor"
          className="col bg-canvas"
          style={{
            layout: { padding: compact ? 0 : 1 },
            ...(palette
              ? {
                  paint: {
                    background: palette.canvas,
                    foreground: appearanceTextColor(palette.mist, palette.canvas, palette.contrast),
                  },
                }
              : {}),
          }}
        >
          {renderTaskControls?.(columns)}
          <Text text="Current draft/configuration snapshot" />
          <Text text="Not an admitted task or a future request" />
          <Stack direction="row" gap={1}>
            <Button
              id={profileActionId("profile.instructions.preview")}
              label="Preview composed instructions"
              commandId="profile.instructions.preview"
              {...compactButtonProps("Preview")}
            >
              Preview
            </Button>
            <Button
              id={profileActionId("profile.instructions.preview.close")}
              label="Back to instructions"
              commandId="profile.instructions.preview.close"
              {...compactButtonProps("Back")}
            >
              Back
            </Button>
          </Stack>
          <Text text={instructionPreviewStatus} />
          <Text text={instructionPreviewMetadata} />
          {instructionPreviewText !== undefined ? (
            <ScrollArea
              followEnd={false}
              id={profileActionId("profile.instructions.preview.scroll")}
              label="Composed instructions viewport"
              offsetRow={instructionPreviewScrollRow}
              scrollCommandId="profile.instructions.preview.scroll"
              bindings={[instructionPreviewScrollBinding]}
              style={{
                layout: {
                  width: { kind: "cells", value: Math.max(1, columns - 4) },
                  height: { kind: "cells", value: Math.max(1, rows - 13) },
                },
              }}
            >
              <RichText
                label="Composed instructions"
                columns={Math.max(1, columns - 4)}
                wrap
                gap={0}
                blocks={[
                  {
                    kind: "paragraph",
                    text: displayAppearanceText(instructionPreviewText, palette?.textDisplay),
                  },
                  {
                    kind: "paragraph",
                    text: displayAppearanceText(instructionPreviewSources, palette?.textDisplay),
                  },
                ]}
              />
            </ScrollArea>
          ) : null}
        </AppShell>
      );
    }
    const previewButton = (
      <Button
        id={profileActionId("profile.instructions.preview")}
        label="Preview composed instructions"
        commandId="profile.instructions.preview"
        disabled={
          !canWrite ||
          saving ||
          !profileEditable ||
          settingsSearchOpen ||
          closePromptOpen ||
          deletePromptOpen
        }
        style={{
          layout: {
            width: { kind: "cells", value: compact ? 7 : 11 },
            height: { kind: "cells", value: 1 },
            padding: 0,
          },
        }}
      >
        Preview
      </Button>
    );
    const searchButton = (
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
            width: { kind: "cells", value: shell ? 34 : compact ? 6 : 10 },
            height: { kind: "cells", value: 1 },
            padding: 0,
          },
          ...(shell ? fill(palette, "raised", undefined, "muted") : {}),
        }}
      >
        {shell ? (
          <>
            <GlyphIcon
              name="search"
              fallback="/"
              label="search"
              style={ink(palette, "muted", "raised")}
            />
            {" Search settings…"}
          </>
        ) : (
          "Search"
        )}
      </Button>
    );
    const closeButton = (
      <Button
        id={profileActionId("profile.close.request")}
        label="Close editor"
        commandId={editorCommand("profile.close.request")}
        disabled={
          isConnected() && (!(canWrite || editorCompleted) || saving || profileState === "pending")
        }
        className="bg-surface"
        {...closeButtonProps}
        {...(palette
          ? {
              style: {
                ...closeButtonProps.style,
                paint: {
                  background: palette.surface,
                  foreground: appearanceTextColor(palette.mist, palette.surface, palette.contrast),
                },
              },
            }
          : {})}
        {...(shell ? rowButton(palette, true) : {})}
      >
        {shell ? (
          <>
            <GlyphIcon
              name="close"
              fallback="x"
              label="close"
              style={ink(palette, "text", "raised")}
            />
            {" Close"}
          </>
        ) : (
          "Close"
        )}
      </Button>
    );
    const modelsButton = (
      <Button
        id={settingsControlIds.models}
        label="Models"
        commandId="profile.settings.models"
        disabled={!canFocusSettings("models")}
        {...compactButtonProps("Models")}
      >
        Models
      </Button>
    );
    const mcpButton = (
      <Button
        id={settingsControlIds.mcp}
        label="MCP preferences"
        commandId="profile.settings.mcp"
        disabled={!canFocusSettings("mcp")}
        {...compactButtonProps(compact ? "MCP" : "MCP preferences")}
      >
        {compact ? "MCP" : "MCP preferences"}
      </Button>
    );
    const grantsButton = (
      <Button
        id={settingsControlIds.grants}
        label="Permissions → Grants"
        commandId="profile.settings.grants"
        disabled={!canFocusSettings("grants")}
        {...compactButtonProps("Grants")}
      >
        Grants
      </Button>
    );
    const header = (
      <Stack
        className="bg-raised"
        direction={compactHeader ? "column" : "row"}
        gap={compactHeader ? 0 : 1}
        style={{
          layout: { width: { kind: "fraction", weight: 1 } },
          ...(palette
            ? {
                paint: {
                  background: palette.raised,
                  foreground: appearanceTextColor(palette.mist, palette.raised, palette.contrast),
                },
              }
            : {}),
        }}
      >
        <Stack
          direction="row"
          gap={1}
          style={{
            layout: {
              width: { kind: "cells", value: compactHeader ? 30 : 56 },
            },
          }}
        >
          {previewButton}
          {searchButton}
          {!compactHeader ? (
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
          ) : null}
          {!compactHeader ? (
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
          ) : null}
          {closeButton}
        </Stack>
        <Stack direction="row" gap={1}>
          {modelsButton}
          {mcpButton}
          {grantsButton}
        </Stack>
      </Stack>
    );
    const saveDisabled = !canSave();
    const discardText = shell
      ? "Reset all"
      : compact
        ? "Discard ALL"
        : "Discard ALL profile changes";
    const saveText = shell
      ? "Save changes  Ctrl+S"
      : compact
        ? "Save ALL"
        : "Save ALL profile changes";
    const discardButton = (
      <Button
        label="Discard ALL profile changes"
        id={profileActionId("profile.discard")}
        commandId={editorCommand("profile.discard")}
        disabled={
          !canWrite ||
          resolved === null ||
          resolved.profileId !== identity.id ||
          saving ||
          pendingDraftMutations > 0 ||
          !canPublishSettingsDraft()
        }
        className="bg-raised"
        {...compactButtonProps(discardText)}
      >
        {discardText}
      </Button>
    );
    const saveButton = (
      <Button
        label="Save ALL profile changes"
        id={profileActionId("profile.save")}
        commandId={editorCommand("profile.save")}
        disabled={saveDisabled}
        {...(shell ? { variant: "primary" as const } : { className: "bg-accent fg-text" })}
        {...compactButtonProps(saveText, true)}
        {...(shell && palette
          ? {
              style: {
                ...compactButtonProps(saveText, true).style,
                paint: {
                  background: palette.coral,
                  border: palette.coral,
                  foreground: appearanceTextColor(
                    palette.actionForeground,
                    palette.coral,
                    palette.contrast,
                  ),
                },
              },
            }
          : {})}
      >
        {saveText}
      </Button>
    );
    const deleteButton = (
      <Button
        id={profileActionId("profile.delete.request")}
        label={deleteAvailable ? "Delete profile" : "Delete unsupported"}
        commandId={editorCommand("profile.delete.request")}
        disabled={!canWrite || !deleteAvailable || profileState !== "available" || saving}
        className="bg-raised"
        {...compactButtonProps(deleteAvailable ? "Delete" : "Delete unsupported")}
      >
        {deleteAvailable ? "Delete" : "Delete unsupported"}
      </Button>
    );
    const shellAscii = palette?.textDisplay === "ascii";
    const currentColors = optionalAppearance.colors;
    const activePresetId =
      NAMED_APPEARANCE_PRESETS.find(
        (preset) => preset.theme === theme && presetColorsMatch(currentColors, preset),
      )?.id ??
      (currentColors === undefined ? (theme === "light" ? "paper" : "synthryn") : undefined);
    const shellLayout = peer.getProfileEditorState?.(identity.id);
    const shellRails = railPreferences(
      shellLayout?.profileId === identity.id && shellLayout.sidebar.status === "ready"
        ? shellLayout.sidebar.value?.rails
        : undefined,
    );
    const shellLayoutReady =
      shellLayout?.profileId === identity.id && shellLayout.sidebar.status === "ready";
    const railCard = (side: RailSide): RailCard => {
      const rail = shellRails[side];
      const name = side === "left" ? "Left" : "Right";
      return {
        title: `${name} sidebar`,
        description:
          side === "left" ? "Session list, tools, navigation." : "Context, files, inspector.",
        shown: !rail.collapsed,
        shownLabel: `${name} sidebar shown`,
        toggleCommandId: editorCommand(`profile.sidebar.rail.${side}.toggle`),
        width: rail.width,
        narrowerLabel: `Narrower ${side} rail`,
        narrowerCommandId: editorCommand(`profile.sidebar.rail.${side}.narrower`),
        narrowerDisabled: rail.width <= RAIL_MIN_WIDTH,
        widerLabel: `Wider ${side} rail`,
        widerCommandId: editorCommand(`profile.sidebar.rail.${side}.wider`),
        widerDisabled: rail.width >= RAIL_MAX_WIDTH,
        configureLabel: side === "left" ? "Sidebar layout" : "Configure right sidebar modules",
        configureCommandId: "profile.sidebar.open",
        ...(side === "left" ? { configureId: profileActionId("profile.sidebar.open") } : {}),
        disabled: !shellLayoutReady || !canWrite || saving || closePromptOpen || deletePromptOpen,
      };
    };
    const resetButton = (label: string, command: string, path: string) => (
      <Button
        label={label}
        commandId={command}
        id={profileActionId(command)}
        disabled={
          !canUpdateAppearanceSettings || !hasLocalAppearanceOverride(identity, resolved, path)
        }
        {...(shell ? rowButton(palette, true) : { variant: "ghost" as const })}
        {...(shell ? {} : COMPACT_ROW_BUTTON)}
      >
        Reset
      </Button>
    );
    const segment = (
      text: string,
      label: string,
      selected: boolean,
      command: string,
    ): SegmentOption => ({
      text,
      label,
      selected,
      commandId: command,
      controlId: profileActionId(command),
    });
    const appearanceShell = (
      <Stack className="col" direction="column" gap={rows >= 40 && !advancedAppearanceOpen ? 1 : 0}>
        <ThemeCards
          ascii={shellAscii}
          disabled={!canUpdateAppearanceSettings}
          cards={NAMED_APPEARANCE_PRESETS.slice(0, 4).map((preset) => ({
            id: preset.id,
            name: preset.name,
            title: preset.id === "paper" ? "Synthryn Paper" : preset.name,
            commandId: `profile.appearance.preset.${preset.id}`,
            controlId: profileActionId(`profile.appearance.preset.${preset.id}`),
            selected: preset.id === activePresetId,
            colors: {
              canvas: presetColor(preset.settings.colors?.canvas),
              raised: presetColor(preset.settings.colors?.raised),
              // The `mist` setting is the selection foreground, not body text: pick ink by theme.
              text: presetColor(preset.theme === "light" ? "#1b1b20" : "#ecebf2"),
              muted: presetColor(preset.settings.colors?.muted),
              focus: presetColor(preset.settings.colors?.indigo),
              accent: presetColor(preset.settings.colors?.coral),
            },
          }))}
        />
        <Stack className="row items-center" direction="row" gap={1}>
          <ShellText role="muted" text="More palettes:" />
          {NAMED_APPEARANCE_PRESETS.slice(4).map(({ id, name }) => (
            <Button
              key={id}
              label={`Preview ${name} palette`}
              commandId={`profile.appearance.preset.${id}`}
              id={profileActionId(`profile.appearance.preset.${id}`)}
              disabled={!canUpdateAppearanceSettings}
              semantics={{
                role: "button",
                name: `Preview ${name} palette`,
                state: { selected: id === activePresetId },
              }}
              {...rowButton(palette, true)}
            >
              {name}
            </Button>
          ))}
        </Stack>
        <Stack className="row" direction="row" gap={1}>
          <ShellCard label="Accent color">
            <ShellText role="muted" on="surface" text="Accent color" />
            <SwatchGroup
              ascii={shellAscii}
              disabled={!canUpdateAppearanceSettings}
              selectedId={(currentColors?.coral ?? ACCENT_SWATCHES[0]).toLowerCase()}
              items={ACCENT_SWATCHES.map((hex) => ({
                id: hex,
                label: `Accent ${hex}`,
                color: hex,
                commandId: `profile.appearance.accent.${hex.slice(1)}`,
              }))}
            />
          </ShellCard>
          <SegmentedField
            title="Contrast"
            disabled={!canUpdateAppearanceSettings}
            options={[
              segment(
                "Standard",
                "Standard contrast",
                contrast !== "high",
                "profile.appearance.contrast.toggle",
              ),
              segment(
                "High",
                "High contrast",
                contrast === "high",
                "profile.appearance.contrast.toggle",
              ),
            ]}
            trailing={resetButton(
              "Reset contrast override",
              "profile.appearance.contrast.reset",
              "/contrast",
            )}
          />
          <SegmentedField
            title="Density"
            disabled={!canUpdateAppearanceSettings}
            options={[
              segment(
                "Comfortable",
                "Comfortable spacing",
                spacing !== "compact",
                "profile.appearance.spacing.toggle",
              ),
              segment(
                "Compact",
                "Compact spacing",
                spacing === "compact",
                "profile.appearance.spacing.toggle",
              ),
            ]}
            trailing={resetButton(
              "Reset spacing override",
              "profile.appearance.spacing.reset",
              "/spacing",
            )}
          />
          <SegmentedField
            title="Text rendering"
            disabled={!canUpdateAppearanceSettings}
            options={[
              segment(
                "Unicode",
                "Unicode text",
                textDisplay !== "ascii",
                "profile.appearance.text-display.toggle",
              ),
              segment(
                "ASCII",
                "ASCII text",
                textDisplay === "ascii",
                "profile.appearance.text-display.toggle",
              ),
            ]}
            trailing={resetButton(
              "Reset text display override",
              "profile.appearance.text-display.reset",
              "/textDisplay",
            )}
          />
        </Stack>
        <Stack className="row items-center" direction="row" gap={1}>
          <GlyphIcon name="info" fallback="i" style={ink(palette, "muted")} />
          <ShellText
            role="muted"
            text="Color never carries meaning alone. Labels, icons, and text are always used in addition to color."
          />
        </Stack>
        <Stack className="row" direction="row" gap={1}>
          <Button
            label={`Advanced appearance ${advancedAppearanceOpen ? "expanded" : "collapsed"}`}
            commandId="profile.appearance.advanced.toggle"
            id={profileActionId("profile.appearance.advanced.toggle")}
            semantics={{
              role: "button",
              name: "Advanced appearance",
              state: { expanded: advancedAppearanceOpen },
            }}
            {...rowButton(palette, true)}
          >
            {`${advancedAppearanceOpen ? (shellAscii ? "v" : "▾") : shellAscii ? ">" : "▸"} Advanced`}
          </Button>
        </Stack>
        {advancedAppearanceOpen ? (
          <>
            <Stack className="row" direction="row" gap={1}>
              <Button
                label={appearanceFreezeLabel}
                commandId="profile.appearance.freeze"
                id={profileActionId("profile.appearance.freeze")}
                disabled={!canFreezeAppearance}
                {...rowButton(palette, true)}
              >
                {appearanceFreezeText}
              </Button>
              <Button
                label={appearanceDetachLabel}
                commandId="profile.appearance.detach"
                id={profileActionId("profile.appearance.detach")}
                disabled={!canDetachAppearance}
                {...rowButton(palette, true)}
              >
                {appearanceDetachText}
              </Button>
            </Stack>
            <Stack className="row items-center" direction="row" gap={1}>
              <ShellText role="muted" text="Follow ID:" />
              <Input
                controller={appearanceSourceId}
                disabled={!canChooseAppearanceSource}
                label="Appearance follow source ID"
                id={profileActionId("profile.field.appearance.source")}
                placeholder="Saved profile ID"
                style={{
                  layout: {
                    width: { kind: "cells", value: appearanceSourceInputWidth },
                  },
                  ...fill(palette, "surface", "line", "text"),
                }}
              />
              <Button
                label={
                  hasAppearanceFollow ? "Follow appearance source" : "Source choice unsupported"
                }
                commandId="profile.appearance.follow"
                id={profileActionId("profile.appearance.follow")}
                disabled={!canChooseAppearanceSource}
                {...rowButton(palette, true)}
              >
                Set
              </Button>
            </Stack>
          </>
        ) : null}
      </Stack>
    );
    const registeredLayoutControls = (
      <>
        <Text text="Registered plugin layouts · presentation only, never installation or permission" />
        <Stack direction="row" gap={1}>
          <Button
            id={profileActionId("profile.layout.previous")}
            commandId="profile.layout.previous"
            label="Previous registered layout"
            disabled={!canUpdateAppearanceSettings || !layoutRecords.length}
            {...COMPACT_ROW_BUTTON}
          >
            Previous
          </Button>
          <Button
            id={profileActionId("profile.layout.next")}
            commandId="profile.layout.next"
            label="Next registered layout"
            disabled={!canUpdateAppearanceSettings || !layoutRecords.length}
            {...COMPACT_ROW_BUTTON}
          >
            Next
          </Button>
        </Stack>
        <Text
          text={
            selectedLayout
              ? `Selected layout: ${selectedLayout.key.origin}/${selectedLayout.key.packageId}/${selectedLayout.key.contributionId}`
              : "Select a registered layout to place or reorder it"
          }
        />
        <Stack direction="row" gap={1}>
          {(
            [
              ["left", "Place layout left", "Left"],
              ["right", "Place layout right", "Right"],
              ["earlier", "Move layout earlier", "Earlier"],
              ["later", "Move layout later", "Later"],
              ["expand", "Expand layout module", "Expand"],
              ["collapse", "Collapse layout module", "Collapse"],
              ["remove", "Hide layout", "Hide"],
            ] as const
          ).map(([action, label, text]) => (
            <Button
              key={action}
              id={profileActionId(`profile.layout.${action}`)}
              commandId={`profile.layout.${action}`}
              label={label}
              disabled={
                !canUpdateAppearanceSettings ||
                !selectedLayout ||
                !layoutRecords.some(
                  (record) =>
                    record.registrationId === selectedLayout?.registrationId &&
                    record.revision === selectedLayout?.revision &&
                    record.key.generation === selectedLayout?.key.generation,
                )
              }
              {...COMPACT_ROW_BUTTON}
            >
              {text}
            </Button>
          ))}
        </Stack>
        <Text
          text={`Plugin layout (SyPi-owned): ${JSON.stringify(resolved?.sections.appearance.values["hostLayout"] ?? [])}`}
        />
        <Input
          controller={layoutSelection}
          label="Plugin layout selection JSON"
          placeholder="[] for default layout"
          disabled={!canUpdateAppearanceSettings}
        />
        <Button
          label="Apply plugin layout"
          commandId="profile.layout.apply"
          id={profileActionId("profile.layout.apply")}
          disabled={!canUpdateAppearanceSettings}
          {...COMPACT_ROW_BUTTON}
        >
          Apply
        </Button>
      </>
    );
    const layoutShell = shellLayoutReady ? (
      <>
        <LayoutCards
          left={railCard("left")}
          right={railCard("right")}
          columns={columns}
          inert={railsOpen && sidebarOpen}
        />
        {registeredLayoutControls}
      </>
    ) : (
      <>
        <Text text="Layout unavailable" />
        {shellLayout?.profileId === identity.id ? (
          <Button
            id={profileActionId("profile.sidebar.open")}
            commandId="profile.sidebar.open"
            label="Sidebar layout"
            disabled={!canWrite || saving || closePromptOpen || deletePromptOpen}
          />
        ) : null}
      </>
    );
    const shellIntro = {
      general: ["General", "Profile name and instructions."],
      appearance: ["Appearance", "Choose a theme and adjust how SyPi looks and feels."],
      layout: ["Layout", "Show or hide interface panels and set their width."],
      profiles: ["Profiles", "Switch, create, copy, export or delete profiles."],
      models: ["Models & accounts", "Credential and model references for this profile."],
      tools: ["Tools & MCP", "Plugin configuration, Skills and MCP preferences."],
      keybindings: ["Keybindings", "Keyboard shortcuts for the editor and workspace."],
      privacy: ["Privacy", "Context, usage indicators and permission grants."],
    } as const satisfies Record<SettingsSectionId, readonly [string, string]>;
    const shellHeader = (
      <Stack
        className="row items-center px-1"
        direction="row"
        gap={1}
        style={{
          layout: { paddingLeft: 1, paddingRight: 1 },
          ...fill(palette, "surface", undefined, "text"),
        }}
      >
        <Text className="bold" text="SyPi" style={ink(palette, "text", "surface")} />
        <Text text="/" style={ink(palette, "muted", "surface")} />
        <Text className="bold grow" text="Settings" style={ink(palette, "text", "surface")} />
        {searchButton}
        {closeButton}
      </Stack>
    );
    const frame = (body: ReactNode) =>
      shell ? (
        <SettingsShell
          columns={columns}
          palette={palette}
          selected={shellSection}
          nav={SETTINGS_SECTIONS.map(({ id }) => ({
            id,
            commandId: `profile.shell.nav.${id}`,
            disabled: saving || closePromptOpen || deletePromptOpen,
          }))}
          actionStart={
            <>
              <ShellText text="Save for:" />
              <Stack
                className="row items-center border rounded-md px-1"
                direction="row"
                gap={1}
                style={fill(palette, "surface", "line", "text")}
              >
                <ShellText on="surface" text="This profile" />
                <GlyphIcon
                  name="chevron-down"
                  fallback="v"
                  style={ink(palette, "muted", "surface")}
                />
              </Stack>
              <ShellText role="muted" text="Applies to your profile only." />
            </>
          }
          actionEnd={
            <>
              {discardButton}
              <Button
                label="Cancel"
                className="bg-raised"
                {...compactButtonProps("Cancel")}
                commandId={editorCommand("profile.close.request")}
                disabled={
                  isConnected() &&
                  (!(canWrite || editorCompleted) || saving || profileState === "pending")
                }
              >
                Cancel
              </Button>
              {saveButton}
            </>
          }
        >
          {body}
        </SettingsShell>
      ) : (
        <Panel
          className={cx(
            "col",
            dense ? undefined : "gap-1",
            dense ? "p-0" : "p-1",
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
          {body}
        </Panel>
      );
    return (
      <PaletteProvider value={palette}>
        <AppShell
          id={editorRootId}
          style={{
            layout: {
              width: { kind: "cells", value: columns },
              height: { kind: "cells", value: rows },
            },
            ...(palette
              ? {
                  paint: {
                    background: palette.canvas,
                    foreground: appearanceTextColor(palette.mist, palette.canvas, palette.contrast),
                  },
                }
              : {}),
          }}
          className={cx("col", dense ? undefined : "gap-1", "bg-canvas")}
          columns={columns}
          rows={rows}
          label="SyPi profile editor"
          navbar={shell ? shellHeader : columns > 60 ? header : undefined}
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
          {columns <= 60 ? header : null}
          {frame(
            <>
              {shell ? (
                <SectionHeading
                  title={shellIntro[shellSection][0]}
                  description={shellIntro[shellSection][1]}
                />
              ) : null}
              {peer.listProfiles && (!shell || shellSection === "profiles") ? (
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
                  openCommandId={editorCommand("profile.select.open")}
                  closeCommandId={editorCommand("profile.select.close")}
                  typeahead
                  selectCommandId="profile.select"
                  className="bg-raised"
                  style={{
                    ...(dense
                      ? {
                          layout: {
                            height: { kind: "cells", value: 1 },
                            padding: 0,
                          },
                        }
                      : {}),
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
                />
              ) : null}
              {shell && shellSection !== "general" && shellSection !== "profiles" ? null : (
                <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                  <Text
                    className="fg-accent bold"
                    text={`Profile: ${draftName.snapshot.value || identity.label}`}
                    tone="accent"
                  />
                  <Text className="fg-muted" text={`ID: ${identity.id}`} tone="muted" />
                </Stack>
              )}
              {!compactAppearanceEditor &&
              (!shell || shellSection === "general" || shellSection === "profiles") ? (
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
                  id={profileActionId("profile.field.name")}
                  placeholder="Profile name"
                  {...compactInputProps}
                />
              ) : null}
              {guardedEditor ? (
                <>
                  {shell && shellSection !== "general" && shellSection !== "profiles" ? null : (
                    <Text text={wholeProfileSummary()} />
                  )}
                  <Stack direction="row" gap={1}>
                    {shell ? null : (
                      <Button
                        id={profileActionId("profile.sidebar.open")}
                        commandId="profile.sidebar.open"
                        label="Sidebar layout"
                        disabled={!canWrite || saving || closePromptOpen || deletePromptOpen}
                        {...(compact ? compactButtonProps("Sidebar layout") : {})}
                      />
                    )}
                    {!shell || shellSection === "profiles" ? (
                      <Button
                        id={profileActionId("profile.export.preview")}
                        commandId="profile.export.preview"
                        label="Portable export preview"
                        disabled={
                          saving ||
                          !isConnected() ||
                          !peer.exportProfile ||
                          pendingDraftMutations > 0
                        }
                        {...(compact ? compactButtonProps("Export preview") : {})}
                      >
                        {compact ? "Export preview" : "Portable export preview"}
                      </Button>
                    ) : null}
                  </Stack>
                  {editorCompleted || editorReadbackRequired ? (
                    <Stack direction="row" gap={1}>
                      {editorCompleted || editorReadbackRequired ? (
                        <Button
                          id={profileActionId("profile.editor.open")}
                          commandId="profile.editor.open"
                          label="Open profile editor"
                          disabled={saving || pendingDraftMutations > 0 || !isConnected()}
                          {...compactButtonProps(compact ? "Open editor" : "Open profile editor")}
                        >
                          {compact ? "Open editor" : "Open profile editor"}
                        </Button>
                      ) : null}
                      {editorReadbackRequired &&
                      editorState?.guard &&
                      editorState.profileId === identity.id ? (
                        <Button
                          id={profileActionId("profile.editor.readback")}
                          commandId="profile.editor.readback"
                          label="Read back draft"
                          disabled={saving || pendingDraftMutations > 0 || !isConnected()}
                          {...compactButtonProps(compact ? "Read back" : "Read back draft")}
                        >
                          {compact ? "Read back" : "Read back draft"}
                        </Button>
                      ) : null}
                    </Stack>
                  ) : null}
                </>
              ) : null}
              {shell ? null : (
                <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                  {discardButton}
                  {saveButton}
                  {deleteButton}
                </Stack>
              )}
              {!compactAppearanceEditor && (!shell || shellSection === "profiles") ? (
                <>
                  <Input
                    controller={profileName}
                    disabled={!canWrite || saving || profileState === "pending"}
                    label="New profile name"
                    placeholder="Profile name"
                    {...compactInputProps}
                  />
                  {peer.getStarterOffer &&
                  peer.confirmStarter &&
                  (!compact || !showInstructionsControls || starterOffer || starterStatus) ? (
                    <Stack direction="column" gap={0}>
                      <Text text="Starters request permissions; no local grants exist until you confirm setup." />
                      <Stack direction={compact ? "row" : "column"} gap={0}>
                        {(["General", "Review", "Planning"] as const).map((starter) => (
                          <Button
                            key={starter}
                            id={profileActionId(`profile.starter.${starter}`)}
                            commandId={`profile.starter.${starter}`}
                            label={`Create ${starter} starter`}
                            disabled={!canWrite || saving || starterPending}
                            {...(compact ? compactButtonProps(starter) : {})}
                          >
                            {compact ? starter : `Create ${starter} starter`}
                          </Button>
                        ))}
                      </Stack>
                      {starterOffer?.profileId === identity.id ? (
                        <>
                          <RichText
                            columns={Math.max(1, columns - 6)}
                            wrap
                            blocks={[
                              {
                                kind: "paragraph",
                                text: `Starter ${starterOffer.starter} · Requested: ${JSON.stringify(starterOffer.selectors)} · Risk: ${starterOffer.risk} · Effective local grants: none until explicit confirmation.`,
                              },
                            ]}
                          />
                          <Button
                            id={profileActionId("profile.starter.confirm")}
                            commandId="profile.starter.confirm"
                            label="Confirm starter grants"
                            disabled={starterPending}
                          >
                            Confirm starter grants
                          </Button>
                          <Button
                            id={profileActionId("profile.starter.skip")}
                            commandId="profile.starter.skip"
                            label="Skip starter grants"
                            disabled={starterPending}
                          >
                            Skip — create no grants
                          </Button>
                        </>
                      ) : null}
                      {starterStatus ? <Text text={starterStatus} /> : null}
                    </Stack>
                  ) : null}
                  <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                    <Button
                      label="Create profile"
                      id={profileActionId("profile.create")}
                      commandId={editorCommand("profile.create")}
                      disabled={!canWrite || saving || profileState === "pending"}
                      className="bg-raised"
                      {...compactButtonProps("Create profile")}
                    >
                      Create profile
                    </Button>
                    <Button
                      label="Save as copy"
                      id={profileActionId("profile.copy")}
                      commandId={editorCommand("profile.copy")}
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
              {shell && shellSection === "profiles" ? deleteButton : null}
              {shell ? null : compact || showFullInstructions ? (
                <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                  <Text className="fg-accent bold" text={compactSectionTitle} tone="accent" />
                  {compactSection === "authReferences" ? (
                    <Button
                      label={compactAuthReferenceToggleLabel}
                      commandId="profile.authReferences.detail.toggle"
                      id={profileActionId("profile.authReferences.detail.toggle")}
                      disabled={
                        saving ||
                        profileState !== "available" ||
                        closePromptOpen ||
                        deletePromptOpen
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
                        saving ||
                        profileState !== "available" ||
                        closePromptOpen ||
                        deletePromptOpen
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
                        saving ||
                        profileState !== "available" ||
                        closePromptOpen ||
                        deletePromptOpen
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
              {shell && shellSection === "privacy" ? grantsButton : null}
              {!shell || shellSection === "privacy" ? (
                <Button
                  label="Context settings"
                  commandId="profile.settings.context.open"
                  id={profileActionId("profile.settings.context.open")}
                  disabled={!canEdit || saving}
                  {...compactButtonProps("Context settings")}
                >
                  Context settings
                </Button>
              ) : null}
              {(shell ? shellSection === "privacy" : compactSection === "context") ? (
                <ScrollArea
                  followEnd={false}
                  id={profileActionId("profile.settings.context.scroll")}
                  label="Context settings viewport"
                  offsetRow={contextScrollRow}
                  scrollCommandId="profile.settings.context.scroll"
                  bindings={[contextScrollBinding]}
                  style={{
                    layout: {
                      height: { kind: "cells", value: Math.max(5, rows - 16) },
                    },
                  }}
                >
                  <Stack direction="column" gap={0}>
                    <Text text="Context · changes are drafts used by this client's next message; Save ALL shares them" />
                    <Text
                      text={`Current Context source: ${sectionSourceLabel(contextSourceKind, contextFollowSourceId)}`}
                    />
                    <Text
                      text={`Effective: ${JSON.stringify(contextSettings(resolved?.sections.context?.values ?? {}))}`}
                    />
                    <Input
                      label="Context warning threshold percent"
                      id={profileActionId("profile.field.context.warningThreshold")}
                      controller={contextThreshold}
                      {...compactInputProps}
                    />
                    <Button
                      label="Apply warning threshold"
                      commandId="profile.settings.context.threshold"
                      id={profileActionId("profile.settings.context.threshold")}
                      disabled={!canEdit || saving}
                      {...compactButtonProps("Apply threshold")}
                    >
                      Apply threshold
                    </Button>
                    {(["compaction", "boundary", "method"] as const).map((field) => (
                      <Button
                        key={field}
                        label={`Context ${field}: ${contextSettings(resolved?.sections.context?.values ?? {})[field]}`}
                        commandId={`profile.settings.context.${field}`}
                        id={profileActionId(`profile.settings.context.${field}`)}
                        disabled={!canEdit || saving}
                        {...compactButtonProps(
                          `${field}: ${contextSettings(resolved?.sections.context?.values ?? {})[field]}`,
                        )}
                      >
                        {`${field}: ${contextSettings(resolved?.sections.context?.values ?? {})[field]}`}
                      </Button>
                    ))}
                    <Input
                      label="Custom summary prompt"
                      id={profileActionId("profile.field.context.summaryPrompt")}
                      controller={contextPrompt}
                      {...compactInputProps}
                    />
                    <Button
                      label="Apply summary prompt"
                      commandId="profile.settings.context.prompt"
                      id={profileActionId("profile.settings.context.prompt")}
                      disabled={!canEdit || saving}
                      {...compactButtonProps("Apply prompt")}
                    >
                      Apply prompt
                    </Button>
                    <Input
                      label="Context follow source ID"
                      id={profileActionId("profile.field.context.source")}
                      controller={contextSource}
                      {...compactInputProps}
                    />
                    <Stack direction="row" gap={1}>
                      {(["follow", "freeze", "detach", "inherit"] as const).map((action) => (
                        <Button
                          key={action}
                          label={`Context ${action}`}
                          commandId={`profile.settings.context.${action}`}
                          id={profileActionId(`profile.settings.context.${action}`)}
                          disabled={!canEdit || saving}
                          {...compactButtonProps(action)}
                        >
                          {action}
                        </Button>
                      ))}
                    </Stack>
                  </Stack>
                </ScrollArea>
              ) : null}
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
              {compact && !compactAppearanceEditor ? (
                <Stack direction="row" gap={1}>
                  {compactSection !== "instructions" ? (
                    <Button
                      label="Show instructions controls"
                      commandId="profile.instructions.section"
                      id={profileActionId("profile.instructions.section")}
                      disabled={
                        saving ||
                        profileState !== "available" ||
                        closePromptOpen ||
                        deletePromptOpen
                      }
                      className="bg-raised"
                      {...compactButtonProps("Instructions")}
                    >
                      Instructions
                    </Button>
                  ) : null}
                  {compactSection !== "skills" ? (
                    <Button
                      label="Show Skills controls"
                      commandId="profile.skills.section"
                      id={profileActionId("profile.skills.section")}
                      disabled={
                        !canWrite ||
                        saving ||
                        profileState !== "available" ||
                        closePromptOpen ||
                        deletePromptOpen
                      }
                      className="bg-raised"
                      {...compactButtonProps("Skills")}
                    >
                      Skills
                    </Button>
                  ) : null}
                </Stack>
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
              <ScrollArea
                id={profileActionId("profile.sections.scroll")}
                label="Profile settings viewport"
                // A form keeps its top fields in view as sections grow; only logs follow the end.
                followEnd={false}
                offsetRow={sectionsScrollRow}
                scrollCommandId="profile.sections.scroll"
                bindings={[sectionsScrollBinding]}
                style={{ layout: { height: { kind: "fraction", weight: 1 } } }}
              >
                <Stack direction="column" gap={dense ? 0 : 1}>
                  {resolved?.draftError ? (
                    <Text
                      className="fg-danger"
                      text="Preview rejected · saved value kept"
                      tone="danger"
                    />
                  ) : null}
                  {shell && shellSection === "general" ? previewButton : null}
                  {shell && shellSection === "appearance" ? appearanceShell : null}
                  {shell && shellSection === "layout" ? layoutShell : null}
                  {shell && shellSection === "models" ? modelsButton : null}
                  {shell && shellSection === "tools" ? mcpButton : null}
                  {shell && shellSection === "keybindings" ? (
                    <Text text="Key bindings are fixed in this build; there is nothing to edit here yet." />
                  ) : null}
                  {showAppearanceControls || (shell && shellSection === "privacy") ? (
                    <>
                      {shell && shellSection !== "privacy" ? null : (
                        <>
                          <Button
                            label={`Context usage: ${resolved?.sections.appearance.values["contextUsage"] === "hide" ? "hidden" : "shown"}`}
                            commandId="profile.settings.context.display"
                            id={profileActionId("profile.settings.context.display")}
                            disabled={!canEdit || saving}
                            {...compactButtonProps(
                              `Context usage: ${resolved?.sections.appearance.values["contextUsage"] === "hide" ? "hidden" : "shown"}`,
                            )}
                          >
                            {`Context usage: ${resolved?.sections.appearance.values["contextUsage"] === "hide" ? "hidden" : "shown"}`}
                          </Button>
                          <Button
                            label={`Subscription usage: ${resolved?.sections.appearance.values["subscriptionUsage"] === "show" ? "shown" : "hidden"}`}
                            commandId="profile.settings.subscription.display"
                            id={profileActionId("profile.settings.subscription.display")}
                            disabled={!canEdit || saving}
                            {...compactButtonProps(
                              `Subscription usage: ${resolved?.sections.appearance.values["subscriptionUsage"] === "show" ? "shown" : "hidden"}`,
                            )}
                          >
                            {`Subscription usage: ${resolved?.sections.appearance.values["subscriptionUsage"] === "show" ? "shown" : "hidden"}`}
                          </Button>
                        </>
                      )}
                      {!compactAppearanceEditor && !shell ? (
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
                            disabled={!canEdit}
                            commandId="profile.theme.toggle"
                            id={profileActionId("profile.theme.toggle")}
                            bindings={[
                              createActionBinding({
                                commandId: "profile.theme.toggle",
                                title: "toggle Dark appearance",
                                keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
                                pointerRoutes: [{ gesture: "activate", button: "primary" }],
                                disabled: saving,
                              }),
                            ]}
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
                              id={profileActionId("profile.field.appearance.source")}
                              placeholder="Saved profile ID"
                              style={{
                                layout: {
                                  width: {
                                    kind: "cells",
                                    value: appearanceSourceInputWidth,
                                  },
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
                              style={{
                                layout: { width: { kind: "cells", value: 8 } },
                              }}
                            >
                              Set
                            </Button>
                          </Stack>
                          {registeredLayoutControls}
                        </>
                      ) : null}
                      {showAppearanceControls &&
                      hasAppearanceSettings &&
                      (!shell || advancedAppearanceOpen) &&
                      (!compact || compactAppearanceEditor) ? (
                        <>
                          {shell ? (
                            <ShellText role="muted" bold text="Custom color override" />
                          ) : (
                            <Text
                              className="fg-accent bold"
                              text="Optional appearance"
                              tone="accent"
                            />
                          )}
                          {/* Presets are color choices, so the compact Modes tab keeps its switches on screen. */}
                          {!shell &&
                          (!compactAppearanceEditor || optionalAppearanceTab === "colors")
                            ? (compactAppearanceEditor ? [0] : [0, 4]).map((start) => (
                                <Stack
                                  key={`presets-${start}`}
                                  className={cx(
                                    "row",
                                    compactAppearanceEditor ? undefined : "gap-1",
                                  )}
                                  direction="row"
                                  gap={compactAppearanceEditor ? 0 : 1}
                                >
                                  {NAMED_APPEARANCE_PRESETS.slice(
                                    start,
                                    compactAppearanceEditor ? undefined : start + 4,
                                  ).map(({ id, name }) => {
                                    const text = compactAppearanceEditor ? name.slice(0, 3) : name;
                                    return (
                                      <Button
                                        key={id}
                                        label={`Preview ${name} palette`}
                                        commandId={`profile.appearance.preset.${id}`}
                                        id={profileActionId(`profile.appearance.preset.${id}`)}
                                        disabled={!canUpdateAppearanceSettings}
                                        className="bg-raised"
                                        {...compactButtonProps(text)}
                                      >
                                        {text}
                                      </Button>
                                    );
                                  })}
                                </Stack>
                              ))
                            : null}
                          {compactAppearanceEditor ? (
                            <Stack className={cx("row", "gap-1")} direction="row" gap={1}>
                              <Button
                                label="Optional appearance colors"
                                commandId="profile.appearance.optional.colors"
                                id={profileActionId("profile.appearance.optional.colors")}
                                disabled={saving || closePromptOpen || deletePromptOpen}
                                className="bg-raised"
                                {...compactButtonProps(
                                  "Colors",
                                  optionalAppearanceTab === "colors",
                                )}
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
                                {...(shell ? { style: ink(palette, "muted") } : {})}
                              />
                              <Stack
                                className={shell ? "row items-center" : "col"}
                                direction={shell ? "row" : "column"}
                                gap={shell ? 1 : 0}
                              >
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
                                  {...(shell
                                    ? {
                                        style: {
                                          layout: {
                                            width: {
                                              kind: "cells" as const,
                                              value: 18,
                                            },
                                            height: {
                                              kind: "cells" as const,
                                              value: 1,
                                            },
                                            padding: 0,
                                          },
                                          ...fill(palette, "raised", undefined, "text"),
                                        },
                                      }
                                    : {})}
                                />
                                <Input
                                  controller={appearanceColorInput}
                                  disabled={!canUpdateAppearanceSettings}
                                  label="Appearance color"
                                  id={profileActionId("profile.field.color")}
                                  placeholder="#rrggbb"
                                  style={{
                                    layout: {
                                      width: {
                                        kind: "cells",
                                        value: Math.min(24, Math.max(10, columns - 12)),
                                      },
                                      ...(shell
                                        ? {
                                            height: {
                                              kind: "cells" as const,
                                              value: 1,
                                            },
                                            padding: 0,
                                          }
                                        : compactInputStyle?.layout),
                                    },
                                    ...(shell ? fill(palette, "surface", undefined, "text") : {}),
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
                                      !hasLocalAppearanceOverride(
                                        identity,
                                        resolved,
                                        selectedColorPath,
                                      )
                                    }
                                    className="bg-raised"
                                    {...compactButtonProps("Reset color")}
                                  >
                                    Reset color
                                  </Button>
                                </Stack>
                              </Stack>
                              <Text
                                className={colorWarning || !colorIsValid ? "fg-danger" : "fg-muted"}
                                text={displayAppearanceText(colorFeedback, palette?.textDisplay)}
                                tone={colorWarning || !colorIsValid ? "danger" : "muted"}
                                {...(shell && !colorWarning && colorIsValid
                                  ? { style: ink(palette, "muted") }
                                  : {})}
                              />
                            </>
                          ) : null}
                          {!shell &&
                          (!compactAppearanceEditor || optionalAppearanceTab === "modes") ? (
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
                          id={profileActionId("profile.field.authReferences.source")}
                          placeholder="Saved profile ID"
                          style={{
                            layout: {
                              width: {
                                kind: "cells",
                                value: appearanceSourceInputWidth,
                              },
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
                          {...compactButtonProps("Set")}
                          style={{
                            ...compactButtonProps("Set").style,
                            layout: {
                              ...compactButtonProps("Set").style?.layout,
                              width: { kind: "cells", value: 8 },
                            },
                          }}
                        >
                          Set
                        </Button>
                      </Stack>
                      {compact ? (
                        <RichText
                          className="fg-muted"
                          label={compactAuthReferenceLabel}
                          id={profileActionId(`profile.field.${compactAuthReferenceDetail}`)}
                          columns={Math.max(1, paneColumns - 4)}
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
                            id={profileActionId("profile.field.credentialReference")}
                            columns={Math.max(1, paneColumns - 4)}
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
                            id={profileActionId("profile.field.modelReference")}
                            columns={Math.max(1, paneColumns - 4)}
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
                      {!compact ? (
                        <Text
                          className="fg-accent bold"
                          text="Configured providers"
                          tone="accent"
                        />
                      ) : null}
                      {providerBindingChoicesState === "loading" ? (
                        <Text
                          className="fg-muted"
                          text="Loading configured providers"
                          tone="muted"
                        />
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
                        columns={Math.max(1, paneColumns - 4)}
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
                          id={profileActionId("profile.field.pluginConfiguration.source")}
                          placeholder="Saved profile ID"
                          style={{
                            layout: {
                              width: {
                                kind: "cells",
                                value: appearanceSourceInputWidth,
                              },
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
                          style={{
                            layout: { width: { kind: "cells", value: 8 } },
                          }}
                        >
                          Set
                        </Button>
                      </Stack>
                      {peer.getPluginSettings &&
                      peer.setPluginSettings &&
                      peer.getProfileEditorState ? (
                        <Stack direction="column" gap={0}>
                          <Text text="Package settings · per-profile, next admission only; never credentials" />
                          <Button
                            id={profileActionId("profile.pluginSettings.review")}
                            commandId="profile.pluginSettings.review"
                            label="Review package settings"
                            disabled={!canEdit || saving}
                          />
                          {pluginSettingsPreview?.profileId === identity.id &&
                          pluginSettingsPreview.selectionRevision === selectionRevision ? (
                            <>
                              <Input
                                controller={pluginSettingsInput}
                                label="Package settings (JSON origin/packageId/value list)"
                                disabled={!canEdit || saving}
                              />
                              <Button
                                id={profileActionId("profile.pluginSettings.apply")}
                                commandId="profile.pluginSettings.apply"
                                label="Apply package settings to draft"
                                disabled={!canEdit || saving}
                              />
                            </>
                          ) : null}
                        </Stack>
                      ) : null}
                      {peer.getPluginExecutionOrder && peer.setPluginExecutionOrder ? (
                        <Stack direction="column" gap={0}>
                          <Text text="Plugin execution order · next admission only; admitted work keeps its order" />
                          <Button
                            id={profileActionId("profile.pluginOrder.review")}
                            commandId="profile.pluginOrder.review"
                            label="Review plugin execution order"
                            disabled={!canEdit || saving}
                          />
                          {pluginOrderPreview?.profileId === identity.id ? (
                            <>
                              <Text
                                text={`Resolved order: ${pluginOrderPreview.order.map((entry) => `${entry.origin}/${entry.packageId}`).join(" → ") || "No eligible hooks or observers"}`}
                              />
                              <Text
                                text={
                                  pluginOrderPreview.conflicts.join("; ") || "No order conflicts"
                                }
                              />
                              <Input
                                controller={pluginOrderInput}
                                label="Plugin order (JSON package list)"
                                disabled={!canEdit || saving}
                              />
                              <Button
                                id={profileActionId("profile.pluginOrder.apply")}
                                commandId="profile.pluginOrder.apply"
                                label="Apply plugin order to draft"
                                disabled={!canEdit || saving}
                              />
                            </>
                          ) : null}
                        </Stack>
                      ) : null}
                    </>
                  ) : null}
                  {showSkillsControls &&
                  (!resolved?.sections.skills || !peer.setSkillsSelection) ? (
                    <Text
                      className="fg-muted"
                      text="Profile Skills controls unsupported by this peer"
                    />
                  ) : null}
                  {showSkillsControls && resolved?.sections.skills && peer.setSkillsSelection ? (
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
                        columns={Math.max(1, paneColumns - 4)}
                        wrap
                        gap={0}
                        blocks={authReferenceProvenanceBlocks(
                          "Skills",
                          resolved?.sections.skills?.provenance["/selectedSkillIds"],
                          compact,
                        )}
                      />
                      <Input
                        controller={skillsSelection}
                        label="Profile selected Skill IDs (JSON array)"
                        id={profileActionId("profile.field.skills.selectedSkillIds")}
                        {...compactInputProps}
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
                        id={profileActionId("profile.field.skills.source")}
                        placeholder="Saved profile ID"
                        {...compactInputProps}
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
                          commandId={skillsCommand("profile.skills.follow")}
                          id={profileActionId("profile.skills.follow")}
                          disabled={!canWrite || saving || !peer.setSkillsFollowSource}
                          {...compactButtonProps("Follow")}
                        >
                          Follow
                        </Button>
                        <Button
                          label="Freeze followed Skills"
                          commandId={skillsCommand("profile.skills.freeze")}
                          id={profileActionId("profile.skills.freeze")}
                          disabled={
                            !canWrite ||
                            saving ||
                            !!resolved?.draftError ||
                            peer.getSkillsSourceKind?.(identity.id) !== "follow" ||
                            !peer.freezeFollowedSkills
                          }
                          {...compactButtonProps("Freeze")}
                        >
                          Freeze
                        </Button>
                        <Button
                          label="Detach Skills source"
                          commandId={skillsCommand("profile.skills.detach")}
                          id={profileActionId("profile.skills.detach")}
                          disabled={!canWrite || saving || !peer.detachSkillsSource}
                          {...compactButtonProps("Detach")}
                        >
                          Detach
                        </Button>
                        <Button
                          label="Clear local Skills selection"
                          commandId={skillsCommand("profile.skills.clear")}
                          id={profileActionId("profile.skills.clear")}
                          disabled={!canWrite || saving || !peer.clearSkillsSelection}
                          {...compactButtonProps("Inherit")}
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
                        columns={Math.max(1, paneColumns - 4)}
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
                        id={profileActionId("profile.field.instructions")}
                        multiline
                        placeholder="No profile-specific instructions"
                        style={{
                          layout: {
                            height: { kind: "cells", value: compact ? 2 : 6 },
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
                      <Stack
                        className={cx("row", "gap-1")}
                        direction="row"
                        gap={1}
                        {...(compact
                          ? {
                              style: {
                                layout: {
                                  height: { kind: "cells" as const, value: 1 },
                                },
                              },
                            }
                          : {})}
                      >
                        <Text className="fg-muted" text="Follow ID:" tone="muted" />
                        <Input
                          controller={instructionsSourceId}
                          disabled={!canChooseInstructionsSource}
                          label="Instructions follow source ID"
                          id={profileActionId("profile.field.instructions.source")}
                          placeholder="Saved profile ID"
                          style={{
                            layout: {
                              width: {
                                kind: "cells",
                                value: appearanceSourceInputWidth,
                              },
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
                          style={{
                            layout: {
                              width: { kind: "cells", value: 8 },
                              ...compactInputStyle?.layout,
                            },
                          }}
                        >
                          Set
                        </Button>
                      </Stack>
                    </>
                  ) : null}
                </Stack>
              </ScrollArea>
            </>,
          )}
          <Dialog
            id={profilePromptId("profile.close.dismiss")}
            columns={columns}
            label="Unsaved profile changes"
            title="Save changes before closing?"
            description={displayAppearanceText(closeStatus, palette?.textDisplay)}
            open={closePromptOpen && canWrite}
            invokerId={profileActionId("profile.close.request")}
            closeCommandId={editorCommand("profile.close.dismiss")}
            closeOnEscape={!saving}
            closeOnOutsideClick={!saving}
          >
            <Text text={wholeProfileSummary()} />
            {saving ? <Text text="loading..." /> : null}
            <Stack direction="column" className="col">
              <Button
                label="Cancel"
                commandId={editorCommand("profile.close.cancel")}
                id={profilePromptId("profile.close.cancel")}
                disabled={saving}
                semantics={{ role: "button", state: { selected: true } }}
                className="bg-raised"
              >
                Cancel
              </Button>
              <Button
                label="Save ALL profile changes and close"
                commandId={editorCommand("profile.close.save")}
                id={profilePromptId("profile.close.save")}
                disabled={
                  saving ||
                  !canPublishSettingsDraft() ||
                  pendingDraftMutations > 0 ||
                  editorReadbackRequired ||
                  draftNameInvalid ||
                  draftNameUpdateFailed ||
                  instructionsUpdateFailed
                }
                className="bg-raised"
              >
                Save ALL profile changes and close
              </Button>
              <Button
                label="Discard ALL profile changes and close"
                commandId={editorCommand("profile.close.discard")}
                id={profilePromptId("profile.close.discard")}
                disabled={
                  !canWrite || saving || pendingDraftMutations > 0 || !canPublishSettingsDraft()
                }
                className="bg-raised"
              >
                Discard ALL profile changes and close
              </Button>
            </Stack>
          </Dialog>
          <Dialog
            open={sidebarOpen}
            label="Sidebar layout"
            title="Sidebar layout"
            columns={columns}
            id={profileActionId(`profile.sidebar.dialog.${sidebarGeneration}`)}
            invokerId={profileActionId("profile.sidebar.open")}
            closeCommandId="profile.sidebar.close"
            closeOnEscape={true}
            style={{ layout: { gap: 0, padding: 0 } }}
          >
            <Text text={wholeProfileSummary()} />
            <RichText
              label="Sidebar layout status"
              columns={Math.max(1, columns - 10)}
              wrap
              gap={0}
              blocks={[{ kind: "paragraph", text: displayStatus }]}
            />
            <Text text="Private layout · Save and Discard apply to ALL profile changes" />
            {(() => {
              const state = peer.getProfileEditorState?.(identity.id);
              if (!state || state.profileId !== identity.id)
                return <Text text="Sidebar layout unavailable" />;
              if (state.sidebar.status !== "ready")
                return (
                  <>
                    <Text text={state.sidebar.reason} />
                    <Button
                      id={profileActionId("profile.sidebar.reset")}
                      commandId="profile.sidebar.reset"
                      label="Reset private layout override"
                      disabled={!canWrite || saving}
                      {...compactInputProps}
                    />
                  </>
                );
              const row = selectSidebarModules(state.sidebar.value?.modules).find(
                ({ preference }) => preference.key === sidebarModuleKey,
              );
              if (!row) return <Text text="No registered sidebar modules" />;
              return (
                <>
                  <Button
                    id={profileActionId("profile.sidebar.rails.open")}
                    commandId="profile.sidebar.rails.open"
                    label="Workspace rails"
                    disabled={!canWrite || saving}
                    {...compactInputProps}
                  />
                  <Button
                    commandId="profile.sidebar.module"
                    label={`Edit ${sidebarModuleKey === "core.runtime-context" ? "Approval summary" : "Runtime context"}`}
                    disabled={saving}
                    {...compactInputProps}
                  />
                  <Button
                    id={profileActionId("profile.sidebar.core.runtime-context")}
                    label={row.definition.title}
                    commandId="profile.sidebar.navigate"
                    disabled={!canWrite}
                    {...compactInputProps}
                    bindings={[
                      createActionBinding({
                        commandId: "profile.sidebar.navigate",
                        title: `Select ${row.definition.title}`,
                        keyboardRoutes: ["ArrowUp", "ArrowDown"].map((key) => ({
                          keys: [key],
                        })),
                        pointerRoutes: [{ gesture: "activate", button: "primary" }],
                      }),
                      createActionBinding({
                        commandId: "profile.sidebar.visible",
                        title: "Toggle visibility",
                        keyboardRoutes: [{ keys: ["Space"] }],
                        pointerRoutes: [],
                        disabled: saving,
                      }),
                      createActionBinding({
                        commandId: "profile.sidebar.expanded",
                        title: "Toggle expansion",
                        keyboardRoutes: [{ keys: ["Enter"] }],
                        pointerRoutes: [],
                        disabled: saving,
                      }),
                      createActionBinding({
                        commandId: "profile.sidebar.menu",
                        title: "Sidebar module menu",
                        keyboardRoutes: [{ keys: ["Menu"] }, { keys: ["Shift+F10"] }],
                        pointerRoutes: [{ gesture: "context", button: "secondary" }],
                        disabled: saving,
                      }),
                    ]}
                  />
                  <Text
                    text={`${row.preference.visible ? "Shown" : "Hidden"} · ${row.preference.side} · ${row.preference.expanded ? "Expanded" : "Collapsed"}`}
                  />
                  <Button
                    id={profileActionId("profile.sidebar.menu.open")}
                    commandId="profile.sidebar.menu"
                    label={`${row.definition.title} menu`}
                    disabled={!canWrite || saving}
                    {...compactInputProps}
                  />
                  {sidebarMenuOpen ? (
                    <Dialog
                      open
                      label={`${row.definition.title} menu`}
                      title={row.definition.title}
                      columns={columns}
                      id={profileActionId(`profile.sidebar.menu.${sidebarGeneration}`)}
                      invokerId={profileActionId("profile.sidebar.core.runtime-context")}
                      closeCommandId="profile.sidebar.menu.close"
                      closeOnEscape={true}
                      style={{ layout: { gap: 0, padding: 0 } }}
                    >
                      <Stack direction="column" gap={0}>
                        <RichText
                          label="Sidebar module status"
                          columns={Math.max(1, columns - 10)}
                          wrap
                          gap={0}
                          blocks={[{ kind: "paragraph", text: displayStatus }]}
                        />
                        <Button
                          id={profileActionId("profile.sidebar.visible")}
                          commandId="profile.sidebar.visible"
                          label={`${row.preference.visible ? "Hide" : "Show"} ${row.definition.title}`}
                          disabled={!canWrite || saving}
                          {...compactInputProps}
                        />
                        <Button
                          id={profileActionId("profile.sidebar.side")}
                          commandId="profile.sidebar.side"
                          label={`Move ${row.preference.side === "left" ? "right" : "left"}`}
                          disabled={!canWrite || saving}
                          {...compactInputProps}
                        />
                        <Button
                          id={profileActionId("profile.sidebar.up")}
                          label="Move up"
                          commandId="profile.sidebar.up"
                          disabled={!canWrite || saving || row.preference.position === 0}
                          {...compactInputProps}
                        />
                        <Button
                          id={profileActionId("profile.sidebar.down")}
                          label="Move down"
                          commandId="profile.sidebar.down"
                          disabled={!canWrite || saving || row.preference.position === 31}
                          {...compactInputProps}
                        />
                        <Button
                          id={profileActionId("profile.sidebar.expanded")}
                          commandId="profile.sidebar.expanded"
                          label={
                            row.preference.expanded
                              ? `Collapse ${row.definition.title}`
                              : `Expand ${row.definition.title}`
                          }
                          disabled={!canWrite || saving}
                          {...compactInputProps}
                        />
                        <Button
                          id={profileActionId("profile.sidebar.reset")}
                          commandId="profile.sidebar.reset"
                          label="Reset private layout override"
                          disabled={!canWrite || saving || !state.sidebar.localOverridePresent}
                          {...compactInputProps}
                        />
                        <Button
                          id={profileActionId("profile.sidebar.menu.close")}
                          commandId="profile.sidebar.menu.close"
                          label="Close module menu"
                          {...compactInputProps}
                        />
                      </Stack>
                    </Dialog>
                  ) : null}
                </>
              );
            })()}
            <Button
              id={profileActionId("profile.sidebar.close")}
              commandId="profile.sidebar.close"
              label="Close sidebar layout"
              {...compactInputProps}
            />
          </Dialog>
          <Dialog
            open={railsOpen && sidebarOpen}
            label="Workspace rails"
            title="Workspace rails"
            columns={columns}
            invokerId={profileActionId("profile.sidebar.rails.open")}
            closeCommandId="profile.sidebar.rails.close"
            closeOnEscape={true}
            style={{ layout: { gap: 0, padding: 0 } }}
          >
            <Text text={displayStatus} />
            {(() => {
              const state = peer.getProfileEditorState?.(identity.id);
              if (state?.sidebar.status !== "ready") return <Text text="Layout unavailable" />;
              const rail = railPreferences(state.sidebar.value?.rails)[railSide];
              return (
                <Stack direction="column" gap={0}>
                  <Text text={`${railSide} rail · ${rail.width} cells`} />
                  <Button
                    id={profileActionId("profile.sidebar.rails.side")}
                    commandId="profile.sidebar.rails.side"
                    label={`Edit ${railSide === "left" ? "right" : "left"} rail`}
                    disabled={saving}
                    {...compactInputProps}
                  />
                  <Button
                    id={profileActionId(`profile.sidebar.rail.${railSide}.toggle`)}
                    commandId={editorCommand(`profile.sidebar.rail.${railSide}.toggle`)}
                    label={`${rail.collapsed ? "Restore" : "Collapse"} ${railSide} rail`}
                    disabled={!canWrite || saving}
                    {...compactInputProps}
                  />
                  <Button
                    id={profileActionId(`profile.sidebar.rail.${railSide}.narrower`)}
                    commandId={editorCommand(`profile.sidebar.rail.${railSide}.narrower`)}
                    label={`Narrower ${railSide} rail`}
                    disabled={!canWrite || saving || rail.width <= RAIL_MIN_WIDTH}
                    {...compactInputProps}
                  />
                  <Button
                    id={profileActionId(`profile.sidebar.rail.${railSide}.wider`)}
                    commandId={editorCommand(`profile.sidebar.rail.${railSide}.wider`)}
                    label={`Wider ${railSide} rail`}
                    disabled={!canWrite || saving || rail.width >= RAIL_MAX_WIDTH}
                    {...compactInputProps}
                  />
                </Stack>
              );
            })()}
            <Button
              id={profileActionId("profile.sidebar.rails.close")}
              commandId="profile.sidebar.rails.close"
              label="Close workspace rails"
              {...compactInputProps}
            />
          </Dialog>
          <Dialog
            open={exportPreviewOpen}
            label="Portable export preview"
            title="Portable export preview"
            columns={columns}
            id={profileActionId("profile.export.dialog")}
            invokerId={profileActionId("profile.export.preview")}
            closeCommandId="profile.export.close"
          >
            <Text
              text={
                exportPreview?.omittedPrivateFields.includes("appearance.sidebar")
                  ? "Private sidebar layout omitted from portable profile v1"
                  : "No private sidebar layout to omit"
              }
            />
            {exportWarningsConfirmed ? (
              <Text
                text={
                  exportPreview
                    ? JSON.stringify(exportPreview.document, null, 2)
                    : "Portable export unavailable"
                }
              />
            ) : (
              <Stack direction="column" gap={0}>
                {exportPreview?.warnings.map((warning) => (
                  <RichText
                    key={warning}
                    columns={Math.max(1, columns - 4)}
                    wrap
                    gap={0}
                    blocks={[
                      {
                        kind: "paragraph",
                        text: profileTransferWarningText(warning),
                      },
                    ]}
                  />
                ))}
                <Button
                  id={profileActionId("profile.export.confirm")}
                  commandId="profile.export.confirm"
                  label="Review export document"
                />
              </Stack>
            )}
            <Button
              id={profileActionId("profile.export.close")}
              commandId="profile.export.close"
              label="Close export preview"
            />
          </Dialog>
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
            confirmCommandId={editorCommand("profile.delete.confirm")}
            cancelCommandId={editorCommand("profile.delete.cancel")}
            closeCommandId={editorCommand("profile.delete.dismiss")}
            defaultAction="cancel"
            loading={saving}
          />
          {searchDialog}
          {childView}
        </AppShell>
      </PaletteProvider>
    );
  }

  void loadProfile();

  function isProfileEditable(): boolean {
    return (
      profileState === "available" &&
      resolved !== null &&
      resolved.profileId === identity.id &&
      !resolved.draftError &&
      !appearanceSourceError &&
      !instructionsSourceError
    );
  }

  /** Whether the Save control is enabled; the Ctrl+S route asks the same question. */
  function canSave(): boolean {
    return (
      isConnected() &&
      !editorMutationBlocked() &&
      isProfileEditable() &&
      !saving &&
      pendingDraftMutations === 0 &&
      !draftNameInvalid &&
      !draftNameUpdateFailed &&
      !instructionsUpdateFailed &&
      !providerBindingSelectionError &&
      canPublishSettingsDraft()
    );
  }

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
      commandGeneration = ++editorGenerations;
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
      commandGeneration = ++editorGenerations;
    }
    const availability = JSON.stringify([
      saving,
      settingsOpening,
      settingsDialog,
      settingsSearchOpen,
      settingsSearchGeneration,
      instructionPreviewGeneration,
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
    }
  }

  /** The control a settings-search field lives in; read-only references only scroll. */
  function fieldControlNodeId(fieldId: string): string {
    switch (fieldId) {
      case "theme":
        return profileActionId("profile.theme.toggle");
      case "contrast":
        return profileActionId("profile.appearance.contrast.toggle");
      case "spacing":
        return profileActionId("profile.appearance.spacing.toggle");
      case "textDisplay":
        return profileActionId("profile.appearance.text-display.toggle");
      case "contextUsage":
        return profileActionId("profile.settings.context.display");
      case "subscriptionUsage":
        return profileActionId("profile.settings.subscription.display");
      case "context.compaction":
      case "context.boundary":
      case "context.method":
        return profileActionId(`profile.settings.${fieldId}`);
    }
    if (fieldId.startsWith("color.")) return profileActionId("profile.field.color");
    if (fieldId.startsWith("modelControls.")) return settingsControlIds.models;
    if (fieldId.startsWith("sidebar.")) return profileActionId(`profile.${fieldId}`);
    return profileActionId(`profile.field.${fieldId}`);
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
        : dialog === "grants"
          ? typeof peer.listProfileGrants === "function" &&
            typeof peer.revokeProfileGrant === "function" &&
            typeof peer.migrateLegacyCommandGrant === "function"
          : typeof peer.getMcpSettings === "function" &&
            typeof peer.setMcpSettings === "function" &&
            typeof peer.clearMcpSettings === "function");
    return (
      supported &&
      !disposed &&
      !closed &&
      !saving &&
      !editorCompleted &&
      !editorReadbackRequired &&
      !sidebarOpen &&
      !exportPreviewOpen &&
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
    return (
      editorCompleted ||
      editorReadbackRequired ||
      settingsOpening ||
      settingsDialog !== undefined ||
      settingsSearchOpen
    );
  }

  async function finishProfileDraft(
    operation: "save" | "discard",
    closeAfter: boolean,
  ): Promise<void> {
    if (
      disposed ||
      closed ||
      saving ||
      pendingDraftMutations ||
      editorMutationBlocked() ||
      !isConnected() ||
      !canPublishSettingsDraft()
    )
      return;
    if (
      operation === "save" &&
      (draftNameInvalid ||
        draftNameUpdateFailed ||
        instructionsUpdateFailed ||
        skillsError ||
        providerBindingSelectionError ||
        appearanceSourceError ||
        pluginConfigurationSourceError ||
        instructionsSourceError ||
        resolved?.draftError)
    )
      return;
    const profileId = identity.id;
    const revision = selectionRevision;
    saving = true;
    refresh();
    try {
      const reply = await enqueueDraftMutation(() => {
        if (!guarded) throw new Error("guarded editor unavailable");
        const current = guarded.getProfileEditorState(profileId);
        if (!current || current.profileId !== profileId || !current.guard)
          throw new Error("profile guard unavailable");
        editorState = current;
        return operation === "save"
          ? guarded.saveProfileEditor(profileId, current.guard)
          : guarded.discardProfileEditor(profileId, current.guard);
      });
      if (disposed || closed || revision !== selectionRevision || identity.id !== profileId) return;
      if (!("result" in reply)) throw new Error("stale profile reply");
      const result = reply.result;
      if (
        result.status === (operation === "save" ? "saved" : "discarded") &&
        result.editorState?.profileId === profileId &&
        result.editorState.guard === null
      ) {
        editorState = result.editorState;
        editorCompleted = true;
        closePromptOpen = false;
        const fallbackName = operation === "save" ? draftName.snapshot.value : identity.label;
        identity = { id: profileId, label: fallbackName };
        setDraftNameInput(fallbackName);
        try {
          const savedName = peer.getDraftName?.(profileId) ?? fallbackName;
          identity = { id: profileId, label: savedName };
          setDraftNameInput(savedName);
          // Completion removed the draft; this getter reads the accepted saved projection only.
          const current = peer.resolveDraft(profileId);
          resolved = current.profileId === profileId ? current : null;
          setInstructionsInput(resolved ? instructionsValue(resolved) : "");
          setAppearanceColorInput(resolved);
          resetSkillsInput();
          instructionsSourceId.setValue(peer.getInstructionsFollowSourceId?.(profileId) ?? "");
          appearanceSourceId.setValue(peer.getAppearanceFollowSourceId?.(profileId) ?? "");
          authReferencesSourceId.setValue(peer.getAuthReferencesFollowSourceId?.(profileId) ?? "");
          pluginConfigurationSourceId.setValue(
            peer.getPluginConfigurationFollowSourceId?.(profileId) ?? "",
          );
        } catch {
          resolved = null;
          setInstructionsInput("");
          setAppearanceColorInput(null);
          suppressSkillsUpdate = true;
          skillsSelection.setValue("");
          suppressSkillsUpdate = false;
          for (const input of [
            instructionsSourceId,
            appearanceSourceId,
            authReferencesSourceId,
            pluginConfigurationSourceId,
            skillsSourceId,
          ])
            input.setValue("");
        }
        skillsError = undefined;
        appearanceSourceError = undefined;
        authReferencesSourceError = undefined;
        pluginConfigurationSourceError = undefined;
        instructionsSourceError = undefined;
        status =
          operation === "save" ? "Saved ALL profile changes" : "Discarded ALL profile changes";
        if (!resolved) status += " · saved profile preview unavailable";
        if (operation === "save") onProfilesChanged?.();
        if (closeAfter) closePresentation();
      } else {
        if (result.status === "conflict" || result.status === "unavailable")
          editorReadbackRequired = true;
        status = "reason" in result ? result.reason : "Profile completion not acknowledged";
        closeStatus = status;
      }
    } catch {
      if (disposed || closed || revision !== selectionRevision || identity.id !== profileId) return;
      editorReadbackRequired = true;
      status = "Profile outcome unknown · explicit draft readback required";
      closeStatus = status;
    } finally {
      if (!disposed && revision === selectionRevision && identity.id === profileId) {
        saving = false;
        refresh();
      }
    }
  }

  function retireMcp(): void {
    unsubscribeGrants?.();
    unsubscribeGrants = undefined;
    grants?.dispose();
    grants = undefined;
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
    reconcileInstructionPreview();
    // A lost connection voids open prompts: none of their answers can run, and leaving
    // Settings (which needs no connection) must not be blocked behind them.
    if (!isConnected() && (closePromptOpen || deletePromptOpen)) {
      closePromptOpen = false;
      deletePromptOpen = false;
      deletePromptProfileId = null;
    }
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
        grants: allocateNodeId(),
        back: allocateNodeId(),
      };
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

  function settingsTaskControls(columns: number): ReactElement {
    // The dialogs render this outside the editor's own tree, so the Back control owns its command.
    const generation = settingsGeneration;
    const backCommandId = boundCommand("profile.settings.back", generation);
    return (
      <Stack direction="column" gap={0}>
        <OwnedAction
          commandId={backCommandId}
          onAction={() => {
            reconcileSettings();
            if (generation !== settingsGeneration || disposed || closed || !isConnected()) return;
            closeSettings();
          }}
        />
        <Button
          id={settingsControlIds.back}
          label="Back to settings"
          commandId={backCommandId}
          style={{
            layout: { height: { kind: "cells", value: 1 }, padding: 0 },
          }}
        >
          Back to settings
        </Button>
        {renderTaskControls?.(columns)}
      </Stack>
    );
  }

  async function openSettings(dialog: SettingsDialog): Promise<void> {
    if (!canOpenSettings(dialog)) return;
    const issuingProfileId = identity.id;
    const issuingRevision = selectionRevision;
    const publishDraft = (profileId: string, updated: ResolvedProfile): ResolvedProfile => {
      if (
        !disposed &&
        !closed &&
        updated.profileId === profileId &&
        identity.id === issuingProfileId &&
        profileId === issuingProfileId &&
        selectionRevision === issuingRevision
      ) {
        resolved = updated;
        refresh();
      }
      return updated;
    };
    const openWorkspace = peer.openWorkspace?.bind(peer);
    const listProviderBindings = peer.listProviderBindings?.bind(peer);
    const selectBinding = peer.selectProviderBinding?.bind(peer);
    const loadProfileDraft = peer.loadDraft?.bind(peer);
    const selectProviderBinding = selectBinding
      ? (...args: Parameters<NonNullable<ProfileEditorPeer["selectProviderBinding"]>>) =>
          enqueueDraftMutation(() => selectBinding(...args)).then((updated) =>
            publishDraft(args[0], updated),
          )
      : undefined;
    const loadDraft = loadProfileDraft
      ? (profileId: string) =>
          enqueueDraftMutation(() => loadProfileDraft(profileId)).then((updated) =>
            publishDraft(profileId, updated),
          )
      : undefined;
    const mcpConnections =
      peer.listMcpConnections &&
      peer.connectMcpServer &&
      peer.disconnectMcpServer &&
      peer.refreshMcpTools
        ? {
            listMcpConnections: peer.listMcpConnections.bind(peer),
            connectMcpServer: peer.connectMcpServer.bind(peer),
            disconnectMcpServer: peer.disconnectMcpServer.bind(peer),
            refreshMcpTools: peer.refreshMcpTools.bind(peer),
          }
        : undefined;
    const getMcpSettings = peer.getMcpSettings?.bind(peer);
    const setMcpSettings = peer.setMcpSettings?.bind(peer);
    const clearMcpSettings = peer.clearMcpSettings?.bind(peer);
    if (
      !openWorkspace ||
      (dialog === "models"
        ? !listProviderBindings || !selectProviderBinding || !loadDraft
        : dialog === "grants"
          ? !peer.listProfileGrants || !peer.revokeProfileGrant || !peer.migrateLegacyCommandGrant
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
              ...(peer.providerAuth ? { providerAuth: peer.providerAuth.bind(peer) } : {}),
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
      } else if (dialog === "grants") {
        if (!peer.listProfileGrants || !peer.revokeProfileGrant || !peer.migrateLegacyCommandGrant)
          return;
        grants = createProfileGrantsView({
          profileId,
          peer: {
            listProfileGrants: peer.listProfileGrants.bind(peer),
            revokeProfileGrant: peer.revokeProfileGrant.bind(peer),
            migrateLegacyCommandGrant: peer.migrateLegacyCommandGrant.bind(peer),
          },
          onClose: closeSettings,
        });
        unsubscribeGrants = grants.source.subscribe(refresh);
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
          ...(peer.getMcpCredentialStatus && peer.setMcpBearerToken && peer.clearMcpCredential
            ? {
                credentials: {
                  getMcpCredentialStatus: peer.getMcpCredentialStatus.bind(peer),
                  setMcpBearerToken: peer.setMcpBearerToken.bind(peer),
                  clearMcpCredential: peer.clearMcpCredential.bind(peer),
                },
              }
            : {}),
          ...(mcpConnections ? { connections: mcpConnections } : {}),
          contexts: peer,
          getContextHistory: () =>
            peer.getMcpContextHistory?.() ?? (mcpContextHistory ??= new Map()),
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

  type SettingsAction = (context?: UIActionContext) => void | Promise<void>;
  async function updateSidebar(
    action:
      | "visible"
      | "side"
      | "expanded"
      | "reset"
      | "up"
      | "down"
      | "toggle"
      | "narrower"
      | "wider",
    targetRail?: RailSide,
  ): Promise<void> {
    if (
      !guarded ||
      !(
        sidebarOpen ||
        (targetRail !== undefined && shellLayoutRendered && shellSection === "layout")
      ) ||
      saving ||
      disposed ||
      closed ||
      editorReadbackRequired ||
      editorCompleted ||
      !isConnected()
    )
      return;
    const profileId = identity.id;
    const revision = selectionRevision;
    const initialState = guarded.getProfileEditorState(profileId);
    if (
      !initialState ||
      initialState.profileId !== profileId ||
      (initialState.sidebar.status !== "ready" && action !== "reset")
    )
      return;
    const currentLayout =
      initialState.sidebar.status === "ready" ? initialState.sidebar.value : null;
    const selections = selectSidebarModules(currentLayout?.modules);
    const row = selections.find(({ preference }) => preference.key === sidebarModuleKey);
    if (!row) return;
    const rails = { ...railPreferences(currentLayout?.rails) };
    if (targetRail) {
      const rail = rails[targetRail];
      rails[targetRail] = {
        collapsed: action === "toggle" ? !rail.collapsed : rail.collapsed,
        width: Math.max(
          RAIL_MIN_WIDTH,
          Math.min(
            RAIL_MAX_WIDTH,
            rail.width + (action === "wider" ? 1 : action === "narrower" ? -1 : 0),
          ),
        ),
      };
    }
    const layout: SidebarLayoutV1 | null =
      action === "reset"
        ? null
        : {
            version: 1,
            rails,
            modules: selections.map(({ preference }) => ({
              ...preference,
              key: preference.key === "core.approvals" ? "core.approvals" : "core.runtime-context",
              ...(preference.key === sidebarModuleKey && !targetRail
                ? {
                    visible: action === "visible" ? !preference.visible : preference.visible,
                    expanded: action === "expanded" ? !preference.expanded : preference.expanded,
                    side:
                      action === "side"
                        ? preference.side === "left"
                          ? "right"
                          : "left"
                        : preference.side,
                    position: Math.max(
                      0,
                      Math.min(
                        31,
                        preference.position + (action === "up" ? -1 : action === "down" ? 1 : 0),
                      ),
                    ),
                  }
                : {}),
            })),
          };
    saving = true;
    refresh();
    try {
      const reply = await enqueueDraftMutation(() => {
        const current = guarded.getProfileEditorState(profileId);
        if (!current || current.profileId !== profileId || !current.guard)
          throw new Error("profile guard unavailable");
        editorState = current;
        return guarded.setSidebarLayout(profileId, current.guard, layout);
      });
      if (disposed || closed || revision !== selectionRevision || identity.id !== profileId) return;
      if (!("result" in reply)) throw new Error("stale profile reply");
      const result = reply.result;
      if (result.status === "updated" && result.editorState.profileId === profileId) {
        const recovering = resolved === null;
        editorState = result.editorState;
        // Recovery opened without loading inputs; initialize them now from the saved draft.
        if (recovering) loadDraftInputs(profileId, revision);
        else resolved = peer.resolveDraft(profileId);
        status = "Sidebar draft updated · review ALL profile changes";
      } else {
        if (result.status === "conflict" || result.status === "unavailable")
          editorReadbackRequired = true;
        status = "reason" in result ? result.reason : "Sidebar update not acknowledged";
      }
    } catch {
      if (disposed || closed || revision !== selectionRevision || identity.id !== profileId) return;
      status = mutationFailure("Sidebar update failed");
    } finally {
      if (!disposed && revision === selectionRevision && identity.id === profileId) {
        saving = false;
        refresh();
      }
    }
  }

  function canSearchSettings(): boolean {
    return (
      !disposed &&
      !closed &&
      !editorMutationBlocked() &&
      !saving &&
      !closePromptOpen &&
      !deletePromptOpen &&
      !profilesOpen &&
      !appearanceColorRoleOpen &&
      isConnected() &&
      resolved?.profileId === identity.id &&
      profileState === "available"
    );
  }

  const settingsActions: Record<string, SettingsAction> = {
    ...Object.fromEntries(
      (["General", "Review", "Planning"] as const).map((starter) => [
        `profile.starter.${starter}`,
        () =>
          createOrCopy(
            identity.id,
            selectionRevision,
            "create",
            () => peer.createProfile(profileName.snapshot.value || starter, starter),
            starter,
          ),
      ]),
    ),
    "profile.starter.skip": () => {
      if (starterPending) return;
      starterOffer = null;
      starterStatus = "Starter setup skipped · no local grants created.";
      selectionRevision++;
      refresh();
    },
    "profile.starter.confirm": async () => {
      const offer = starterOffer;
      const revision = selectionRevision;
      if (!offer || offer.profileId !== identity.id || starterPending || !peer.confirmStarter)
        return;
      starterPending = true;
      refresh();
      try {
        const confirmedGrants = await peer.confirmStarter(offer);
        if (disposed || identity.id !== offer.profileId || revision !== selectionRevision) return;
        starterOffer = null;
        starterStatus = `Runtime confirmed starter setup · Effective local grants: ${confirmedGrants.grants.filter((grant) => grant.status === "active").length}. Review and revoke in Permissions → Grants.`;
      } catch (error) {
        if (!disposed && identity.id === offer.profileId && revision === selectionRevision) {
          starterOffer = null;
          starterStatus = `Starter setup outcome unconfirmed; inspect Permissions → Grants before further setup: ${String(error)}`;
        }
      } finally {
        starterPending = false;
        selectionRevision++;
        refresh();
      }
    },
    "profile.pluginSettings.review": () => updatePluginSettings(false),
    "profile.pluginSettings.apply": () => updatePluginSettings(true),
    "profile.pluginOrder.review": () => updatePluginOrder(false),
    "profile.pluginOrder.apply": () => updatePluginOrder(true),
    "profile.instructions.preview": () => previewActions.previewInstructions(),
    "profile.instructions.preview.close": () => previewActions.closeInstructionPreview(),
    "profile.instructions.preview.scroll": (input) =>
      previewActions.scrollInstructionPreview(input),
    "profile.settings.context.scroll": (input) => {
      if (
        !input ||
        compactSection !== "context" ||
        input.nodeId !== profileActionId("profile.settings.context.scroll") ||
        !["keyboard", "pointer"].includes(input.inputRoute)
      )
        return;
      contextScrollDelta =
        input.inputRoute === "keyboard"
          ? input.key === "up"
            ? -1
            : input.key === "down"
              ? 1
              : 0
          : (input.pointer?.wheel?.deltaRow ?? input.pointer?.dy ?? 0);
      refresh();
    },
    "profile.settings.context.open": () => {
      if (editorMutationBlocked()) return;
      compactSection = "context";
      shellSection = "privacy";
      const settings = contextSettings(resolved?.sections.context?.values ?? {});
      contextThreshold.setValue(String(settings.warningThreshold));
      contextPrompt.setValue(settings.summaryPrompt);
      refresh();
    },
    "profile.settings.context.display": () =>
      updateOptionalAppearance(
        {
          updates: {
            contextUsage:
              resolved?.sections.appearance.values["contextUsage"] === "hide" ? "show" : "hide",
          },
        },
        "Context display draft updated",
      ),
    "profile.settings.subscription.display": () =>
      updateOptionalAppearance(
        {
          updates: {
            subscriptionUsage:
              resolved?.sections.appearance.values["subscriptionUsage"] === "show"
                ? "hide"
                : "show",
          },
        },
        "Subscription usage display draft updated",
      ),
    ...Object.fromEntries(
      [
        "threshold",
        "prompt",
        "compaction",
        "boundary",
        "method",
        "follow",
        "freeze",
        "detach",
        "inherit",
      ].map((action) => [
        `profile.settings.context.${action}`,
        async () => {
          if (
            editorMutationBlocked() ||
            saving ||
            !resolved ||
            !peer.setContextSettings ||
            !peer.setContextSource
          )
            return;
          const profileId = identity.id;
          const revision = selectionRevision;
          const current = contextSettings(resolved.sections.context?.values ?? {});
          const setContextSource = peer.setContextSource.bind(peer);
          const setContextSettings = peer.setContextSettings.bind(peer);
          saving = true;
          refresh();
          try {
            const updated = await enqueueDraftMutation(() =>
              action === "follow" || action === "freeze" || action === "detach"
                ? setContextSource(
                    profileId,
                    action,
                    action === "follow" ? contextSource.snapshot.value : undefined,
                  )
                : setContextSettings(
                    profileId,
                    action === "inherit"
                      ? {
                          clear: [
                            "compaction",
                            "warningThreshold",
                            "boundary",
                            "method",
                            "summaryPrompt",
                          ],
                        }
                      : {
                          updates:
                            action === "threshold"
                              ? {
                                  warningThreshold: Number(contextThreshold.snapshot.value),
                                }
                              : action === "prompt"
                                ? {
                                    summaryPrompt: contextPrompt.snapshot.value,
                                  }
                                : action === "compaction"
                                  ? {
                                      compaction: current.compaction === "auto" ? "ask" : "auto",
                                    }
                                  : action === "boundary"
                                    ? {
                                        boundary:
                                          current.boundary === "next-request"
                                            ? "next-run"
                                            : "next-request",
                                      }
                                    : {
                                        method:
                                          current.method === "summary" ? "truncate" : "summary",
                                      },
                        },
                  ),
            );
            if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
            resolved = updated;
            status = "Context draft updated";
          } catch (error) {
            if (disposed || revision !== selectionRevision || identity.id !== profileId) return;
            status = mutationFailure(`Context draft update failed: ${String(error)}`);
          } finally {
            if (!disposed && revision === selectionRevision && identity.id === profileId) {
              saving = false;
              refresh();
            }
          }
        },
      ]),
    ),
    "profile.skills.section": () => {
      if (
        editorMutationBlocked() ||
        disposed ||
        closed ||
        saving ||
        profileState !== "available" ||
        closePromptOpen ||
        deletePromptOpen
      )
        return;
      compactSection = "skills";
      shellSection = "tools";
      refresh();
    },
    "profile.sidebar.open": () => {
      if (
        !guarded ||
        editorMutationBlocked() ||
        saving ||
        closePromptOpen ||
        deletePromptOpen ||
        !isConnected()
      )
        return;
      sidebarGeneration++;
      sidebarModuleKey = "core.runtime-context";
      sidebarOpen = true;
      refresh();
    },
    "profile.sidebar.close": () => {
      sidebarMenuOpen = false;
      railsOpen = false;
      sidebarOpen = false;
      refresh();
    },
    "profile.sidebar.menu": () => {
      if (sidebarOpen && !saving) {
        sidebarMenuOpen = true;
        refresh();
      }
    },
    "profile.sidebar.menu.close": () => {
      sidebarMenuOpen = false;
      refresh();
    },
    "profile.sidebar.navigate": () => {
      if (sidebarOpen) {
        status = `${sidebarModuleKey === "core.runtime-context" ? "Runtime context" : "Approval summary"} selected`;
        refresh();
      }
    },
    "profile.sidebar.visible": () => updateSidebar("visible"),
    "profile.sidebar.side": () => updateSidebar("side"),
    "profile.sidebar.expanded": () => updateSidebar("expanded"),
    "profile.sidebar.reset": () => updateSidebar("reset"),
    "profile.sidebar.up": () => updateSidebar("up"),
    "profile.sidebar.down": () => updateSidebar("down"),
    "profile.sidebar.module": () => {
      sidebarGeneration++;
      sidebarModuleKey =
        sidebarModuleKey === "core.runtime-context" ? "core.approvals" : "core.runtime-context";
      sidebarMenuOpen = false;
      refresh();
    },
    "profile.sidebar.rails.open": () => {
      if (!sidebarOpen || saving) return;
      railsOpen = true;
      refresh();
    },
    "profile.sidebar.rails.close": () => {
      railsOpen = false;
      refresh();
    },
    "profile.sidebar.rails.side": () => {
      if (saving) return;
      railSide = railSide === "left" ? "right" : "left";
      sidebarGeneration++;
      refresh();
    },
    ...Object.fromEntries(
      (["left", "right"] as const).flatMap((side) =>
        (["toggle", "narrower", "wider"] as const).map((action) => [
          `profile.sidebar.rail.${side}.${action}`,
          () => updateSidebar(action, side),
        ]),
      ),
    ),
    "profile.export.preview": async () => {
      const exportProfile = peer.exportProfile?.bind(peer);
      if (!exportProfile || disposed || closed || saving || pendingDraftMutations || !isConnected())
        return;
      const profileId = identity.id;
      const revision = selectionRevision;
      saving = true;
      refresh();
      try {
        const preview = await enqueueDraftMutation(() => exportProfile(profileId));
        if (disposed || closed || revision !== selectionRevision || identity.id !== profileId)
          return;
        exportPreview = preview;
        exportWarningsConfirmed = false;
        exportPreviewOpen = true;
      } catch {
        if (disposed || closed || revision !== selectionRevision || identity.id !== profileId)
          return;
        status = "Portable export preview unavailable";
      } finally {
        if (!disposed && revision === selectionRevision && identity.id === profileId) {
          saving = false;
          refresh();
        }
      }
    },
    "profile.export.confirm": () => {
      if (!exportPreviewOpen || !exportPreview) return;
      exportWarningsConfirmed = true;
      refresh();
    },
    "profile.export.close": () => {
      exportPreviewOpen = false;
      refresh();
    },
    "profile.editor.open": async () => {
      if (disposed || closed || saving || pendingDraftMutations || !isConnected()) return;
      deletionPreparation = undefined;
      selectionRevision++;
      await loadProfile();
    },
    "profile.editor.readback": async () => {
      if (!guarded) return;
      if (
        !editorReadbackRequired ||
        disposed ||
        closed ||
        saving ||
        pendingDraftMutations ||
        !isConnected() ||
        !editorState?.guard ||
        editorState.profileId !== identity.id
      )
        return;
      const profileId = identity.id;
      const revision = selectionRevision;
      const guard = editorState.guard;
      saving = true;
      refresh();
      try {
        const reply = await enqueueDraftMutation(() => guarded.openProfileEditor(profileId, guard));
        if (disposed || closed || revision !== selectionRevision || identity.id !== profileId)
          return;
        if (!("result" in reply)) throw new Error("stale profile reply");
        const result = reply.result;
        if (result.status === "opened" && result.editorState.guard) {
          editorState = result.editorState;
          editorReadbackRequired = false;
          resolved = peer.resolveDraft(profileId);
          setDraftNameInput(peer.getDraftName?.(profileId) ?? identity.label);
          setInstructionsInput(instructionsValue(resolved));
          resetSkillsInput();
          status = "Profile draft read back · review ALL changes";
        } else status = "reason" in result ? result.reason : "Profile draft unavailable";
      } catch {
        if (revision === selectionRevision && identity.id === profileId)
          status = "Profile outcome unknown · explicit draft readback required";
      } finally {
        if (!disposed && revision === selectionRevision && identity.id === profileId) {
          saving = false;
          refresh();
        }
      }
    },
    "profile.search.open": () => {
      if (!canSearchSettings()) return;
      settingsSearchGeneration++;
      settingsSearchSelection = undefined;
      settingsSearch.setValue("");
      settingsSearchOpen = true;
      refresh();
    },
    "profile.search.close": closeSettingsSearch,
    "profile.search.navigate": (context) => {
      if (!context || !settingsSearchOpen) return;
      dispatchControllerAction(settingsSearchResults, context, {
        commandId: "selection.scroll",
      });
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
      shellSection = settingsSectionForField(field.section, field.id);
      // Search can land on the follow source or a colour role, which live in the collapsed Advanced group.
      if (shellSection === "appearance") advancedAppearanceOpen = true;
      compactAuthReferenceDetail =
        field.id === "modelReference" || field.id.startsWith("modelControls.")
          ? "modelReference"
          : "credentialReference";
      optionalAppearanceOpen =
        typeof peer.setAppearanceSettings === "function" &&
        field.section === "appearance" &&
        field.id !== "theme" &&
        field.id !== "name" &&
        !field.id.endsWith(".source") &&
        !field.id.startsWith("sidebar.");
      optionalAppearanceTab = field.color ? "colors" : "modes";
      if (field.color) switchAppearanceColorRole(field.color);
      settingsSearchOpen = false;
      settingsSearchGeneration++;
      // Sidebar fields live in the module menu of the Sidebar layout dialog; opening both is
      // navigation only and changes no preference.
      if (field.id.startsWith("sidebar.")) {
        void settingsActions["profile.sidebar.open"]?.();
        if (sidebarOpen) sidebarMenuOpen = true;
      }
      fieldReveal = {
        nodeId: fieldControlNodeId(field.id),
        // The name, the Models entry point and the sidebar menu sit outside the sections.
        scrolls: !(
          field.id === "name" ||
          field.id.startsWith("modelControls.") ||
          field.id.startsWith("sidebar.")
        ),
        renders: 0,
      };
      refresh();
    },
    "profile.sections.scroll": (input) => {
      if (
        !input ||
        input.nodeId !== profileActionId("profile.sections.scroll") ||
        !["keyboard", "pointer"].includes(input.inputRoute)
      )
        return;
      // Clipped fields leave the focus order, so paging is the keyboard path to them.
      sectionsScrollDelta =
        input.inputRoute === "keyboard"
          ? (input.key === "pageup" ? -1 : input.key === "pagedown" ? 1 : 0) * SECTIONS_PAGE_ROWS
          : (input.pointer?.wheel?.deltaRow ?? input.pointer?.dy ?? 0);
      refresh();
    },
    "profile.settings.models": () => openSettings("models"),
    "profile.settings.mcp": () => openSettings("mcp"),
    "profile.settings.grants": () => openSettings("grants"),
    "profile.settings.back": () => closeSettings(),
    "profile.skills.follow": () => changeSkillsSource("follow"),
    "profile.skills.freeze": () => changeSkillsSource("freeze"),
    "profile.skills.detach": () => changeSkillsSource("detach"),
    "profile.skills.clear": () => changeSkillsSource("clear"),
  };
  // The controls the editor renders own these commands; only a person's input may fire them.
  const profileControlActions: Record<string, SettingsAction> = {
    "profile.close.request": () => editor.requestClose(),
    "profile.close.save": () => editor.saveAndClose(),
    "profile.close.discard": () => editor.discardAndClose(),
    "profile.close.cancel": () => editor.cancelClose(),
    "profile.close.dismiss": () => editor.cancelClose(),
    "profile.delete.request": () => editor.requestDelete(),
    "profile.delete.confirm": () => editor.confirmDelete(),
    "profile.delete.cancel": () => editor.cancelDelete(),
    "profile.delete.dismiss": () => editor.cancelDelete(),
    "profile.theme.toggle": () => editor.toggleTheme(),
    "profile.theme.revert": () => editor.revertTheme(),
    "profile.appearance.freeze": () => editor.freezeAppearance(),
    "profile.appearance.detach": () => editor.detachAppearance(),
    "profile.appearance.follow": () => editor.followAppearanceSource(),
    "profile.appearance.color-role.open": () => editor.openAppearanceColorRoles(),
    "profile.appearance.color-role.close": () => editor.closeAppearanceColorRoles(),
    "profile.appearance.optional.toggle": () => editor.toggleOptionalAppearance(),
    "profile.appearance.optional.colors": () => editor.setOptionalAppearanceTab("colors"),
    "profile.appearance.optional.modes": () => editor.setOptionalAppearanceTab("modes"),
    "profile.appearance.color.preview": () => editor.previewAppearanceColor(),
    "profile.appearance.color.reset": () => editor.resetAppearanceColor(),
    "profile.appearance.contrast.toggle": () => editor.toggleAppearanceContrast(),
    "profile.appearance.contrast.reset": () => editor.resetAppearanceContrast(),
    "profile.appearance.spacing.toggle": () => editor.toggleAppearanceSpacing(),
    "profile.appearance.spacing.reset": () => editor.resetAppearanceSpacing(),
    "profile.appearance.text-display.toggle": () => editor.toggleAppearanceTextDisplay(),
    "profile.appearance.text-display.reset": () => editor.resetAppearanceTextDisplay(),
    "profile.authReferences.freeze": () => editor.freezeAuthReferences(),
    "profile.authReferences.detach": () => editor.detachAuthReferences(),
    "profile.authReferences.follow": () => editor.followAuthReferencesSource(),
    "profile.authReferences.binding.choose": (input) =>
      input ? editor.selectProviderBindingChoice(input) : undefined,
    "profile.authReferences.binding.use": () => editor.useSelectedProviderBinding(),
    "profile.authReferences.detail.toggle": () => editor.toggleCompactAuthReferenceDetail(),
    "profile.layout.apply": () => editor.applyPluginLayout(),
    ...Object.fromEntries(
      (["previous", "next"] as const).map((direction) => [
        `profile.layout.${direction}`,
        () => editor.choosePluginLayout(direction),
      ]),
    ),
    ...Object.fromEntries(
      (["left", "right", "earlier", "later", "remove", "expand", "collapse"] as const).map(
        (operation) => [`profile.layout.${operation}`, () => editor.changePluginLayout(operation)],
      ),
    ),
    "profile.pluginConfiguration.freeze": () => editor.freezePluginConfiguration(),
    "profile.pluginConfiguration.detach": () => editor.detachPluginConfiguration(),
    "profile.pluginConfiguration.follow": () => editor.followPluginConfigurationSource(),
    "profile.pluginConfiguration.section": () => editor.showPluginConfigurationControls(),
    "profile.instructions.section": () => editor.showInstructionsControls(),
    "profile.instructions.freeze": () => editor.freezeInstructions(),
    "profile.instructions.detach": () => editor.detachInstructions(),
    "profile.instructions.follow": () => editor.followInstructionsSource(),
    "profile.section.toggle": () => editor.toggleCompactSection(),
    "profile.appearance.advanced.toggle": () => editor.toggleAdvancedAppearance(),
    ...Object.fromEntries(
      SETTINGS_SECTIONS.map(({ id }) => [
        `profile.shell.nav.${id}`,
        () => editor.showShellSection(id),
      ]),
    ),
    ...Object.fromEntries(
      ACCENT_SWATCHES.map((hex) => [
        `profile.appearance.accent.${hex.slice(1)}`,
        () => editor.previewAccent(hex),
      ]),
    ),
    "profile.discard": () => editor.discard(),
    "profile.save": () => editor.save(),
    "profile.create": () => editor.create(),
    "profile.copy": () => editor.saveAsCopy(),
    "profile.select.open": () => editor.openProfileOptions(),
    "profile.select.close": () => editor.closeProfileOptions(),
    ...Object.fromEntries(
      NAMED_APPEARANCE_PRESETS.map((preset) => [
        `profile.appearance.preset.${preset.id}`,
        () => editor.previewAppearancePreset(preset.name),
      ]),
    ),
    ...Object.fromEntries(
      APPEARANCE_COLOR_ROLES.map((role) => [
        `profile.appearance.color-role.${role}`,
        () => editor.selectAppearanceColorRole(role),
      ]),
    ),
  };
  for (const [id, action] of Object.entries(profileControlActions)) {
    settingsActions[id] = (input) => {
      if (!input || !isDirectInput(input)) return;
      if (input.commandId !== id && input.commandId !== editorCommand(id)) return;
      return action(input);
    };
  }
  const actions = new Proxy(settingsActions, {
    get(target, key: string | symbol) {
      reconcileSettings();
      if (
        typeof key === "string" &&
        ["profile.sidebar.", "profile.export.", "profile.editor."].some((prefix) =>
          key.startsWith(prefix),
        )
      ) {
        const handler = target[key];
        const revision = selectionRevision;
        const profileId = identity.id;
        const generation = sidebarGeneration;
        if (!handler) return undefined;
        return (input?: UIActionContext) => {
          if (
            !input ||
            input.commandId !== (EDITOR_BOUND_COMMANDS.has(key) ? editorCommand(key) : key) ||
            disposed ||
            closed ||
            !isConnected() ||
            (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
            revision !== selectionRevision ||
            profileId !== identity.id ||
            generation !== sidebarGeneration
          )
            return;
          return handler(input);
        };
      }
      if (
        typeof key === "string" &&
        (key.startsWith("profile.search.") || key.startsWith("profile.instructions.preview"))
      ) {
        const handler = target[key];
        if (!handler) return undefined;
        const scope = profileOriginScope;
        const generation = key.startsWith("profile.instructions.preview")
          ? instructionPreviewGeneration
          : settingsSearchGeneration;
        const queryRevision = settingsSearchQueryRevision;
        return (input?: UIActionContext) => {
          reconcileSettings();
          reconcileProfileOrigins();
          if (
            !input ||
            input.commandId !== key ||
            // A pointer input from a control of an earlier dialog generation names a different id.
            (input.inputRoute === "pointer" &&
              (key === "profile.search.close" || key === "profile.search.show") &&
              input.nodeId !== profileActionId(`${key}.${settingsSearchGeneration}`)) ||
            (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
            scope !== profileOriginScope ||
            generation !==
              (key.startsWith("profile.instructions.preview")
                ? instructionPreviewGeneration
                : settingsSearchGeneration) ||
            queryRevision !== settingsSearchQueryRevision ||
            disposed ||
            closed ||
            !isConnected()
          )
            return;
          return handler(input);
        };
      }
      if (typeof key === "string" && key.startsWith("profile.settings.")) {
        const handler = target[key];
        if (!handler) return undefined;
        // The frame's state, not the state at dispatch: a replacement before the next paint refuses.
        const {
          owner: capturedOwner,
          profileId: capturedProfile,
          revision: capturedRevision,
          generation: capturedGeneration,
        } = renderedSettings;
        return (input?: UIActionContext) => {
          reconcileSettings();
          // A replaced owner allocates new control ids; an input from the old control is stale.
          const control = (
            {
              "profile.settings.models": settingsControlIds.models,
              "profile.settings.mcp": settingsControlIds.mcp,
              "profile.settings.grants": settingsControlIds.grants,
            } as Record<string, string | undefined>
          )[key];
          if (
            !input ||
            input.commandId !== key ||
            (control !== undefined && input.nodeId !== control) ||
            (input.inputRoute !== "keyboard" && input.inputRoute !== "pointer") ||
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
      return Reflect.get(target, key);
    },
    ownKeys(target) {
      reconcileSettings();
      return Object.keys(target);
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
    const sourceProfileId = skillsSourceId.snapshot.value;
    const follow = peer.setSkillsFollowSource?.bind(peer);
    const freeze = peer.freezeFollowedSkills?.bind(peer);
    const detach = peer.detachSkillsSource?.bind(peer);
    const clear = peer.clearSkillsSelection?.bind(peer);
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
          ? await enqueueDraftMutation(() => follow?.(profileId, sourceProfileId))
          : action === "freeze"
            ? await enqueueDraftMutation(() => freeze?.(profileId))
            : action === "detach"
              ? await enqueueDraftMutation(() => detach?.(profileId))
              : await enqueueDraftMutation(() => clear?.(profileId));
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
          ? await enqueueDraftMutation(
              () =>
                peer.setPluginConfigurationFollowSource?.(profileId, sourceProfileId) ?? {
                  status: "invalid",
                  reason: "invalid-draft",
                  error: "source choice unsupported",
                },
            )
          : action === "freeze"
            ? await enqueueDraftMutation(
                () =>
                  peer.freezeFollowedPluginConfiguration?.(profileId) ?? {
                    status: "invalid",
                    error: "snapshot unsupported",
                  },
              )
            : await enqueueDraftMutation(
                () =>
                  peer.detachPluginConfigurationSource?.(profileId) ?? {
                    status: "invalid",
                    error: "detach unsupported",
                  },
              );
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
          ? await enqueueDraftMutation(
              () =>
                peer.setInstructionsFollowSource?.(profileId, sourceProfileId) ?? {
                  status: "invalid",
                  reason: "invalid-draft",
                  error: "source choice unsupported",
                },
            )
          : action === "freeze"
            ? await enqueueDraftMutation(
                () =>
                  peer.freezeFollowedInstructions?.(profileId) ?? {
                    status: "invalid",
                    error: "snapshot unsupported",
                  },
              )
            : await enqueueDraftMutation(
                () =>
                  peer.detachInstructionsSource?.(profileId) ?? {
                    status: "invalid",
                    error: "detach unsupported",
                  },
              );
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

  const editor = {
    ...previewActions,
    previewGeneration: () => instructionPreviewGeneration,
    source,
    showContext(): void {
      compactSection = "context";
      shellSection = "privacy";
      const settings = contextSettings(resolved?.sections.context?.values ?? {});
      contextThreshold.setValue(String(settings.warningThreshold));
      contextPrompt.setValue(settings.summaryPrompt);
      refresh();
    },
    // Native hosts validate each supplied command/node/route against this live projection.
    get profileId(): string {
      return identity.id;
    },
    settingsSearchAvailable: canSearchSettings,
    connectionChanged(): void {
      if (!disposed && !closed) refresh();
    },
    async whenReady(expectedProfileId: string): Promise<boolean> {
      const pending = profileRead;
      const revision = selectionRevision;
      if (pending) await pending;
      return (
        pending === profileRead &&
        revision === selectionRevision &&
        identity.id === expectedProfileId &&
        canSearchSettings()
      );
    },
    inspectSetting(fieldId: string, expectedProfileId: string, current: () => boolean): boolean {
      const field = profileSettingDefinition(fieldId);
      if (!field || identity.id !== expectedProfileId || settingsSearchOpen || !canSearchSettings())
        return false;
      if (
        (field.capability === "context" && !peer.setContextSettings) ||
        (field.capability === "skills" && !peer.setSkillsSelection) ||
        (field.capability === "sidebar" && !guarded)
      )
        return false;
      pendingSettingInspection = {
        field,
        profileId: identity.id,
        revision: selectionRevision,
        current,
      };
      refresh();
      return true;
    },
    canSave,
    dialogOpen(): boolean {
      return (
        settingsOpening ||
        settingsDialog !== undefined ||
        settingsSearchOpen ||
        closePromptOpen ||
        deletePromptOpen
      );
    },
    setSkillsVisible(visible: boolean, workspaceIdentity: string): void {
      if (visible === skillsVisible && workspaceIdentity === skillsWorkspaceIdentity) return;
      skillsVisible = visible;
      skillsWorkspaceIdentity = workspaceIdentity;
      skillsVisibilityGeneration++;
      // Called while the host renders; the editor's memoized view re-reads its bound ids after.
      if (visible)
        queueMicrotask(() => {
          if (!disposed) refresh();
        });
    },
    appearancePreview(): ProfileAppearancePreview | undefined {
      if (
        editorReadbackRequired ||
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
      switchAppearanceColorRole(role);
      appearanceColorRoleOpen = false;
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
      const selectProviderBinding = peer.selectProviderBinding.bind(peer);
      try {
        const updated = await enqueueDraftMutation(() =>
          selectProviderBinding(
            profileId,
            choice.binding.credentialReference,
            choice.binding.modelReference,
          ),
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
          : `${choice.label} selected · Save to publish · not active until you press "Save ALL profile changes"`;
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
    choosePluginLayout(direction: "previous" | "next"): void {
      if (editorMutationBlocked() || saving || !layoutRecords.length) return;
      const selected = selectedLayout;
      const index = layoutRecords.findIndex(
        (record) =>
          record.registrationId === selected?.registrationId &&
          record.revision === selected?.revision &&
          record.key.generation === selected?.key.generation,
      );
      const next =
        index < 0
          ? direction === "next"
            ? 0
            : layoutRecords.length - 1
          : (index + (direction === "next" ? 1 : -1) + layoutRecords.length) % layoutRecords.length;
      selectedLayout = layoutRecords[next];
      refresh();
    },
    async changePluginLayout(action: LayoutPreferenceAction): Promise<void> {
      if (editorMutationBlocked() || saving || !selectedLayout) return;
      const selected = selectedLayout;
      const live = peer
        .getLayoutSnapshot?.(identity.id)
        ?.records.find(
          (record) =>
            record.state === "eligible" &&
            record.descriptor.kind === "layout" &&
            record.registrationId === selected.registrationId &&
            record.revision === selected.revision &&
            record.key.generation === selected.key.generation,
        );
      if (!live) {
        status = "Selected layout was retired or changed; select a current registration";
        refresh();
        return;
      }
      const current: unknown = resolved?.sections.appearance.values["hostLayout"] ?? [];
      if (!isPluginSlotSelections(current)) {
        status = "Invalid plugin layout preferences; draft kept";
        refresh();
        return;
      }
      try {
        const next = changeLayoutPreference(current, live.key, action);
        await updateOptionalAppearance(
          { updates: { hostLayout: next } },
          "Plugin layout updated · Save to publish",
        );
      } catch (error) {
        status = error instanceof Error ? error.message : "Plugin layout update failed";
        refresh();
      }
    },
    async applyPluginLayout(): Promise<void> {
      let value: unknown;
      try {
        value = JSON.parse(layoutSelection.snapshot.value);
      } catch {
        status = "Invalid layout JSON · draft kept";
        refresh();
        return;
      }
      if (!isPluginSlotSelections(value)) {
        status = "Invalid plugin layout selection · draft kept";
        refresh();
        return;
      }
      await updateOptionalAppearance(
        { updates: { hostLayout: value } },
        "Plugin layout updated · Save to publish",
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
        {
          updates: {
            spacing: current === "compact" ? "comfortable" : "compact",
          },
        },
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
    toggleAdvancedAppearance(): void {
      if (disposed || closed || closePromptOpen || deletePromptOpen) return;
      advancedAppearanceOpen = !advancedAppearanceOpen;
      refresh();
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
      shellSection = "tools";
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
      shellSection = "general";
      refresh();
    },
    showShellSection(id: SettingsSectionId): void {
      if (editorMutationBlocked()) return;
      if (disposed || closed || saving || closePromptOpen || deletePromptOpen) return;
      shellSection = id;
      if (id === "privacy") {
        const settings = contextSettings(resolved?.sections.context?.values ?? {});
        contextThreshold.setValue(String(settings.warningThreshold));
        contextPrompt.setValue(settings.summaryPrompt);
      }
      refresh();
    },
    async previewAccent(hex: string): Promise<void> {
      if (editorMutationBlocked()) return;
      const warning = lowContrastWarning("coral", hex, getPalette?.());
      await updateOptionalAppearance(
        { updates: { colors: { coral: hex } } },
        warning
          ? "Low contrast preview · inspect before saving"
          : "Temporary preview · Save to publish",
      );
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
        setDraftNameInput(next.label);
        deletionPreparation = undefined;
        selectionRevision++;
        profilesOpen = false;
        appearanceColorRoleOpen = false;
        profileState = deletionState(next.id);
        saving = false;
        status =
          profileState === "deleted"
            ? "Profile deleted · future defaults"
            : "Temporary preview · Save to publish";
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
      clearInstructionPreview();
      if (railsOpen) {
        railsOpen = false;
        refresh();
        return;
      }
      if (sidebarMenuOpen) {
        sidebarMenuOpen = false;
        refresh();
        return;
      }
      if (sidebarOpen) {
        sidebarOpen = false;
        refresh();
        return;
      }
      if (exportPreviewOpen) {
        exportPreviewOpen = false;
        refresh();
        return;
      }
      if (guardedEditor && editorCompleted) {
        closePresentation();
        return;
      }
      // Disconnected: nothing can be read back, checked or published; leave Settings, the draft stays.
      if (!isConnected()) {
        if (!disposed && !closed) closePresentation();
        return;
      }
      if (editorReadbackRequired) {
        status = "Profile outcome unresolved · read back draft before closing";
        refresh();
        return;
      }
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
      if (disposed || closed || saving || closePromptOpen || deletePromptOpen) return;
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
          if (guardedEditor) {
            await drainDraftMutations();
            return peer.hasUnsavedChanges(profileId);
          }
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
      if (guardedEditor) {
        if (closePromptOpen) await finishProfileDraft("save", true);
        return;
      }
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
      if (guardedEditor) {
        if (closePromptOpen) void finishProfileDraft("discard", true);
        return;
      }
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
          (discarded) => {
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
              const restored = peer.resolveDraft(profileId);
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
      const preparation = {};
      deletionPreparation = preparation;
      const pendingDeletionKey = deletionKey(profileId);
      const recordSuccess = deletionLifetime?.captureSuccess(profileId);
      status = "Preparing profile deletion";
      deletePromptOpen = false;
      deletePromptProfileId = null;
      refresh();
      const presentationOwner = getSettingsOwner?.();
      const ownsDeletionPresentation = (): boolean =>
        !disposed &&
        !closed &&
        revision === selectionRevision &&
        identity.id === profileId &&
        pendingDeletionKey === deletionKey(profileId) &&
        presentationOwner === getSettingsOwner?.();
      const settle = (state: "deleted" | "unknown"): void => {
        if (profileDeletionStates.get(pendingDeletionKey) !== "pending") return;
        profileDeletionStates.set(pendingDeletionKey, state);
        if (state === "deleted") recordSuccess?.();
        if (
          disposed ||
          closed ||
          identity.id !== profileId ||
          pendingDeletionKey !== deletionKey(profileId)
        )
          return;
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
        await drainDraftMutations();
        if (deletionPreparation !== preparation || !ownsDeletionPresentation()) {
          if (deletionPreparation !== preparation) return;
          deletionPreparation = undefined;
          if (!disposed && !closed && revision === selectionRevision && identity.id === profileId) {
            saving = false;
            if (status === "Preparing profile deletion")
              status = "Deletion canceled before dispatch · draft kept";
            refresh();
          }
          return;
        }
        deletionPreparation = undefined;
        profileState = "pending";
        profileDeletionStates.set(pendingDeletionKey, "pending");
        resolved = null;
        status = "Deleting profile";
        let response: void | RemoteWorkspaceSnapshot | Promise<void | RemoteWorkspaceSnapshot>;
        try {
          response = peer.deleteProfile?.(profileId);
        } catch {
          settle("unknown");
          return;
        }
        refresh();
        void Promise.resolve(response).then(
          (snapshot) => {
            try {
              if (snapshot && ownsDeletionPresentation()) {
                onProfilesChanged?.(snapshot);
                closePresentation();
              }
              return null;
            } finally {
              settle("deleted");
            }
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
    async toggleTheme(this: void): Promise<void> {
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
      // A named palette keeps painting after a bare theme flip, so switch to the other theme's default palette as the cards do.
      const staleColors = optionalAppearanceSettings(resolved).colors;
      if (
        peer.setAppearanceSettings &&
        staleColors !== undefined &&
        NAMED_APPEARANCE_PRESETS.some(
          (preset) => preset.theme !== nextTheme && presetColorsMatch(staleColors, preset),
        )
      ) {
        return updateAppearancePreset(nextTheme === "dark" ? "Synthryn Dark" : "Paper");
      }
      saving = true;
      status = "Updating appearance preview";
      refresh();
      try {
        await enqueueDraftMutation(() => peer.setAppearanceTheme(profileId, nextTheme));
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
        .then(() => enqueueDraftMutation(() => peer.revertAppearanceTheme?.(profileId) ?? false))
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
        .then(() =>
          enqueueDraftMutation(
            () =>
              peer.freezeFollowedAppearance?.(profileId) ?? {
                status: "invalid",
                error: "unsupported",
              },
          ),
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
        .then(() =>
          enqueueDraftMutation(
            () =>
              peer.detachAppearanceSource?.(profileId) ?? {
                status: "invalid",
                error: "unsupported",
              },
          ),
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
        .then(() =>
          enqueueDraftMutation(
            () =>
              peer.setAppearanceFollowSource?.(profileId, sourceProfileId) ??
              ({
                status: "invalid",
                reason: "invalid-draft",
                error: "source choice unsupported",
              } as const),
          ),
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
        .then(() =>
          enqueueDraftMutation(
            () =>
              peer.freezeFollowedAuthReferences?.(profileId) ?? {
                status: "invalid",
                error: "unsupported",
              },
          ),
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
        .then(() =>
          enqueueDraftMutation(
            () =>
              peer.detachAuthReferencesSource?.(profileId) ?? {
                status: "invalid",
                error: "unsupported",
              },
          ),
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
        .then(() =>
          enqueueDraftMutation(
            () =>
              peer.setAuthReferencesFollowSource?.(profileId, sourceProfileId) ??
              ({
                status: "invalid",
                reason: "invalid-draft",
                error: "source choice unsupported",
              } as const),
          ),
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
    async discard(this: void): Promise<void> {
      if (guardedEditor) return finishProfileDraft("discard", false);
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
    async save(this: void): Promise<void> {
      if (guardedEditor) return finishProfileDraft("save", false);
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
      selectedLayout = undefined;
      layoutRecords = [];
      sidebarOpen = false;
      sidebarMenuOpen = false;
      railsOpen = false;
      exportPreviewOpen = false;
      exportPreview = undefined;
      sidebarGeneration++;
      editorCompleted = false;
      editorReadbackRequired = false;
      editorState = undefined;
      skillsError = undefined;
      deletionPreparation = undefined;
      selectionRevision++;
      saving = false;
      closePromptOpen = false;
      deletePromptOpen = false;
      deletePromptProfileId = null;
      closeStatus = "";
      if (identity.id !== next.id) setDraftNameInput(next.label);
      identity = next;
      profileState = deletionState(next.id);
      status =
        profileState === "pending"
          ? "Deletion in progress"
          : profileState === "deleted"
            ? "Profile deleted · future defaults"
            : profileState === "unknown"
              ? "Delete failed · outcome unknown; profile may have changed"
              : "Temporary preview · Save to publish";
      // After the identity moves, so no refresh projects the replaced profile.
      closeSettings();
      void loadProfile();
      refresh();
    },
    noteDeletedProfile(profileId: string): void {
      if (disposed || closed) return;
      profileDeletionStates.set(deletionKey(profileId), "deleted");
      if (identity.id !== profileId) return;
      deletionPreparation = undefined;
      selectionRevision++;
      profileState = "deleted";
      editorState = undefined;
      editorReadbackRequired = false;
      saving = false;
      resolved = null;
      setAppearanceColorInput(null);
      status = "Profile deleted · future defaults";
      refresh();
    },
    dispose(): void {
      clearInstructionPreview();
      pendingSettingInspection = undefined;
      disposed = true;
      deletionPreparation = undefined;
      selectionRevision++;
      settingsGeneration++;
      unsubscribeModels?.();
      models?.dispose();
      retireMcp();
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
      pluginSettingsInput.dispose();
      pluginOrderInput.dispose();
      appearanceSourceId.dispose();
      layoutSelection.dispose();
      authReferencesSourceId.dispose();
      pluginConfigurationSourceId.dispose();
      appearanceColorInput.dispose();
    },
  };
  // A retained callback belongs to the owner that displayed it, not the next selection.
  return new Proxy(editor, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value !== "function" || key === "dispose") return value;
      reconcileProfileOrigins();
      const owner = profileOriginScope;
      return (...args: unknown[]) => {
        reconcileProfileOrigins();
        if (disposed || owner !== profileOriginScope) return;
        return Reflect.apply(value, target, args);
      };
    },
  });
}
