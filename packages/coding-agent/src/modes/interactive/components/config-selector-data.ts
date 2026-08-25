import { homedir } from "node:os";
import { basename, dirname } from "node:path";
import { CONFIG_DIR_NAME } from "../../../config.ts";
import type {
  PathMetadata,
  ResolvedPaths,
  ResolvedResource,
} from "../../../core/package-manager.ts";
import type { Binding } from "../../../core/tui/list-surface-event.ts";

type ResourceType = "extensions" | "skills" | "prompts" | "themes";
export type TopLevelResourceType = Exclude<ResourceType, "extensions">;
export type ConfigWriteScope = "global" | "project";
export type SettingsScope = "user" | "project";
export type ProjectOverrideState = "inherit" | "load" | "unload";
export type ScopedResolvedPaths = Record<ConfigWriteScope, ResolvedPaths>;

export const RESOURCE_TYPES = [
  "extensions",
  "skills",
  "prompts",
  "themes",
] as const satisfies readonly ResourceType[];

const RESOURCE_TYPE_LABELS: Record<ResourceType, string> = {
  extensions: "extensions",
  skills: "skills",
  prompts: "prompts",
  themes: "themes",
};

const CONFIG_SWITCH_BINDING: Binding = {
  kind: "point",
  capability: "type",
  keys: [["\t", 0]],
  keyHint: "tab",
  pointers: [],
  pointerHint: "",
  action: "switch",
};

const CONFIG_MOVE_BINDING: Binding = {
  kind: "move",
  capability: "cursor",
  keys: [
    ["\x1b[A", -1],
    ["\x1b[B", 1],
    ["\x1b[5~", -1],
    ["\x1b[6~", 1],
  ],
  keyHint: "↑↓/pgup/pgdn",
  pointers: ["wheel"],
  pointerHint: "wheel",
  action: "move",
};

const CONFIG_DISMISS_BINDING: Binding = {
  kind: "cancel",
  capability: "dismiss",
  keys: [["\x1b", 0]],
  keyHint: "esc",
  pointers: [],
  pointerHint: "",
  action: "close",
};

export function configBindings(
  writeScope: ConfigWriteScope,
  projectModeAvailable: boolean,
): readonly Binding[] {
  const action: Binding = {
    kind: "activate",
    capability: "commit",
    keys: [
      [" ", 0],
      ["\r", 0],
    ],
    keyHint: "space/enter",
    pointers: ["click"],
    pointerHint: "click",
    action: writeScope === "project" ? "cycle inherit/+/-" : "toggle",
  };
  return [
    ...(projectModeAvailable ? [CONFIG_SWITCH_BINDING] : []),
    CONFIG_MOVE_BINDING,
    action,
    CONFIG_DISMISS_BINDING,
  ];
}

export interface ResourceItem {
  path: string;
  enabled: boolean;
  metadata: PathMetadata;
  resourceType: ResourceType;
  displayName: string;
}

export interface ResourceSubgroup {
  type: ResourceType;
  label: string;
  items: ResourceItem[];
}

export interface ResourceGroup {
  key: string;
  label: string;
  scope: "user" | "project" | "temporary";
  origin: "package" | "top-level";
  source: string;
  subgroups: ResourceSubgroup[];
}

function formatBaseDir(baseDir: string): string {
  const homeDir = homedir();
  let displayPath: string;

  if (baseDir === homeDir) {
    displayPath = "~";
  } else if (baseDir.startsWith(homeDir)) {
    const rest = baseDir.slice(homeDir.length);
    displayPath = `~${rest.replace(/\\/g, "/")}`;
  } else {
    displayPath = baseDir.replace(/\\/g, "/");
  }

  return displayPath.endsWith("/") ? displayPath : `${displayPath}/`;
}

function getGroupLabel(metadata: PathMetadata, agentDir: string): string {
  if (metadata.origin === "package") {
    return `${metadata.source} (${metadata.scope})`;
  }
  if (metadata.source === "auto") {
    if (metadata.baseDir) {
      return metadata.scope === "user"
        ? `user (${formatBaseDir(metadata.baseDir)})`
        : `project (${formatBaseDir(metadata.baseDir)})`;
    }
    return metadata.scope === "user"
      ? `user (${formatBaseDir(agentDir)})`
      : `project (${CONFIG_DIR_NAME}/)`;
  }
  return metadata.scope === "user" ? "user settings" : "project settings";
}

export function buildGroups(resolved: ResolvedPaths, agentDir: string): ResourceGroup[] {
  const groupMap = new Map<string, ResourceGroup>();

  const addToGroup = (resources: ResolvedResource[], resourceType: ResourceType): void => {
    for (const res of resources) {
      const { path, enabled, metadata } = res;
      const groupKey = `${metadata.origin}:${metadata.scope}:${metadata.source}:${metadata.baseDir ?? ""}`;

      let group = groupMap.get(groupKey);
      if (!group) {
        group = {
          key: groupKey,
          label: getGroupLabel(metadata, agentDir),
          scope: metadata.scope,
          origin: metadata.origin,
          source: metadata.source,
          subgroups: [],
        };
        groupMap.set(groupKey, group);
      }

      let subgroup = group.subgroups.find((sg) => sg.type === resourceType);
      if (!subgroup) {
        subgroup = {
          type: resourceType,
          label: RESOURCE_TYPE_LABELS[resourceType],
          items: [],
        };
        group.subgroups.push(subgroup);
      }

      const fileName = basename(path);
      const parentFolder = basename(dirname(path));
      let displayName: string;
      if (resourceType === "extensions" && parentFolder !== "extensions") {
        displayName = `${parentFolder}/${fileName}`;
      } else if (resourceType === "skills" && fileName === "SKILL.md") {
        displayName = parentFolder;
      } else {
        displayName = fileName;
      }
      subgroup.items.push({
        path,
        enabled,
        metadata,
        resourceType,
        displayName,
      });
    }
  };

  addToGroup(resolved.extensions, "extensions");
  addToGroup(resolved.skills, "skills");
  addToGroup(resolved.prompts, "prompts");
  addToGroup(resolved.themes, "themes");

  const groups = Array.from(groupMap.values());
  groups.sort((a, b) => {
    if (a.origin !== b.origin) {
      return a.origin === "package" ? -1 : 1;
    }
    if (a.scope !== b.scope) {
      return a.scope === "user" ? -1 : 1;
    }
    return a.source.localeCompare(b.source);
  });

  const typeOrder: Record<ResourceType, number> = {
    extensions: 0,
    skills: 1,
    prompts: 2,
    themes: 3,
  };
  for (const group of groups) {
    group.subgroups.sort((a, b) => typeOrder[a.type] - typeOrder[b.type]);
    for (const subgroup of group.subgroups) {
      subgroup.items.sort((a, b) => a.displayName.localeCompare(b.displayName));
    }
  }

  return groups;
}

export type FlatEntry =
  | { type: "group"; group: ResourceGroup }
  | { type: "subgroup"; subgroup: ResourceSubgroup; group: ResourceGroup }
  | { type: "item"; item: ResourceItem };
