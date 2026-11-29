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

const API = "https://api.vercel.com";
const STATE: Readonly<Record<string, State>> = {
  READY: "ready",
  ERROR: "error",
  BUILDING: "building",
  INITIALIZING: "building",
  QUEUED: "queued",
  CANCELED: "canceled",
  DELETED: "canceled",
};
const enc = encodeURIComponent;
const teamQuery = (team: string) => (team === "" ? "" : `&teamId=${enc(team)}`);

function deployment(raw: unknown): Deployment | undefined {
  const d = record(raw);
  const meta = record(d["meta"]);
  const id = text(d["uid"]) || text(d["id"]);
  if (id === "") return undefined;
  const sha =
    text(meta["githubCommitSha"]) ||
    text(meta["gitlabCommitSha"]) ||
    text(meta["bitbucketCommitSha"]);
  const url = text(d["url"]);
  return {
    id,
    label: id.replace(/^dpl_/u, "").slice(0, 9),
    state: STATE[text(d["readyState"]) || text(d["state"])] ?? "building",
    branch:
      text(meta["githubCommitRef"]) ||
      text(meta["gitlabCommitRef"]) ||
      text(meta["bitbucketCommitRef"]),
    commit: sha.slice(0, 7),
    message:
      text(meta["githubCommitMessage"]) ||
      text(meta["gitlabCommitMessage"]) ||
      text(meta["bitbucketCommitMessage"]),
    url: url === "" ? "" : `https://${url}`,
    created: when(d["created"] ?? d["createdAt"]),
    target: text(d["target"]) || "preview",
    extra: { projectId: text(d["projectId"]) },
  };
}

const projectOf = (id: string, d: Deployment) => {
  const found = id || d.extra["projectId"];
  if (!found)
    throw new DeployError(
      "Vercel did not report this deployment's project id; list the deployments again.",
    );
  return found;
};

export const vercel: Provider = {
  actions: ["promote", "rollback", "redeploy"],

  async list({ net, config }, project) {
    const which = project.id === "" ? `app=${enc(project.name)}` : `projectId=${enc(project.id)}`;
    const reply = await net.send(
      "GET",
      `${API}/v6/deployments?limit=${config.limit}&${which}${teamQuery(project.team)}`,
    );
    const items = settled(list(record(reply.json)["deployments"]), reply.truncated).flatMap(
      (raw) => deployment(raw) ?? [],
    );
    return { items, truncated: reply.truncated };
  },

  async logs({ net, config }, project, d) {
    const reply = await net.send(
      "GET",
      `${API}/v3/deployments/${enc(d.id)}/events?direction=backward&limit=${Math.min(config.logLines, 50)}&builds=1${teamQuery(project.team)}`,
    );
    // Newest first on the wire.
    const events = Array.isArray(reply.json) ? reply.json : list(record(reply.json)["events"]);
    const lines = settled(events, reply.truncated)
      .map((raw) => record(raw))
      .map((event) => plain(text(event["text"]) || text(record(event["payload"])["text"])))
      .filter((line) => line.trim() !== "")
      .toReversed();
    return { lines, truncated: reply.truncated };
  },

  async act({ net }, project, action, d) {
    const team = teamQuery(project.team).replace("&", "?");
    if (action === "redeploy") {
      await net.send("POST", `${API}/v13/deployments?forceNew=1${teamQuery(project.team)}`, {
        name: project.name,
        deploymentId: d.id,
        ...(d.target === "production" ? { target: "production" } : {}),
      });
      return `Vercel started a new build of ${d.label}.`;
    }
    const at = projectOf(project.id, d);
    const path =
      action === "promote"
        ? `/v10/projects/${enc(at)}/promote/${enc(d.id)}`
        : `/v9/projects/${enc(at)}/rollback/${enc(d.id)}`;
    await net.send("POST", `${API}${path}${team}`);
    return `Vercel accepted ${action} of ${d.label} to production.`;
  },
};
