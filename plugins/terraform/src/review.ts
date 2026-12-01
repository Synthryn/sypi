import { matches, type Action, type Configuration } from "./config.ts";

/** One attribute whose value differs between the state and the plan. */
export interface Attribute {
  readonly path: string;
  readonly before: string | undefined;
  readonly after: string | undefined;
  /** Changing it forces the resource to be replaced. */
  readonly forcesReplacement: boolean;
}
export interface Change {
  readonly address: string;
  readonly action: Action;
  /** Why Terraform replaces or touches it, when it says. */
  readonly reason: string;
  readonly attributes: readonly Attribute[];
}
export type Counts = Readonly<Record<Action, number>>;
/** A plan read for a person: what changes, and how. */
export interface Review {
  readonly changes: readonly Change[];
  readonly counts: Counts;
  readonly outputs: number;
}

const SENSITIVE = "(sensitive)";
const UNKNOWN = "(known after apply)";
const MASKED = "(hidden)";

interface Cell {
  /** What a person reads. */
  readonly shown: string;
  /** What decides whether two cells differ: sensitive values still count as changes. */
  readonly raw: string;
}

type Json = unknown;
const isObject = (value: Json): value is Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const pathText = (segments: readonly (string | number)[]): string =>
  segments.reduce<string>(
    (text, part) =>
      typeof part === "number" ? `${text}[${part}]` : text === "" ? part : `${text}.${part}`,
    "",
  );

/** The leaves of a value as `path -> cell`, marking sensitive and not yet known ones from the plan's masks. */
function leaves(
  value: Json,
  sensitive: Json,
  unknown: Json,
  segments: (string | number)[],
  out: Map<string, Cell>,
  config: Configuration,
): void {
  const path = pathText(segments);
  if (sensitive === true) {
    out.set(path, { shown: SENSITIVE, raw: JSON.stringify(value ?? null) });
    return;
  }
  if (unknown === true) {
    out.set(path, { shown: UNKNOWN, raw: "\0unknown" });
    return;
  }
  if (isObject(value) || isObject(unknown) || isObject(sensitive)) {
    const keys = new Set([
      ...Object.keys(isObject(value) ? value : {}),
      ...Object.keys(isObject(unknown) ? unknown : {}),
      ...Object.keys(isObject(sensitive) ? sensitive : {}),
    ]);
    for (const key of [...keys].toSorted())
      leaves(
        isObject(value) ? value[key] : undefined,
        isObject(sensitive) ? sensitive[key] : undefined,
        isObject(unknown) ? unknown[key] : undefined,
        [...segments, key],
        out,
        config,
      );
    return;
  }
  if (Array.isArray(value) || Array.isArray(unknown) || Array.isArray(sensitive)) {
    const length = Math.max(
      Array.isArray(value) ? value.length : 0,
      Array.isArray(unknown) ? unknown.length : 0,
      Array.isArray(sensitive) ? sensitive.length : 0,
    );
    for (let at = 0; at < length; at++)
      leaves(
        Array.isArray(value) ? value[at] : undefined,
        Array.isArray(sensitive) ? sensitive[at] : undefined,
        Array.isArray(unknown) ? unknown[at] : undefined,
        [...segments, at],
        out,
        config,
      );
    return;
  }
  // A resource with no state yet (before) or none left (after) is null at the root, not an attribute.
  if (value === undefined || (value === null && segments.length === 0)) return;
  const last = segments.findLast((part) => typeof part === "string") ?? "";
  const text = JSON.stringify(value);
  const clipped =
    text.length > config.valueChars ? `${text.slice(0, config.valueChars - 1)}…` : text;
  out.set(path, {
    shown: matches(config.maskAttributes, last as string) ? MASKED : clipped,
    raw: JSON.stringify(value),
  });
}

const forms = (before: Json, after: Json, config: Configuration, bs: Json, as: Json, au: Json) => {
  const was = new Map<string, Cell>();
  const will = new Map<string, Cell>();
  leaves(before, bs, undefined, [], was, config);
  leaves(after, as, au, [], will, config);
  return { was, will };
};

interface RawChange {
  readonly address?: string | undefined;
  readonly mode?: string | undefined;
  readonly action_reason?: string | undefined;
  readonly change?:
    | {
        readonly actions?: readonly string[] | undefined;
        readonly before?: Json;
        readonly after?: Json;
        readonly after_unknown?: Json;
        readonly before_sensitive?: Json;
        readonly after_sensitive?: Json;
        readonly replace_paths?: readonly (readonly (string | number)[])[] | undefined;
      }
    | undefined;
}

/** The kind of change a list of actions comes to; undefined for nothing to do (and data source reads). */
function actionOf(actions: readonly string[]): Action | undefined {
  const joined = actions.join(",");
  if (joined === "create") return "create";
  if (joined === "update") return "update";
  if (joined === "delete") return "delete";
  if (joined === "delete,create" || joined === "create,delete") return "replace";
  return undefined;
}

