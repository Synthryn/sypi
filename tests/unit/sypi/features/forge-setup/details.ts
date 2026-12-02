import type { ExtensionDetails } from "../../../../../apps/sypi/src/runtime/extensions.ts";

export const PLAIN: ExtensionDetails = {
  id: "any-git-host",
  name: "Any git host",
  version: "1.0.0",
  description: "A Git host package",
  origin: "local:any-git-host",
  permissions: { mode: "inherit-profile" },
  program: undefined,
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
};

export const GIT_HOST: ExtensionDetails = { ...PLAIN, guidedSetup: "git-host" };
export const GIT_API: ExtensionDetails = {
  ...PLAIN,
  id: "any-git-api",
  guidedSetup: "git-host-api",
};
