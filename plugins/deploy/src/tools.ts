import type { PluginHostJson } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { detect } from "./detect.ts";
import {
  DeployError,
  LABEL,
  PROVIDERS,
  age,
  clip,
  oneLine,
  type Deployment,
  type Lines,
  type Project,
  type ProviderId,
} from "./models.ts";
import { PROVIDER, type Context } from "./providers.ts";

type Json = PluginHostJson;
export type Args = { readonly [key: string]: Json };

export const STATUS = "deploy_status";
export const LOGS = "deploy_logs";
/** The most characters of log text a result carries. */
export const LOG_CHARS = 16_000;

export interface Call {
  readonly context: Context;
  readonly workspace: string;
  readonly now: number;
}

/** The arguments of a call, checked to be an object that names only `allowed` keys. */
function argumentsOf(input: Json, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new DeployError("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key)))
    throw new DeployError("Invalid input");
  return input as Args;
}
function str(args: Args, key: string, max: number): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    throw new DeployError(`${key} must be text of at most ${max} characters.`);
  return value;
}
function whole(args: Args, key: string, min: number, max: number): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new DeployError(`${key} must be a whole number from ${min} to ${max}.`);
  return value;
}
function providerArg(args: Args): ProviderId | undefined {
  const given = str(args, "provider", 16);
  if (given !== undefined && !PROVIDERS.includes(given as ProviderId))
    throw new DeployError(`provider is one of: ${PROVIDERS.join(", ")}.`);
  return given as ProviderId | undefined;
}

/** The detected projects a call means: those of a provider and/or a name. */
export function select(
  workspace: string,
  config: Configuration,
  provider: ProviderId | undefined,
  name: string | undefined,
): Project[] {
  const all = detect(workspace, config);
  const wanted = all.filter(
    (p) =>
      (provider === undefined || p.provider === provider) &&
      (name === undefined || p.name.toLowerCase() === name.toLowerCase()),
  );
  if (wanted.length > 0) return wanted;
  throw new DeployError(
    all.length === 0
      ? "No deployment project found: the workspace has no vercel.json, .vercel/project.json, netlify.toml, .netlify/state.json, fly.toml or Pages wrangler.toml, and the settings name none."
      : `No such project. Found: ${all.map((p) => `${p.provider}/${p.name}`).join(", ")}.`,
  );
}

export const messageOf = (d: Deployment, chars: number) => clip(oneLine(d.message), chars);

/** Both tools share one output shape; what a call does not say stays empty. */
const blank = {
  provider: "",
  project: "",
  deployment: "",
  state: "",
  matched: 0,
  truncated: false,
  projects: [],
  text: "",
};
const failed = (type: string, message: string): Json => ({
  ...blank,
  type,
  ok: false,
  summary: clip(message, 500),
  error: clip(message, 300),
});

interface Row {
  provider: string;
  project: string;
  found: string;
  ok: boolean;
  error: string;
  deployments: { state: string; [key: string]: string }[];
}

