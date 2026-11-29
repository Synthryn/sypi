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

const GRAPHQL = "https://api.fly.io/graphql";
const LOGS = "https://api.fly.io/api/v1/apps";
const QUERY =
  "query($app: String!, $first: Int!) { app(name: $app) { hostname releases: releases(first: $first) { nodes { id version status inProgress description reason createdAt imageRef } } } }";

const stateOf = (status: string, active: boolean): State => {
  if (active) return "building";
  if (/fail|error/iu.test(status)) return "error";
  if (/cancel|abort/iu.test(status)) return "canceled";
  if (/pend|queue/iu.test(status)) return "queued";
  if (/run|progress|deploy/iu.test(status)) return "building";
  return "ready";
};

export const fly: Provider = {
  // Fly has no API to move a release: both run `fly deploy --image` of the chosen release.
  actions: ["rollback", "redeploy"],

  async list({ net, config }, project) {
    const reply = await net.send("POST", GRAPHQL, {
      query: QUERY,
      variables: { app: project.name, first: config.limit },
    });
    const app = record(record(record(reply.json)["data"])["app"]);
    if (Object.keys(app).length === 0)
      throw new DeployError(`Fly has no app “${project.name}” for this token.`);
    const host = text(app["hostname"]);
    const items = settled(list(record(app["releases"])["nodes"]), reply.truncated).flatMap(
      (raw): Deployment[] => {
        const r = record(raw);
        const id = text(r["id"]);
        if (id === "") return [];
        return [
          {
            id,
            label: `v${text(r["version"])}`,
            state: stateOf(text(r["status"]), r["inProgress"] === true),
            branch: "",
            commit: "",
            message: text(r["description"]) || text(r["reason"]),
            url: host === "" ? "" : `https://${host}`,
            created: when(r["createdAt"]),
            target: "production",
            extra: { image: text(r["imageRef"]) },
          },
        ];
      },
    );
    return { items, truncated: reply.truncated };
  },

  // Fly logs belong to the app, not to a release: the newest lines of every machine.
  async logs({ net, config }, project) {
    const reply = await net.send("GET", `${LOGS}/${encodeURIComponent(project.name)}/logs`);
    const lines = settled(list(record(reply.json)["data"]), reply.truncated)
      .map((row) => record(record(row)["attributes"]))
      .map((a) =>
        plain(
          `${text(a["timestamp"]).slice(11, 19)} ${text(a["region"])} ${text(a["message"])}`.trim(),
        ),
      )
      .filter((line) => line !== "");
    return { lines: lines.slice(-config.logLines), truncated: reply.truncated };
  },

  async act({ cli }, project, action, d) {
    const image = d.extra["image"] ?? "";
    if (image === "") throw new DeployError(`Release ${d.label} has no image to deploy.`);
    await cli(["deploy", "--app", project.name, "--image", image, "--yes"]);
    return action === "rollback"
      ? `Fly deployed the image of ${d.label} (rollback).`
      : `Fly redeployed the image of ${d.label}.`;
  },
};
