import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import { everything, type Drawn, type Node } from "../src/nodes.ts";
import { Publisher } from "../src/publish.ts";
import { fakeForgejo, type FakeForgejo, type Route } from "./server.ts";

export const scope = {
  runtimeId: "rt",
  historyId: "h",
  sessionId: "s",
  profileId: "p",
  runId: "run-1",
  operationId: "op-1",
  generation: "g1",
  configRevision: "c1",
};

export const READ = { destinationId: "forgejo-read", destinationRevision: "r1" };
interface Granted {
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly prefix: boolean;
}

/** The package settings a user would save, for a fake server at `origin`; `extra` overrides fields. */
export function settingsFor(origin: string, extra: Record<string, unknown> = {}) {
  const api = `${origin}/api/v1`;
  return {
    baseUrl: api,
    read: READ,
    writes: [
      {
        destinationId: "post-comment-9",
        destinationRevision: "r1",
        url: `${api}/repos/acme/app/issues/9/comments`,
      },
      {
        destinationId: "post-comment-7",
        destinationRevision: "r1",
        url: `${api}/repos/acme/app/issues/7/comments`,
      },
      { destinationId: "post-pr", destinationRevision: "r1", url: `${api}/repos/acme/app/pulls` },
      {
        destinationId: "post-issue",
        destinationRevision: "r1",
        url: `${api}/repos/acme/app/issues`,
      },
      {
        destinationId: "post-more",
        destinationRevision: "r1",
        url: `${api}/repos/acme/app/`,
        urlPrefix: true,
      },
    ],
    ...extra,
  };
}

export interface Published {
  readonly viewId: string;
  readonly root: Node;
  readonly required: string[];
  /** The plain text the session history keeps of the view. */
  readonly fallback: string;
}
export interface Options {
  routes?: Record<string, Route>;
  /** Package settings; null leaves the package unconfigured. */
  settings?: (origin: string) => Record<string, unknown> | null;
  git?: { config?: string; head?: string; refs?: Record<string, string>; packed?: string };
  drawn?: Partial<Drawn>;
}

export const flat = (node: Node): Node[] => [
  node,
  ...(node.kind === "group" ? node.children.flatMap(flat) : []),
];

