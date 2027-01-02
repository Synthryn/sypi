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

/** A typed address, and whether its destinations may reach private and loopback addresses. */
export const REACH = [
  ["https://10.example.com", false, false],
  ["https://192.168.example.com", false, false],
  ["https://localhost.example.com", false, false],
  ["http://127.example.com", false, false],
  ["https://8.8.8.8", false, false],
  ["https://172.32.0.1", false, false],
  ["https://172.31.255.1", true, false],
  ["https://192.168.1.10", true, false],
  ["http://10.0.0.5", true, false],
  ["http://[::1]:3100", true, true],
  ["http://localhost:3100", true, true],
  ["https://127.0.0.1", true, false],
] as const;
