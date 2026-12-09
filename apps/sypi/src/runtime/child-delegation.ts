import { join } from "node:path";
import { sypiHome } from "../config/home.ts";
import type { DelegationConfig } from "../config/domains/subagent-delegation.ts";

/** What agents may choose per spawn and how isolated and background agents behave, as the runtime takes it. */
export type ChildDelegationPolicy = {
  readonly delegation: "low" | "balanced" | "high";
  readonly structured: boolean;
  readonly maxBackground: number;
  readonly maxDetached: number;
  readonly revive: boolean;
  readonly directorMode: boolean;
  readonly allowedModels: readonly {
    readonly credentialReference: string;
    readonly modelReference: string;
    readonly efforts: readonly string[];
  }[];
  readonly maxEffort: string;
  readonly isolatedCommands: "ask" | "deny";
  readonly isolationBackend: "git-worktree" | "copy-on-write";
  readonly ovnfsPath: string;
  readonly roleDirs: readonly string[];
};

/** The folders of agent role files are the user's own, then the ones the settings add. */
export const childDelegationPolicy = (config: DelegationConfig): ChildDelegationPolicy => ({
  delegation: config.delegation,
  structured: config.structured,
  maxBackground: config.maxBackground,
  maxDetached: config.maxDetached,
  revive: config.revive,
  directorMode: config.directorMode,
  allowedModels: config.allowedModels.map((entry) => ({
    credentialReference: entry.credential,
    modelReference: entry.model,
    efforts: entry.efforts,
  })),
  maxEffort: config.maxEffort,
  isolatedCommands: config.isolatedCommands,
  isolationBackend: config.isolationBackend,
  ovnfsPath: config.ovnfsPath,
  roleDirs: [join(sypiHome(), "agents"), ...config.rolesDirs],
});
