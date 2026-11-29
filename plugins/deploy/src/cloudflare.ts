import type { Context, Provider } from "./providers.ts";
import {
  DeployError,
  list,
  record,
  settled,
  text,
  when,
  type Deployment,
  type Project,
  type State,
} from "./models.ts";

const API = "https://api.cloudflare.com/client/v4";
const STATE: Readonly<Record<string, State>> = {
  success: "ready",
  failure: "error",
  active: "building",
  idle: "queued",
  canceled: "canceled",
  skipped: "canceled",
};
const enc = encodeURIComponent;

function deployment(raw: unknown): Deployment | undefined {
  const d = record(raw);
  const id = text(d["id"]);
  if (id === "") return undefined;
  const meta = record(record(d["deployment_trigger"])["metadata"]);
  return {
    id,
    label: text(d["short_id"]) || id.slice(0, 8),
    state: STATE[text(record(d["latest_stage"])["status"])] ?? "building",
    branch: text(meta["branch"]),
    commit: text(meta["commit_hash"]).slice(0, 7),
    message: text(meta["commit_message"]),
    url: text(d["url"]),
    created: when(d["created_on"]),
    target: text(d["environment"]) || "preview",
    extra: {},
  };
}

/** The account: the settings', the project's, or the single one the token sees. */
async function account({ net, config }: Context, project: Project): Promise<string> {
  const given = project.team || config.cloudflareAccount;
  if (given !== "") return enc(given);
  const accounts = list(
    record((await net.send("GET", `${API}/accounts?per_page=5`)).json)["result"],
  );
  if (accounts.length !== 1)
    throw new DeployError(
      accounts.length === 0
        ? "The Cloudflare token sees no account."
        : "The Cloudflare token sees several accounts: set cloudflareAccount in the package settings.",
    );
  return enc(text(record(accounts[0])["id"]));
}
const base = async (context: Context, project: Project) =>
  `${API}/accounts/${await account(context, project)}/pages/projects/${enc(project.name)}/deployments`;

export const cloudflare: Provider = {
  actions: ["rollback", "redeploy"],

  async list(context, project) {
    const reply = await context.net.send(
      "GET",
      `${await base(context, project)}?per_page=${context.config.limit}`,
    );
    const items = settled(list(record(reply.json)["result"]), reply.truncated).flatMap(
      (raw) => deployment(raw) ?? [],
    );
    return { items, truncated: reply.truncated };
  },

  async logs(context, project, d) {
    const reply = await context.net.send(
      "GET",
      `${await base(context, project)}/${enc(d.id)}/history/logs?size=${Math.min(context.config.logLines, 60)}`,
    );
    const data = settled(list(record(record(reply.json)["result"])["data"]), reply.truncated);
    const lines = data
      .map((row) => record(row))
      .map((row) => `${text(row["ts"]).slice(11, 19)} ${text(row["line"])}`.trim())
      .filter((line) => line !== "");
    return { lines: lines.slice(-context.config.logLines), truncated: reply.truncated };
  },

  async act(context, project, action, d) {
    const verb = action === "rollback" ? "rollback" : "retry";
    await context.net.send("POST", `${await base(context, project)}/${enc(d.id)}/${verb}`);
    return action === "rollback"
      ? `Cloudflare rolled production back to ${d.label}.`
      : `Cloudflare retried the deployment ${d.label}.`;
  },
};
