export type PackageBoundary = never;
export {
  satisfiesExtensionApi,
  isValidExtensionApiRange,
  isValidExtensionApiVersion,
  SYTUI_EXTENSION_API_RANGE,
  SYTUI_EXTENSION_API_VERSION,
  EXTENSION_API_RANGE,
  EXTENSION_API_VERSION,
} from "./extension-api.ts";
export {
  MAX_APP_LOCAL_COMPONENT_SLOTS,
  parseAppLocalComponentSlotOverrides,
  parseAppLocalComponentSlotScope,
  parseAppLocalComponentSlots,
} from "./component-slots.ts";
export type {
  AppLocalComponentSlot,
  AppLocalComponentSlotOverride,
  AppLocalComponentSlotScope,
  ComponentSlotAddress,
  ResolvedComponentSlot,
} from "./component-slots.ts";
export {
  computeDeclarativePackageDigest,
  DEFAULT_DECLARATIVE_PACKAGE_LIMITS,
  loadDeclarativePackage,
  parseDeclarativePackage,
  validateDeclarativeManifest,
} from "./declarative.ts";
export type {
  DeclarativeIcon,
  DeclarativeIconSet,
  DeclarativeKeyBinding,
  DeclarativeKeymap,
  DeclarativeLoaderOptions,
  DeclarativeManifest,
  DeclarativePackage,
  DeclarativePackageLimits,
  DeclarativePackageResources,
  DeclarativePackageSource,
  DeclarativeRecipe,
  DeclarativeRecipeVariant,
  DeclarativeSceneNode,
  DeclarativeSceneNodeKind,
  DeclarativeSceneTemplate,
  DeclarativeTheme,
  DeclarativeTokenSet,
  LoadedDeclarativePackage,
} from "./declarative.ts";
