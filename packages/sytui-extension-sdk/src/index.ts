export type PackageBoundary = never;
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
