import type { SypiConfig } from "../../config/schema.ts";
import type { McpSource } from "../../runtime/mcp.ts";
import type { ModelsSource } from "../../runtime/models.ts";
import type { ThemeCatalog } from "../../theme/registry.ts";
import { LEVELS } from "../effort/model.ts";
import { matchRank } from "./match-rank.ts";
import type { Candidate } from "./providers.ts";

/** What a command's argument can be completed with. */
export type ArgumentKind = "model" | "theme" | "folder" | "effort" | "mcp";

export interface ArgumentValue {
  readonly value: string;
  readonly detail: string;
}

/** The commands (by action id) whose argument is a value of one kind. */
export const ARGUMENT_KINDS: Readonly<Record<string, ArgumentKind>> = {
  "model.pick": "model",
  "theme.set": "theme",
  "workspace.cd": "folder",
  "model.effort": "effort",
  "mcp.open": "mcp",
};

/** Where each kind's values come from; a missing source offers none. */
export interface ArgumentSources {
  readonly models?: Pick<ModelsSource, "models">;
  readonly mcp?: Pick<McpSource, "list">;
  readonly themes?: () => Pick<ThemeCatalog, "themes">;
}

/** The values of `kind` that need the runtime or the app; folders come from the workspace listing. */
export async function argumentValues(
  kind: ArgumentKind,
  sources: ArgumentSources,
): Promise<readonly ArgumentValue[]> {
  switch (kind) {
    case "theme":
      return (sources.themes?.().themes ?? []).map((theme) => ({
        value: theme.id,
        detail: theme.name,
      }));
    case "model": {
      const listing = await sources.models?.models();
      return listing?.ok === true
        ? listing.models.map((entry) => ({ value: entry.name, detail: entry.providerLabel }))
        : [];
    }
    case "effort": {
      const listing = await sources.models?.models();
      const current =
        listing?.ok === true ? listing.models.find((m) => m.key === listing.current) : undefined;
      return [...LEVELS, "default"].map((value) => ({
        value,
        detail:
          current !== undefined && current.efforts.length > 0
            ? `${current.name}: ${current.efforts.join(", ")}`
            : "",
      }));
    }
    case "mcp": {
      const listing = await sources.mcp?.list();
      return listing?.ok === true
        ? listing.servers.map((server) => ({
            value: server.id,
            detail: server.enabled ? server.name : `${server.name} (off)`,
          }))
        : [];
    }
    case "folder":
      return [];
  }
}

/**
 * The popover rows for a typed argument: values best match first; folders browse like `@` paths
 * (a query ending in `/` lists that folder's own entries). Accepting replaces the whole argument.
 */
export function argumentCandidates(
  kind: ArgumentKind,
  values: readonly ArgumentValue[],
  query: string,
  config: SypiConfig["composer"],
): Candidate[] {
  const needle = query.toLowerCase();
  let hits: ArgumentValue[];
  if (kind === "folder" && (query === "" || query.endsWith("/"))) {
    hits = values
      .filter((v) => v.value.length > query.length && v.value.startsWith(query))
      .filter((v) => !v.value.slice(query.length, -1).includes("/"))
      .toSorted((a, b) => a.value.localeCompare(b.value));
  } else {
    const ranked: { item: ArgumentValue; rank: number }[] = [];
    for (const item of values) {
      const rank = Math.min(
        matchRank(item.value, needle, config.completionMatch) ?? Infinity,
        matchRank(item.detail, needle, config.completionMatch) ?? Infinity,
      );
      if (rank !== Infinity) ranked.push({ item, rank });
    }
    hits = ranked
      .toSorted((a, b) => a.rank - b.rank || a.item.value.localeCompare(b.item.value))
      .map((r) => r.item);
  }
  return hits.slice(0, config.argMaxResults).map(({ value, detail }) => ({
    key: value,
    label: value,
    aliases: [],
    detail,
    replacement: value,
    exact: value.toLowerCase() === needle,
    folder: kind === "folder" && value.endsWith("/"),
    icon: "",
  }));
}
