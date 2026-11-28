import { PlaneError, type Plane } from "./api.ts";
import type { Configuration } from "./config.ts";
import { toHtml } from "./models.ts";
import { clip, itemUrl, names, projectOf, str, type Args } from "./tools.ts";

/** A change the user must approve before anything is sent. */
export interface Staged {
  readonly action: string;
  readonly target: string;
  readonly preview: string;
  readonly method: "POST" | "PATCH";
  readonly url: string;
  readonly payload: Record<string, unknown>;
  /** What the server's answer says happened, in words. */
  readonly after: (body: Record<string, unknown>) => string;
}
export const WRITES = [
  "plane.item.create",
  "plane.item.update",
  "plane.item.comment",
  "plane.state.create",
  "plane.state.update",
];

const line = (label: string, value: string) => `${label}: ${value}`;
const who = (list: readonly { name: string; email: string }[]) =>
  list.map((entry) => entry.name || entry.email).join(", ") || "none";

async function createItem(api: Plane, config: Configuration, args: Args): Promise<Staged> {
  const project = await projectOf(api, config, args);
  const title = str(args, "title") ?? "";
  if (title.trim() === "") throw new PlaneError("title is required");
  const payload: Record<string, unknown> = { name: title };
  const preview = [title];
  const description = str(args, "description");
  if (description) {
    payload["description_html"] = toHtml(description);
    preview.push("", description);
  }
  const state = str(args, "state");
  if (state) {
    const found = await api.resolveState(project.id, state);
    payload["state"] = found.id;
    preview.push("", line("State", found.name));
  }
  const priority = str(args, "priority");
  if (priority) {
    payload["priority"] = priority;
    preview.push(line("Priority", priority));
  }
  const assignees = names(args, "assignees");
  if (assignees?.length) {
    const found = await api.resolveAssignees(project.id, assignees);
    payload["assignees"] = found.map((entry) => entry.id);
    preview.push(line("Assignees", who(found)));
  }
  const labels = names(args, "labels");
  if (labels?.length) {
    const found = await api.resolveLabels(project.id, labels);
    payload["labels"] = found.map((entry) => entry.id);
    preview.push(line("Labels", found.map((entry) => entry.name).join(", ")));
  }
  return {
    action: "Create work item",
    target: `${project.identifier} · ${project.name}`,
    preview: preview.join("\n"),
    method: "POST",
    url: api.projectUrl(project.id, "/work-items/"),
    payload,
    after: (body) => {
      const sequence = Number(body["sequence_id"]);
      return Number.isSafeInteger(sequence)
        ? `created ${project.identifier}-${sequence}`
        : "created";
    },
  };
}

async function updateItem(api: Plane, config: Configuration, args: Args): Promise<Staged> {
  const identifier = (str(args, "identifier") ?? "").toUpperCase();
  const item = await api.complete((await api.itemByIdentifier(identifier)).item);
  const payload: Record<string, unknown> = {};
  const preview: string[] = [];
  const title = str(args, "title");
  if (title !== undefined && title !== item.title) {
    payload["name"] = title;
    preview.push(line("Title", `${clip(item.title, 80)} → ${clip(title, 80)}`));
  }
  const description = str(args, "description");
  if (description !== undefined) {
    payload["description_html"] = toHtml(description);
    preview.push("Description replaced:", clip(description, 600));
  }
  const state = str(args, "state");
  if (state) {
    const found = await api.resolveState(item.project, state);
    if (found.id !== item.state.id) {
      payload["state"] = found.id;
      preview.push(line("State", `${item.state.name || "?"} → ${found.name}`));
    }
  }
  const priority = str(args, "priority");
  if (priority && priority !== item.priority) {
    payload["priority"] = priority;
    preview.push(line("Priority", `${item.priority} → ${priority}`));
  }
  const assignees = names(args, "assignees");
  if (assignees) {
    const found = await api.resolveAssignees(item.project, assignees);
    payload["assignees"] = found.map((entry) => entry.id);
    preview.push(line("Assignees", `${who(item.assignees)} → ${who(found)}`));
  }
  const labels = names(args, "labels");
  if (labels) {
    const found = await api.resolveLabels(item.project, labels);
    payload["labels"] = found.map((entry) => entry.id);
    preview.push(
      line(
        "Labels",
        `${item.labels.map((l) => l.name).join(", ") || "none"} → ${found.map((l) => l.name).join(", ") || "none"}`,
      ),
    );
  }
  if (preview.length === 0)
    throw new PlaneError(`${identifier} already looks like that; nothing to change.`);
  return {
    action: `Update ${identifier}`,
    target: `${identifier} · ${clip(item.title, 100)}`,
    preview: preview.join("\n"),
    method: "PATCH",
    url: api.projectUrl(item.project, `/work-items/${encodeURIComponent(item.id)}/`),
    payload,
    after: () => `updated ${identifier}`,
  };
}