/** The newest deployments of each matching project (read only). */
export async function status(call: Call, input: Json): Promise<Json> {
  try {
    const args = argumentsOf(input, ["provider", "project", "limit"]);
    const { config } = call.context;
    const limit = whole(args, "limit", 1, 10);
    const context =
      limit === undefined ? call.context : { ...call.context, config: { ...config, limit } };
    const projects = select(call.workspace, config, providerArg(args), str(args, "project", 100));
    const out: Row[] = [];
    let truncated = false;
    for (const project of projects) {
      try {
        const listing = await PROVIDER[project.provider].list(context, project);
        truncated ||= listing.truncated;
        out.push({
          provider: project.provider,
          project: project.name,
          found: project.found,
          ok: true,
          error: "",
          deployments: listing.items.slice(0, 10).map((d) => ({
            id: d.id,
            label: d.label,
            state: d.state,
            target: clip(d.target, 40),
            branch: clip(d.branch, 100),
            commit: d.commit,
            message: messageOf(d, 120),
            url: clip(d.url, 300),
            age: age(d.created, call.now),
          })),
        });
      } catch (error) {
        if (!(error instanceof DeployError)) throw error;
        out.push({
          provider: project.provider,
          project: project.name,
          found: project.found,
          ok: false,
          error: clip(error.message, 300),
          deployments: [],
        });
      }
    }
    const summary = out
      .map(
        (p) =>
          `${p.provider}/${p.project}: ${p.ok ? (p.deployments[0]?.state ?? "no deployments") : "unavailable"}`,
      )
      .join("; ");
    return {
      ...blank,
      type: "deploys",
      ok: out.some((p) => p.ok),
      summary: clip(summary, 500),
      error: out.every((p) => !p.ok) ? clip(out[0]?.error ?? "", 300) : "",
      truncated,
      projects: out as unknown as Json,
    };
  } catch (error) {
    if (error instanceof DeployError) return failed("deploys", error.message);
    throw error;
  }
}

/** The lines that contain `search` (any case), then the last `tail` of them. */
export function tailOf(fetched: Lines, tail: number, search: string | undefined) {
  const needle = search?.toLowerCase();
  const matching =
    needle === undefined || needle === ""
      ? fetched.lines
      : fetched.lines.filter((line) => line.toLowerCase().includes(needle));
  return { lines: matching.slice(-tail), matched: matching.length };
}

/** The deployment a call names (id, label or unique prefix), else the newest. */
export function pickDeployment(
  items: readonly Deployment[],
  given: string | undefined,
): Deployment {
  if (given === undefined || given === "") {
    const newest = items[0];
    if (!newest) throw new DeployError("This project has no deployments.");
    return newest;
  }
  const found =
    items.find((d) => d.id === given || d.label === given) ??
    items.find((d) => d.id.startsWith(given) || d.label.startsWith(given));
  if (found) return found;
  // An older deployment is not in the newest few: the id is passed on as given.
  return {
    id: given,
    label: given.slice(0, 9),
    state: "ready",
    branch: "",
    commit: "",
    message: "",
    url: "",
    created: 0,
    target: "",
    extra: {},
  };
}

/** The build log of one deployment, searchable (read only). */
export async function logs(call: Call, input: Json): Promise<Json> {
  try {
    const args = argumentsOf(input, ["provider", "project", "deployment", "tail", "search"]);
    const { config } = call.context;
    const projects = select(call.workspace, config, providerArg(args), str(args, "project", 100));
    const project = projects[0];
    if (!project || projects.length > 1)
      throw new DeployError(
        `Name the project: ${projects.map((p) => `${p.provider}/${p.name}`).join(", ")} (provider and project).`,
      );
    const provider = PROVIDER[project.provider];
    const asked = str(args, "deployment", 200);
    const items = (await provider.list(call.context, project)).items;
    const target = pickDeployment(items, asked);
    const known = items.includes(target);
    const fetched = await provider.logs(call.context, project, target);
    const { lines, matched } = tailOf(
      fetched,
      whole(args, "tail", 1, 200) ?? config.logLines,
      str(args, "search", 200),
    );
    let body = lines.map((line) => clip(line, 400)).join("\n");
    if (body.length > LOG_CHARS) body = body.slice(-LOG_CHARS);
    return {
      ...blank,
      type: "deploy-logs",
      ok: true,
      summary: clip(
        `${LABEL[project.provider]} ${project.name} ${target.label}${known ? ` (${target.state})` : ""}: ${lines.length} of ${matched} matching lines`,
        500,
      ),
      error: "",
      provider: project.provider,
      project: clip(project.name, 100),
      deployment: clip(target.id, 200),
      state: known ? target.state : "unknown",
      matched,
      truncated: fetched.truncated,
      text: body,
    };
  } catch (error) {
    if (error instanceof DeployError) return failed("deploy-logs", error.message);
    throw error;
  }
}
