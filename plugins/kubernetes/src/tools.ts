import { plural } from "@synthryn/sypi/sdk/host";
import {
  argumentsOf,
  flag,
  MAX_ROWS,
  NAME,
  NAME_HINT,
  required,
  tableCard,
  text,
  textCard,
  whole,
  type Args,
  type Card,
} from "./card.ts";
import { isProtected, KubeError, NAMESPACE, type Configuration } from "./config.ts";
import { kubectl, resolve, scope, type Target, type Wanted } from "./kubectl.ts";
import { CLUSTER_WIDE, KINDS, table, top, type Kind } from "./tables.ts";

export interface Call {
  readonly config: Configuration;
  readonly workspace: string;
  readonly signal: AbortSignal | undefined;
  readonly now: () => number;
  /** Asks the user a yes/no question; false when it cannot be asked. */
  readonly confirm: (title: string, message: string) => Promise<boolean>;
  /** Digests k8s.diff returned since the plugin started; k8s.apply takes no other. */
  readonly diffed: Map<string, number>;
}

export const TARGET_KEYS = ["context", "namespace"];
const CONTEXT_HINT = "a context name";
const SELECTOR = /^[A-Za-z0-9_.,=!()/ -]{1,300}$/u;

export function wanted(args: Args): Wanted {
  return {
    context: text(args, "context", /^.{1,253}$/u, CONTEXT_HINT),
    namespace: text(args, "namespace", NAMESPACE, "a namespace name"),
  };
}

export const targetFacts = (target: Target) => [
  { key: "context", value: target.protected ? `${target.context} (protected)` : target.context },
  ...(target.namespace === undefined ? [] : [{ key: "namespace", value: target.namespace }]),
];

export interface Known {
  readonly current: string;
  readonly contexts: { name: string; cluster: string; namespace: string }[];
}

const member = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
const textOrUndefined = (value: unknown) => (typeof value === "string" ? value : undefined);

/** `current` is the pinned context when the settings name one. */
export async function readContexts(
  config: Configuration,
  signal: AbortSignal | undefined,
): Promise<Known> {
  const ran = await kubectl(config, ["config", "view", "--output=json"], { signal });
  const view: unknown = JSON.parse(ran.stdout || "{}");
  const listed = member(view, "contexts");
  return {
    current: config.context || textOrUndefined(member(view, "current-context")) || "",
    contexts: (Array.isArray(listed) ? listed : []).flatMap((entry: unknown) => {
      const name = textOrUndefined(member(entry, "name"));
      const detail = member(entry, "context");
      return name === undefined
        ? []
        : [
            {
              name,
              cluster: textOrUndefined(member(detail, "cluster")) ?? "",
              namespace: textOrUndefined(member(detail, "namespace")) ?? "default",
            },
          ];
    }),
  };
}

export async function contexts(call: Call, input: unknown): Promise<Card> {
  argumentsOf(input, []);
  const { config } = call;
  const known = await readContexts(config, call.signal);
  return tableCard(
    "contexts",
    "context",
    {
      columns: ["", "Context", "Cluster", "Namespace", "Guard"],
      rows: known.contexts.map((entry) => [
        entry.name === known.current ? "*" : "",
        entry.name,
        entry.cluster,
        entry.namespace,
        isProtected(config, entry.name) ? "protected" : "",
      ]),
    },
    config,
    MAX_ROWS,
    [
      { key: "current", value: known.current || "none" },
      ...(config.context === "" ? [] : [{ key: "pinned", value: config.context }]),
      ...(config.namespace === "" ? [] : [{ key: "pinned namespace", value: config.namespace }]),
    ],
  );
}

export async function list(
  call: Call,
  kind: Kind,
  target: Target,
  options: { all: boolean; selector: string | undefined; name: string | undefined; limit: number },
): Promise<Card> {
  const wide = CLUSTER_WIDE.includes(kind);
  const ran = await kubectl(
    call.config,
    [
      "get",
      kind,
      ...(options.name === undefined ? [] : [options.name]),
      ...(wide ? [`--context=${target.context}`] : scope(target, options.all)),
      ...(options.selector === undefined ? [] : [`--selector=${options.selector}`]),
      "--output=json",
    ],
    { signal: call.signal },
  );
  const grid = table(kind, JSON.parse(ran.stdout || "{}"), call.now(), options.all && !wide);
  return tableCard(kind, kind.replace(/s$/u, ""), grid, call.config, options.limit, [
    ...targetFacts(target),
    ...(options.all && !wide ? [{ key: "namespaces", value: "all" }] : []),
  ]);
}

