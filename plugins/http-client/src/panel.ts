import type { Configuration } from "./config.ts";
import { size, span } from "./format.ts";
import { headerLines } from "./request.ts";
import { lastLine } from "./result.ts";
import type { Collection, Run, SavedRequest } from "./store.ts";
import { clip } from "@synthryn/sypi/sdk/host";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | {
      kind: "input";
      nodeId: string;
      label: string;
      value: string;
      maxBytes: number;
    }
  | {
      kind: "choice";
      nodeId: string;
      label: string;
      options: { id: string; label: string }[];
      selectedId: string | null;
    }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

/** The interaction kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(
  nodes: readonly Node[],
): ("text" | "button" | "input" | "choice" | "group")[] {
  const kinds = new Set<Node["kind"]>(["group"]);
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      kinds.add(node.kind);
      if (node.kind === "group") walk(node.children);
    }
  };
  walk(nodes);
  return [...kinds];
}

/** The last response, as the panel shows it. */
export interface Last {
  readonly title: string;
  readonly status: string;
  readonly summary: string;
  readonly headers: readonly string[];
  readonly body: string;
}
/** A request being written: the lines of its headers are edited one at a time. */
export interface Editor {
  readonly original: string;
  readonly name: string;
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}
export interface PanelState {
  readonly config: Configuration;
  readonly now: number;
  readonly collection: string;
  readonly collections: readonly string[];
  readonly data: Collection;
  readonly last: (request: string) => Run | undefined;
  readonly notice: string;
  readonly selected: string | undefined;
  /** A write waiting for the person's word: the request's name. */
  readonly confirm: string | undefined;
  /** A delete waiting for the person's word: the request's name. */
  readonly deleting: string | undefined;
  readonly response: Last | undefined;
  readonly editor: Editor | undefined;
  readonly history:
    | {
        readonly title: string;
        readonly runs: readonly Run[];
        readonly summary: string;
        readonly patch: string;
      }
    | undefined;
  readonly lines: number;
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const text = (nodeId: string, body: string): Node => ({
  kind: "text",
  nodeId,
  text: body,
});
const button = (nodeId: string, label: string): Node => ({
  kind: "button",
  nodeId,
  label,
});
const input = (nodeId: string, label: string, value: string, maxBytes = 1024): Node => ({
  kind: "input",
  nodeId,
  label,
  value,
  maxBytes,
});
const clipLines = (body: string, lines: number) => {
  const all = body.split("\n");
  return all.length <= lines
    ? body
    : `${all.slice(0, lines).join("\n")}\n… ${all.length - lines} more lines`;
};

/** The ids the panel gives requests, in the order it lists them: `r1`, `r2`… */
export const requestIds = (data: Collection, limit: number): string[] =>
  Object.keys(data.requests)
    .toSorted((a, b) => a.localeCompare(b))
    .slice(0, limit);

function requestNodes(state: PanelState, names: readonly string[]): Node[] {
  const { data, now, selected, confirm, deleting } = state;
  if (names.length === 0)
    return [
      text(
        "none",
        "No saved requests yet. Create one, import a .http file or a curl command, or ask the model to save one.",
      ),
    ];
  const pick = names.indexOf(selected ?? "");
  const out: Node[] = [
    {
      kind: "choice",
      nodeId: "pick",
      label: `Saved requests (${Object.keys(data.requests).length})`,
      options: names.map((name, at) => {
        const saved = data.requests[name] as SavedRequest;
        return {
          id: `r${at + 1}`,
          label: clip(`${saved.method} ${name}`, 60),
        };
      }),
      selectedId: pick < 0 ? null : `r${pick + 1}`,
    },
  ];
  const saved = pick < 0 ? undefined : data.requests[names[pick] as string];
  if (saved === undefined) return out;
  out.push(
    text(
      "detail",
      [
        `${saved.method} ${saved.url}`,
        lastLine(state.last(saved.name), now),
        ...headerLines(saved.headers),
        ...(saved.body === "" ? [] : ["", clipLines(saved.body, 8)]),
      ].join("\n"),
    ),
  );
  if (deleting === saved.name)
    out.push(
      text("confirm", `Delete ${saved.name}? This removes the saved request.`),
      button("delete-confirm", "Delete request"),
      button("cancel", "Keep it"),
    );
  else if (confirm === saved.name)
    out.push(
      text("confirm", `This ${saved.method} changes data on the server. Send it now?`),
      button("send", `Send ${saved.method} ${clip(saved.name, 40)}`),
      button("cancel", "Do not send"),
    );
  else
    out.push(
      button("run", "Run"),
      button("edit", "Edit"),
      button("history", "History"),
      button("delete", "Delete"),
    );
  return out;
}

function editorNodes(editor: Editor): Node[] {
  return [
    input("ed-name", "Name", editor.name, 200),
    {
      kind: "choice",
      nodeId: "ed-method",
      label: "Method",
      options: METHODS.map((method) => ({ id: method, label: method })),
      selectedId: editor.method,
    },
    input("ed-url", "URL (variables as {{name}})", editor.url, 2048),
    ...Object.keys(editor.headers).map((name, at) =>
      button(
        `ed-hrm:${at}`,
        `Remove header ${clip(name, 40)}: ${clip(editor.headers[name] ?? "", 40)}`,
      ),
    ),
    input("ed-header", "Add header (Name: value)", "", 1024),
    input("ed-body", "Body", editor.body, 8192),
    button("ed-save", "Save"),
    button("ed-cancel", "Cancel"),
  ];
}

function historyNodes(state: PanelState): Node[] {
  const { history, config, now } = state;
  if (history === undefined) return [];
  const rows = history.runs
    .slice(-config.historyShown)
    .toReversed()
    .map(
      (run) =>
        `#${run.n}  ${run.status}  ${span(run.ms)}  ${size(run.size)}  ${lastLine(run, now).split(" · ").at(-1)}  ${run.env}`,
    );
  return [
    {
      kind: "group",
      nodeId: "history-view",
      label: `History · ${clip(history.title, 60)}`,
      children: [
        text("runs", rows.join("\n") || "No runs yet."),
        ...(history.runs.length > 1 ? [text("changes", `Last two runs: ${history.summary}`)] : []),
        ...(history.patch === "" ? [] : [text("patch", clipLines(history.patch, state.lines))]),
        button("history-close", "Close history"),
      ],
    },
  ];
}

export function panelChildren(state: PanelState): Node[] {
  const { data, collection, collections, response, notice, editor } = state;
  const names = requestIds(data, state.config.requestsShown);
  const envs = Object.keys(data.environments);
  const variables = data.environments[data.env] ?? {};
  const out: Node[] = [];
  if (notice !== "") out.push(text("notice", notice));
  if (collections.some((name) => name !== collection))
    out.push(
      text(
        "collection",
        `Other collections: ${collections.filter((name) => name !== collection).join(", ")}. /http <name> opens one.`,
      ),
    );
  out.push({
    kind: "group",
    nodeId: "requests",
    label: "Requests",
    children: requestNodes(state, names),
  });
  out.push(
    button("new", "New request"),
    input("import", "Import a .http file path or a curl command", "", 2048),
  );
  if (editor)
    out.push({
      kind: "group",
      nodeId: "editor",
      label: editor.original === "" ? "New request" : `Edit ${clip(editor.original, 60)}`,
      children: editorNodes(editor),
    });
  out.push({
    kind: "group",
    nodeId: "environment",
    label: `Environment · ${data.env === "" ? "none" : data.env}`,
    children: [
      text(
        "vars",
        Object.entries(variables)
          .map(([name, value]) => `${name} = ${clip(value, 120)}`)
          .join("\n") ||
          "No variables. Secrets (tokens, passwords) belong on the destination's credential, not here.",
      ),
      ...(envs.length > 0
        ? [
            {
              kind: "choice" as const,
              nodeId: "env",
              label: "Use environment",
              options: envs.map((env) => ({ id: env, label: env })),
              selectedId: data.env === "" ? null : data.env,
            },
          ]
        : []),
      input("var", "Set a variable (name=value, name= removes it)", ""),
      input("newenv", "New environment name", "", 64),
    ],
  });
  if (response)
    out.push({
      kind: "group",
      nodeId: "response",
      label: `Last response · ${clip(response.title, 70)}`,
      children: [
        text("status-line", `${response.status}  ·  ${response.summary}`),
        ...(response.headers.length > 0
          ? [
              {
                kind: "group" as const,
                nodeId: "response-headers",
                label: `Headers (${response.headers.length})`,
                children: [text("headers", response.headers.join("\n"))],
              },
            ]
          : []),
        text("body", clipLines(response.body || "(empty body)", state.lines)),
      ],
    });
  out.push(...historyNodes(state), button("refresh", "Refresh"));
  return out;
}
