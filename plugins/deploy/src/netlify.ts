import type { Provider } from "./providers.ts";
import {
  DeployError,
  list,
  plain,
  record,
  settled,
  text,
  when,
  type Deployment,
  type State,
} from "./models.ts";

const API = "https://api.netlify.com/api/v1";
const STATE: Readonly<Record<string, State>> = {
  ready: "ready",
  error: "error",
  rejected: "error",
  enqueued: "queued",
  new: "queued",
  pending_review: "queued",
  cancelled: "canceled",
  canceled: "canceled",
  skipped: "canceled",
};
const enc = encodeURIComponent;

function deployment(raw: unknown): Deployment | undefined {
  const d = record(raw);
  const id = text(d["id"]);
  if (id === "") return undefined;
  const context = text(d["context"]);
  const url = text(d["deploy_ssl_url"]) || text(d["ssl_url"]) || text(d["url"]);
  return {
    id,
    label: id.slice(0, 9),
    state: STATE[text(d["state"])] ?? "building",
    branch: text(d["branch"]),
    commit: text(d["commit_ref"]).slice(0, 7),
    message: text(d["title"]) || text(d["error_message"]),
    url,
    created: when(d["created_at"]),
    target: context === "" || context === "production" ? "production" : context,
    extra: {},
  };
}

const site = (id: string): string => {
  if (id === "")
    throw new DeployError(
      "The Netlify site id is unknown: run `netlify link` in the workspace (writes .netlify/state.json) or name the site id under projects in the package settings.",
    );
  return enc(id);
};

export const netlify: Provider = {
  // Publishing an older deploy is how Netlify rolls back, so one action covers both.
  actions: ["promote", "redeploy"],

  async list({ net, config }, project) {
    const reply = await net.send(
      "GET",
      `${API}/sites/${site(project.id)}/deploys?per_page=${config.limit}`,
    );
    return {
      items: settled(list(reply.json), reply.truncated).flatMap((raw) => deployment(raw) ?? []),
      truncated: reply.truncated,
    };
  },

  async logs({ net, config }, _project, d) {
    const reply = await net.send("GET", `${API}/deploys/${enc(d.id)}/log`);
    const rows = Array.isArray(reply.json) ? settled(reply.json, reply.truncated) : undefined;
    const lines = (
      rows === undefined
        ? reply.text.split("\n")
        : rows.map((row) => (typeof row === "string" ? row : text(record(row)["message"])))
    )
      .map(plain)
      .filter((line) => line.trim() !== "");
    return { lines: lines.slice(-config.logLines), truncated: reply.truncated };
  },

  async act({ net }, project, action, d) {
    if (action === "redeploy") {
      await net.send("POST", `${API}/sites/${site(project.id)}/builds`, {});
      return "Netlify queued a new build of the site.";
    }
    await net.send("POST", `${API}/sites/${site(project.id)}/deploys/${enc(d.id)}/restore`);
    return `Netlify published deploy ${d.label}.`;
  },
};