export async function namespaces(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, ["context", "limit"]);
  const target = await resolve(call.config, wanted(args), call.signal);
  return list(call, "namespaces", target, {
    all: false,
    selector: undefined,
    name: undefined,
    limit: whole(args, "limit", 1, MAX_ROWS) ?? call.config.rows,
  });
}

export async function get(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, [
    ...TARGET_KEYS,
    "kind",
    "name",
    "selector",
    "allNamespaces",
    "limit",
  ]);
  const kind = args["kind"];
  if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind))
    throw new KubeError(`kind is one of ${KINDS.join(", ")}`);
  const all = flag(args, "allNamespaces");
  if (all && args["namespace"] !== undefined)
    throw new KubeError("Pass namespace or allNamespaces, not both.");
  const target = await resolve(call.config, wanted(args), call.signal);
  return list(call, kind as Kind, target, {
    all,
    selector: text(args, "selector", SELECTOR, "a label selector such as app=web"),
    name: text(args, "name", NAME, NAME_HINT),
    limit: whole(args, "limit", 1, MAX_ROWS) ?? call.config.rows,
  });
}

export async function describe(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, [...TARGET_KEYS, "kind", "name"]);
  const kind = required(
    args,
    "kind",
    /^[a-z][a-z0-9.]{0,62}$/u,
    "a resource kind such as pods or deployments",
  );
  const name = text(args, "name", NAME, NAME_HINT);
  const target = await resolve(call.config, wanted(args), call.signal);
  const ran = await kubectl(
    call.config,
    ["describe", kind, ...(name === undefined ? [] : [name]), ...scope(target)],
    { signal: call.signal },
  );
  return textCard(
    "describe",
    `${kind}${name === undefined ? "" : `/${name}`}`,
    ran.stdout,
    call.config,
    targetFacts(target),
  );
}

export async function logs(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, [
    ...TARGET_KEYS,
    "pod",
    "container",
    "previous",
    "since",
    "tail",
  ]);
  const pod = required(args, "pod", NAME, "a pod name");
  const container = text(args, "container", NAME, "a container name");
  const since = text(args, "since", /^\d{1,5}[smh]$/u, "a duration such as 30s, 15m or 2h");
  const tail = whole(args, "tail", 1, 5000) ?? call.config.logLines;
  const previous = flag(args, "previous");
  const target = await resolve(call.config, wanted(args), call.signal);
  const ran = await kubectl(
    call.config,
    [
      "logs",
      pod,
      ...scope(target),
      ...(container === undefined ? [] : [`--container=${container}`]),
      ...(previous ? ["--previous"] : []),
      ...(since === undefined ? [] : [`--since=${since}`]),
      `--tail=${tail}`,
    ],
    { signal: call.signal },
  );
  const lines = ran.stdout.split("\n").filter((line) => line !== "").length;
  return textCard(
    "logs",
    `${plural(lines, "log line")} from ${pod}${previous ? " (previous container)" : ""}`,
    ran.stdout,
    call.config,
    [
      ...targetFacts(target),
      ...(container === undefined ? [] : [{ key: "container", value: container }]),
    ],
    true,
  );
}

export async function topCall(call: Call, input: unknown): Promise<Card> {
  const args = argumentsOf(input, [...TARGET_KEYS, "kind", "selector", "allNamespaces", "limit"]);
  const kind = args["kind"] ?? "pods";
  if (kind !== "pods" && kind !== "nodes") throw new KubeError("kind is pods or nodes");
  const all = flag(args, "allNamespaces") && kind === "pods";
  const selector = text(args, "selector", SELECTOR, "a label selector such as app=web");
  const target = await resolve(call.config, wanted(args), call.signal);
  const ran = await kubectl(
    call.config,
    [
      "top",
      kind,
      ...(kind === "nodes" ? [`--context=${target.context}`] : scope(target, all)),
      ...(selector === undefined ? [] : [`--selector=${selector}`]),
      "--no-headers",
    ],
    { signal: call.signal },
  );
  return tableCard(
    "top",
    kind === "pods" ? "pod" : "node",
    top(ran.stdout, kind === "nodes", all),
    call.config,
    whole(args, "limit", 1, MAX_ROWS) ?? call.config.rows,
    targetFacts(target),
  );
}
