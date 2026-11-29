import { accessSync, constants, lstatSync, readFileSync, statSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import type { Configuration } from "./config.ts";
import { PROVIDERS, record, text, type Project, type ProviderId } from "./models.ts";

const FILE_LIMIT = 256 * 1024;
const USUAL = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/snap/bin"];
/** The program each provider's CLI is called. */
const CLI: Readonly<Record<ProviderId, string>> = {
  vercel: "vercel",
  netlify: "netlify",
  fly: "fly",
  cloudflare: "wrangler",
};

/** A regular file inside the workspace (no link followed), read up to a cap; undefined when absent. */
function read(workspace: string, name: string): string | undefined {
  const file = join(workspace, name);
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > FILE_LIMIT) return undefined;
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}
const json = (source: string | undefined): Record<string, unknown> => {
  try {
    return source === undefined ? {} : record(JSON.parse(source));
  } catch {
    return {};
  }
};

/** A top-level `key = "value"` of a TOML file: tables start at the first `[` line, so only what comes before. */
export function topLevel(toml: string, key: string): string | undefined {
  for (const line of toml.split(/\r?\n/u)) {
    if (/^\s*\[/u.test(line)) return undefined;
    const found = new RegExp(`^\\s*${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "u").exec(line);
    if (found) return found[1] ?? found[2];
  }
  return undefined;
}
const has = (toml: string, key: string) =>
  toml.split(/\r?\n/u).some((line) => new RegExp(`^\\s*${key}\\s*=`, "u").test(line));

/** The projects the workspace's files point at, then the ones the settings name. */
export function detect(workspace: string, config: Configuration): Project[] {
  const found: Project[] = [];
  const folder = basename(workspace);
  const vercel = read(workspace, "vercel.json");
  const linked = json(read(workspace, ".vercel/project.json"));
  if (vercel !== undefined || Object.keys(linked).length > 0) {
    const team = text(linked["orgId"]);
    found.push({
      provider: "vercel",
      id: text(linked["projectId"]),
      name: text(linked["projectName"]) || text(json(vercel)["name"]) || folder,
      team: team.startsWith("team_") ? team : "",
      found: Object.keys(linked).length > 0 ? ".vercel/project.json" : "vercel.json",
    });
  }
  const netlify = read(workspace, "netlify.toml");
  const site = text(json(read(workspace, ".netlify/state.json"))["siteId"]);
  if (netlify !== undefined || site !== "")
    found.push({
      provider: "netlify",
      id: site,
      name: folder,
      team: "",
      found: site === "" ? "netlify.toml" : ".netlify/state.json",
    });
  const fly = read(workspace, "fly.toml");
  const app = fly === undefined ? undefined : topLevel(fly, "app");
  if (fly !== undefined && app)
    found.push({ provider: "fly", id: "", name: app, team: "", found: "fly.toml" });
  const wrangler = read(workspace, "wrangler.toml");
  const pages =
    wrangler === undefined || !has(wrangler, "pages_build_output_dir")
      ? undefined
      : topLevel(wrangler, "name");
  if (pages)
    found.push({ provider: "cloudflare", id: "", name: pages, team: "", found: "wrangler.toml" });
  for (const pin of config.projects) {
    const at = found.findIndex((p) => p.provider === pin.provider && p.name === pin.name);
    const project: Project = {
      provider: pin.provider,
      id: pin.id || found[at]?.id || "",
      name: pin.name,
      team: pin.team || found[at]?.team || "",
      found: "settings",
    };
    if (at >= 0) found[at] = project;
    else found.push(project);
  }
  return found;
}

/** The file of a program on PATH (or a path as given); undefined when it is not installed. */
export function locate(program: string, extra: readonly string[] = []): string | undefined {
  const candidates = program.includes("/")
    ? [program]
    : [...(process.env["PATH"] ?? "").split(delimiter), ...USUAL, ...extra]
        .filter(Boolean)
        .map((dir) => join(dir, program));
  return candidates.find((file) => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

/** Which provider CLIs are installed; nothing is run to find out. */
export function installed(config: Configuration): Record<ProviderId, boolean> {
  return Object.fromEntries(
    PROVIDERS.map((id) => [id, locate(id === "fly" ? config.flyCommand : CLI[id]) !== undefined]),
  ) as Record<ProviderId, boolean>;
}