async function commentOn(api: Plane, config: Configuration, args: Args): Promise<Staged> {
  const identifier = (str(args, "identifier") ?? "").toUpperCase();
  const body = str(args, "body") ?? "";
  if (body.trim() === "") throw new PlaneError("body is required");
  const { item } = await api.itemByIdentifier(identifier);
  return {
    action: `Comment on ${identifier}`,
    target: `${identifier} · ${clip(item.title, 100)} (${itemUrl(config, identifier)})`,
    preview: body,
    method: "POST",
    url: api.projectUrl(item.project, `/work-items/${encodeURIComponent(item.id)}/comments/`),
    payload: { comment_html: toHtml(body) },
    after: () => `commented on ${identifier}`,
  };
}

async function createState(api: Plane, config: Configuration, args: Args): Promise<Staged> {
  const project = await projectOf(api, config, args);
  const name = str(args, "name") ?? "";
  const group = str(args, "group") ?? "";
  if (name.trim() === "" || group === "") throw new PlaneError("name and group are required");
  const color =
    str(args, "color") ?? config.stateColors[group as keyof Configuration["stateColors"]];
  const description = str(args, "description");
  return {
    action: "Create state",
    target: `${project.identifier} · ${project.name}`,
    preview: [
      name,
      line("Group", group),
      line("Colour", color ?? ""),
      ...(description ? [description] : []),
    ].join("\n"),
    method: "POST",
    url: api.projectUrl(project.id, "/states/"),
    payload: { name, group, color, ...(description ? { description } : {}) },
    after: () => `created state ${name}`,
  };
}

async function updateState(api: Plane, config: Configuration, args: Args): Promise<Staged> {
  const project = await projectOf(api, config, args);
  const current = await api.resolveState(project.id, str(args, "state") ?? "");
  const payload: Record<string, unknown> = {};
  const preview: string[] = [];
  for (const [key, label, before] of [
    ["name", "Name", current.name],
    ["group", "Group", current.group],
    ["color", "Colour", current.color],
  ] as const) {
    const next = str(args, key);
    if (next !== undefined && next !== before) {
      payload[key] = next;
      preview.push(line(label, `${before || "?"} → ${next}`));
    }
  }
  const description = str(args, "description");
  if (description !== undefined) {
    payload["description"] = description;
    preview.push(line("Description", clip(description, 200)));
  }
  if (preview.length === 0)
    throw new PlaneError(`State ${current.name} already looks like that; nothing to change.`);
  return {
    action: `Update state ${current.name}`,
    target: `${project.identifier} · ${project.name}`,
    preview: preview.join("\n"),
    method: "PATCH",
    url: api.projectUrl(project.id, `/states/${encodeURIComponent(current.id)}/`),
    payload,
    after: () => `updated state ${current.name}`,
  };
}

export function describeWrite(
  tool: string,
  args: Args,
  api: Plane,
  config: Configuration,
): Promise<Staged> {
  switch (tool) {
    case "plane.item.create":
      return createItem(api, config, args);
    case "plane.item.update":
      return updateItem(api, config, args);
    case "plane.item.comment":
      return commentOn(api, config, args);
    case "plane.state.create":
      return createState(api, config, args);
    case "plane.state.update":
      return updateState(api, config, args);
    default:
      throw new PlaneError(`Unknown tool ${tool}`);
  }
}