/** A host that executes the plugin's requests against a real loopback fake Forgejo and records what it published. */
export async function createHarness(options: Options = {}) {
  const server: FakeForgejo = await fakeForgejo(options.routes ?? {});
  const published: Published[] = [];
  const effects: { kind: string }[] = [];
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-forgejo-")));
  if (options.git) {
    const dot = join(workspace, ".git");
    mkdirSync(join(dot, "refs", "heads"), { recursive: true });
    writeFileSync(join(dot, "config"), options.git.config ?? "");
    writeFileSync(join(dot, "HEAD"), options.git.head ?? "ref: refs/heads/main\n");
    for (const [ref, sha] of Object.entries(options.git.refs ?? {})) {
      mkdirSync(dirname(join(dot, ref)), { recursive: true });
      writeFileSync(join(dot, ref), `${sha}\n`);
    }
    if (options.git.packed) writeFileSync(join(dot, "packed-refs"), options.git.packed);
  }
  let revisions = 0;
  let settings: Record<string, unknown> | null =
    options.settings === undefined ? settingsFor(server.origin) : options.settings(server.origin);
  let revision = "c0";
  const pending = new Map<string, Record<string, unknown>>();
  let serial = 0;
  /** What the user created under Network destinations: a request must match one of these. */
  const granted = (id: string): Granted | undefined => {
    const config = settings as {
      read?: { destinationId: string };
      writes?: { destinationId: string; url: string; urlPrefix?: boolean }[];
    } | null;
    if (!config) return undefined;
    if (config.read?.destinationId === id)
      return { method: "GET", url: `${String(settings?.["baseUrl"])}/`, prefix: true };
    const write = config.writes?.find((entry) => entry.destinationId === id);
    return write && { method: "POST", url: write.url, prefix: write.urlPrefix === true };
  };
  const host = async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { ...params, configRevision: revision, configuration: settings };
    if (method === "host.effect.admit") {
      const actionId = `a${++serial}`;
      pending.set(actionId, params["effect"] as Record<string, unknown>);
      return { actionId, actionRevision: "ar", remainingMs: 5000 };
    }
    if (method !== "host.effect.execute") throw new Error(`unexpected ${method}`);
    const effect = pending.get(String(params["actionId"])) ?? {};
    effects.push({ kind: String(effect["kind"]) });
    if (effect["kind"] === "presentation.publish") {
      const { view } = effect["delivery"] as {
        view: {
          root: Node;
          requiredInteractions: string[];
          fallback: { text: string };
          scope: { viewId: string };
        };
      };
      published.push({
        viewId: view.scope.viewId,
        root: view.root,
        required: view.requiredInteractions,
        fallback: view.fallback.text,
      });
      return { status: "completed", value: { revision: `rev-${published.length}` } };
    }
    const url = String(effect["url"]);
    const grant = granted(String(effect["destinationId"]));
    const allowed =
      grant !== undefined &&
      grant.method === effect["method"] &&
      (grant.prefix ? url.startsWith(grant.url) : url === grant.url);
    if (!allowed) return { status: "failed", reason: "destination does not match" };
    const response = await fetch(url, {
      method: String(effect["method"]),
      headers: effect["headers"] as Record<string, string>,
      ...(effect["method"] === "GET" ? {} : { body: String(effect["body"]) }),
    });
    return {
      status: "completed",
      value: { statusCode: response.status, body: await response.text(), truncated: false },
    };
  };
  const drawn: Drawn = { ...everything, ...options.drawn };
  const instance = {
    instanceId: "i",
    profileId: "p",
    generation: "g1",
    package: { id: "forgejo" },
  } as never;
  const hostApi = new Host(instance, host as unknown as Request);
  const publisher = new Publisher(
    hostApi,
    {
      panel: { registrationId: "panel", revision: "rev-0" },
      status: { registrationId: "status", revision: "rev-0" },
    },
    drawn,
  );
  const consumer = new Consumer(hostApi, publisher, { workspace });
  const latest = (viewId: string) => published.findLast((entry) => entry.viewId === viewId);
  const panelRoot = () => latest("forgejo")?.root;
  const nodes = () => (panelRoot() ? flat(panelRoot() as Node) : []);
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      instanceId: "i",
      invocationId: "inv",
      occurrenceId: "occ-action",
      scope: { ...scope, configRevision: revision },
      nodeId,
      value,
    } as never);
  return {
    server,
    consumer,
    published,
    effects,
    workspace,
    /** Saved package settings change: the next call sees a new configuration revision. */
    configure(next: Record<string, unknown> | null) {
      settings = next === null ? null : { ...settingsFor(server.origin), ...next };
      revision = `c${++revisions}`;
    },
    invoke: (handler: string, input: unknown, remainingMs?: number) =>
      consumer.invoke(
        "occ",
        { ...scope, configRevision: revision },
        handler,
        input as never,
        remainingMs,
      ),
    command: (text?: string) =>
      consumer.invoke("occ", { ...scope, configRevision: revision }, "forge", {
        arguments: text === undefined ? null : { text },
      }),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    pick: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    settled: () =>
      consumer.observe({
        occurrenceId: "occ-observe",
        event: {
          phase: "run.settled",
          context: { kind: "operation", scope: { ...scope, configRevision: revision } },
        },
      } as never),
    nodes,
    /** Every text in the newest panel, one per line. */
    texts: () =>
      nodes()
        .flatMap((node) =>
          node.kind === "text" ? [node.text] : node.kind === "group" ? [node.label] : [],
        )
        .join("\n"),
    buttons: () => nodes().flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    kinds: () => [...new Set(nodes().map((node) => node.kind))],
    required: () => latest("forgejo")?.required ?? [],
    fallback: () => latest("forgejo")?.fallback ?? "",
    status: () => latest("forgejo-status")?.root,
    posts: () => server.seen.filter((entry) => entry.method === "POST"),
    cleanup: async () => {
      rmSync(workspace, { recursive: true, force: true });
      await server.close();
    },
  };
}
export type Harness = Awaited<ReturnType<typeof createHarness>>;
