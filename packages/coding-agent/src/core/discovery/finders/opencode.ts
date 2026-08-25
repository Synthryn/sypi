/**
 * OpenCode capability finder. User scope reads ~/.config/opencode; project
 * scope walks up for .opencode and also reads cwd/opencode.json. Config files
 * are JSONC (comments + trailing commas) and parsed with ../jsonc.ts. The
 * "mcp" key accepts a name->config map or an array of {name, config} entries;
 * type "local" maps to stdio transport and "remote" to http.
 */
import { join } from "node:path";
import { isRecord, makeOrigin, type FinderContext } from "../context.ts";
import { errorMessage, findProjectDir, maybeJoin, readTextFileSafe } from "../fs-utils.ts";
import { parseJsonc } from "../jsonc.ts";
import { normalizeMcpEntry } from "../mcp-common.ts";
import { scanCommandsDir, scanExtensionDir, scanSkillsDir } from "../scanners.ts";
import {
  emptyScan,
  type CapabilityOrigin,
  type DiscoveryScan,
  type McpCapability,
} from "../types.ts";

export function findOpencodeCapabilities(ctx: FinderContext): DiscoveryScan {
  const scan = emptyScan();
  const userConfigDir = join(ctx.homeDir, ".config", "opencode");
  const projectConfigDir = findProjectDir(ctx.cwd, ".opencode");
  const userOrigin = makeOrigin("opencode", "user");
  const projectOrigin = makeOrigin("opencode", "project");

  scan.skills.push(...scanSkillsDir(join(userConfigDir, "skills"), userOrigin, ctx));
  scan.skills.push(...scanSkillsDir(maybeJoin(projectConfigDir, "skills"), projectOrigin, ctx));
  scan.commands.push(...scanCommandsDir(join(userConfigDir, "commands"), userOrigin, ctx));
  scan.commands.push(
    ...scanCommandsDir(maybeJoin(projectConfigDir, "commands"), projectOrigin, ctx),
  );
  scan.extensions.push(...scanExtensionDir(join(userConfigDir, "plugins"), userOrigin, ctx));
  scan.extensions.push(
    ...scanExtensionDir(maybeJoin(projectConfigDir, "plugins"), projectOrigin, ctx),
  );

  // Project config files are scanned before the cwd-level file so a
  // project-local server wins the name on equal-priority ties.
  scan.mcp.push(...scanOpencodeConfig(join(userConfigDir, "opencode.json"), userOrigin, ctx));
  scan.mcp.push(
    ...scanOpencodeConfig(maybeJoin(projectConfigDir, "opencode.json"), projectOrigin, ctx),
  );
  scan.mcp.push(...scanOpencodeConfig(join(ctx.cwd, "opencode.json"), projectOrigin, ctx));
  return scan;
}

function scanOpencodeConfig(
  file: string | undefined,
  origin: CapabilityOrigin,
  ctx: FinderContext,
): McpCapability[] {
  if (file === undefined) return [];
  const text = readTextFileSafe(file, origin.source, origin.scope, ctx.issues);
  if (text === undefined) return [];
  let parsed: unknown;
  try {
    parsed = parseJsonc(text);
  } catch (error) {
    ctx.issues.push({
      source: origin.source,
      scope: origin.scope,
      path: file,
      code: "malformed-config",
      message: `could not parse ${file}: ${errorMessage(error)}`,
    });
    return [];
  }
  if (!isRecord(parsed)) {
    ctx.issues.push({
      source: origin.source,
      scope: origin.scope,
      path: file,
      code: "malformed-config",
      message: `${file} must be a JSON object`,
    });
    return [];
  }
  const mcp = parsed["mcp"];
  if (mcp === undefined) return [];
  const result: McpCapability[] = [];
  const pushEntry = (name: string, config: Readonly<Record<string, unknown>>): void => {
    const transportType = opencodeTransport(config);
    const capability = normalizeMcpEntry(name, config, origin, ctx, {
      configFile: file,
      ...(transportType === undefined ? {} : { transportType }),
      urlInfer: "http",
    });
    if (capability !== undefined) result.push(capability);
  };
  if (Array.isArray(mcp)) {
    for (const item of mcp) {
      if (!isRecord(item)) {
        ctx.issues.push({
          source: origin.source,
          scope: origin.scope,
          path: file,
          code: "unparsable-entry",
          message: "mcp array entries must be objects",
        });
        continue;
      }
      const name = item["name"];
      if (typeof name !== "string" || name === "") {
        ctx.issues.push({
          source: origin.source,
          scope: origin.scope,
          path: file,
          code: "unparsable-entry",
          message: "mcp array entries need a name",
        });
        continue;
      }
      pushEntry(name, isRecord(item["config"]) ? item["config"] : item);
    }
  } else if (isRecord(mcp)) {
    for (const [name, config] of Object.entries(mcp)) {
      if (!isRecord(config)) {
        ctx.issues.push({
          source: origin.source,
          scope: origin.scope,
          path: file,
          code: "unparsable-entry",
          message: `mcp server "${name}" must be a map`,
        });
        continue;
      }
      pushEntry(name, config);
    }
  } else {
    ctx.issues.push({
      source: origin.source,
      scope: origin.scope,
      path: file,
      code: "malformed-config",
      message: `"mcp" in ${file} must be a map or array`,
    });
  }
  return result;
}

function opencodeTransport(
  config: Readonly<Record<string, unknown>>,
): "stdio" | "http" | "sse" | undefined {
  if (config["type"] === "local") return "stdio";
  if (config["type"] === "remote") return "http";
  return undefined;
}
