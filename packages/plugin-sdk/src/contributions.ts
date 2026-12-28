export type {
  ContributionFeature,
  ContributionInteraction,
  ContributionVersion,
  ContributionLimits,
  ContributionMode,
  ContributionHandshake,
  ContributionFailure,
  ContributionNegotiation,
  ContributionPlacement,
  ContributionUIPlacement,
  ContributionReference,
  ContributionFallback,
  ContributionConfigType,
  ContributionConfigValue,
  ContributionConfigField,
  ContributionDescriptor,
  ContributionMutation,
  ContributionMutationResult,
  ContributionRegistryError,
  ContributionRegistryResult,
} from "../../protocol/src/plugin-contribution-contract.ts";
export {
  negotiateContributions,
  isContributionDescriptor,
  fitsContributionEnvelope,
  isContributionConfigType,
  isContributionConfigValue,
} from "../../protocol/src/plugin-contribution-validation.ts";
export { captureContributionData } from "../../protocol/src/plugin-contribution-guards.ts";
export type {
  ContributionIdentity,
  ContributionCursor,
  ContributionRegistrationKey,
  ContributionRegistryState,
  ContributionRecord,
  ContributionDelivery,
  ContributionSnapshot,
} from "../../protocol/src/plugin-contribution-snapshot.ts";
export {
  captureContributionRecord,
  captureContributionDelivery,
  captureContributionSnapshot,
  captureContributionSnapshotBase,
  isContributionSnapshot,
  encodeContributionSnapshot,
  decodeContributionSnapshot,
} from "../../protocol/src/plugin-contribution-snapshot.ts";
export type {
  PluginSelector,
  PluginLoopChoice,
  PluginProviderChoice,
  PluginLayoutSlot,
  PluginSlotSelection,
  PluginHostSelections,
  ToolSchema,
  ToolTarget,
  PluginToolResult,
  TurnMessage,
  ToolOffer,
  ModelOptions,
  ModelOffer,
  LoopInput,
  LoopOutput,
  PluginLoopDescriptor,
  PluginModelDeclaration,
  ProviderPrepareInput,
  ProviderPrepareOutput,
  ProviderCompleteInput,
  ProviderCompleteOutput,
} from "../../protocol/src/plugin-customization-contract.ts";
export {
  isToolSchema,
  matchesToolSchema,
  isPluginSelector,
  isPluginLoopChoice,
  isPluginProviderChoice,
  isPluginHostSelections,
  isPluginSlotSelections,
} from "../../protocol/src/plugin-customization-contract.ts";
export type {
  PluginManifest,
  PluginManifestClientSurfaces,
  PluginClientPage,
  PluginClientTerminal,
} from "../../protocol/src/schemas/plugin-manifest.ts";
export { pluginManifest } from "./manifest.ts";
export { CLIENT_SURFACES_VERSION } from "../../protocol/src/schemas/plugin-manifest.ts";
