/** Skill folders of enabled plugin bundles; set by the bundles feature while it is installed. */
let bundleRoots: () => readonly string[] = () => [];
export const provideBundleSkillRoots = (roots: () => readonly string[]): (() => void) => {
  bundleRoots = roots;
  return () => {
    if (bundleRoots === roots) bundleRoots = () => [];
  };
};

/** The configured skill folders as a list, blanks dropped, then those of enabled plugin bundles. */
export const skillRoots = (setting: string): string[] => [
  ...setting
    .split(",")
    .map((root) => root.trim())
    .filter((root) => root !== ""),
  ...bundleRoots(),
];