const textOf = (value: Json) => (typeof value === "string" ? value : undefined);
/** One `resource_changes` entry with its checked fields; the attribute values stay open for `forms` to walk. */
function rawChange(item: Json): RawChange {
  if (!isObject(item)) return {};
  const change = item["change"];
  const body = isObject(change) ? change : undefined;
  const actions = body?.["actions"];
  const paths = body?.["replace_paths"];
  return {
    address: textOf(item["address"]),
    action_reason: textOf(item["action_reason"]),
    change: body && {
      actions: Array.isArray(actions) ? actions.filter((a) => typeof a === "string") : undefined,
      before: body["before"],
      after: body["after"],
      after_unknown: body["after_unknown"],
      before_sensitive: body["before_sensitive"],
      after_sensitive: body["after_sensitive"],
      replace_paths: Array.isArray(paths)
        ? paths.flatMap((path) =>
            Array.isArray(path)
              ? [path.filter((s) => typeof s === "string" || typeof s === "number")]
              : [],
          )
        : undefined,
    },
  };
}

/** `terraform show -json <plan>` as a review: the resources that change, with their attribute differences. */
export function review(json: string, config: Configuration): Review {
  const plan: unknown = JSON.parse(json);
  const top = isObject(plan) ? plan : {};
  const listed = top["resource_changes"];
  const resources = Array.isArray(listed) ? listed.map(rawChange) : [];
  const outputs = isObject(top["output_changes"]) ? Object.keys(top["output_changes"]).length : 0;
  const changes: Change[] = [];
  const counts: Record<Action, number> = { create: 0, update: 0, delete: 0, replace: 0 };
  for (const item of resources) {
    const change = item.change;
    const action = actionOf(change?.actions ?? []);
    if (!change || !action || typeof item.address !== "string") continue;
    counts[action]++;
    const { was, will } = forms(
      change.before,
      change.after,
      config,
      change.before_sensitive,
      change.after_sensitive,
      change.after_unknown,
    );
    const forcing = new Set((change.replace_paths ?? []).map(pathText));
    const attributes: Attribute[] = [];
    for (const path of [...new Set([...was.keys(), ...will.keys()])].toSorted()) {
      const before = was.get(path);
      const after = will.get(path);
      if (before?.raw === after?.raw) continue;
      // An attribute a new resource does not set, or a removed one's null, is no news.
      if (action === "create" && after?.raw === "null") continue;
      if (action === "delete" && before?.raw === "null") continue;
      attributes.push({
        path,
        before: before?.shown,
        after: after?.shown,
        forcesReplacement: forcing.has(path),
      });
    }
    changes.push({
      address: item.address,
      action,
      reason: (item.action_reason ?? "").replaceAll("_", " "),
      attributes,
    });
  }
  return { changes, counts, outputs: outputs };
}

export const total = (counts: Counts): number =>
  counts.create + counts.update + counts.delete + counts.replace;

const SIGN: Readonly<Record<Action, string>> = {
  create: "+",
  update: "~",
  delete: "-",
  replace: "±",
};

/** One attribute as a line: `path: before -> after`, or the single value of a create or delete. */
function attributeLine(change: Change, attribute: Attribute): string {
  const { path, before, after } = attribute;
  const mark = attribute.forcesReplacement ? "  # forces replacement" : "";
  if (before === undefined) return `${path}: ${after ?? ""}${mark}`;
  if (after === undefined) return `${path}: ${before}${mark}`;
  return change.action === "replace" || change.action === "update"
    ? `${path}: ${before} -> ${after}${mark}`
    : `${path}: ${before}${mark}`;
}

/** The plan as text for the model: each changed resource with its attribute lines. */
export function reviewText(found: Review, config: Configuration, limit = Infinity): string {
  const lines: string[] = [];
  for (const change of found.changes.slice(0, limit)) {
    lines.push(
      `${SIGN[change.action]} ${change.address} (${config.actionLabels[change.action]}${change.reason === "" ? "" : `, ${change.reason}`})`,
    );
    for (const attribute of change.attributes.slice(0, config.attributeLimit))
      lines.push(`    ${attributeLine(change, attribute)}`);
    if (change.attributes.length > config.attributeLimit)
      lines.push(`    … ${change.attributes.length - config.attributeLimit} more attributes`);
  }
  if (found.changes.length > limit) lines.push(`… ${found.changes.length - limit} more resources`);
  return lines.join("\n");
}

/** One resource's attribute lines as bare `-`/`+` lines for the panel's diff node (headed by its address). */
export function diffText(change: Change, lines: number): string {
  const body: string[] = [];
  for (const { path, before, after } of change.attributes.slice(0, lines)) {
    if (before !== undefined) body.push(`-${path} = ${before}`);
    if (after !== undefined) body.push(`+${path} = ${after}`);
  }
  if (change.attributes.length > lines) body.push(` … ${change.attributes.length - lines} more`);
  return body.join("\n");
}

const ASSIGNMENT = /^(\s*)([A-Za-z0-9_.-]+)(\s+=\s+)(.+)$/u;

/** Hides the value of every `name = value` line whose name the settings mask (state show's text). */
export function maskLines(text: string, config: Configuration): string {
  if (config.maskAttributes === "") return text;
  return text
    .split("\n")
    .map((line) => {
      const parts = ASSIGNMENT.exec(line);
      return parts && matches(config.maskAttributes, parts[2] ?? "")
        ? `${parts[1]}${parts[2]}${parts[3]}${MASKED}`
        : line;
    })
    .join("\n");
}
