import type { Configuration } from "./config.ts";
import {
  authText,
  exampleText,
  heading,
  PARAM_COLUMNS,
  paramRows,
  REPLY_COLUMNS,
  replyRows,
  schemaText,
} from "./describe.ts";
import { summary as count, type Issue } from "./lint.ts";
import {
  badgesNode,
  button,
  codeNode,
  group,
  tableNode,
  text,
  type Drawn,
  type Node,
  type Tone,
} from "./nodes.ts";
import { build, curl, fieldsOf, serversFor, type Built, type Draft } from "./request.ts";
import { approvalNodes, replyNodes } from "./reply.ts";
import type { Entry } from "./library.ts";
import type { Operation, Spec } from "./spec.ts";
import { rows, windowed, type Session } from "./tree.ts";
import { briefType } from "./schema.ts";
import { clip } from "@synthryn/sypi/sdk/host";

/** Everything the panel draws, gathered by the consumer. */
export interface View {
  readonly entries: readonly Entry[];
  readonly spec: Spec | undefined;
  readonly session: Session;
  /** The operation the person picked. */
  readonly op: Operation | undefined;
  readonly draft: Draft | undefined;
  readonly issues: readonly Issue[];
}

const input = (nodeId: string, label: string, value: string, maxBytes = 1024): Node => ({
  kind: "input",
  nodeId,
  label,
  value,
  maxBytes: Math.max(maxBytes, Buffer.byteLength(value)),
});
const choice = (
  nodeId: string,
  label: string,
  options: { id: string; label: string }[],
  selectedId: string | null,
): Node => ({
  kind: "choice",
  nodeId,
  label,
  options: options.slice(0, 32),
  selectedId: options.some((option) => option.id === selectedId) ? selectedId : null,
});
const ID_BYTES = 240;
/** A button for the client (it never reaches the package); none when the id would be too long. */
const intent = (verb: string, value: string, label: string): Node[] => {
  const nodeId = `client:${verb}:${value}`;
  return Buffer.byteLength(nodeId) > ID_BYTES ? [] : [button(nodeId, label)];
};

function about(view: View, config: Configuration, drawn: Drawn): Node[] {
  const { spec } = view;
  if (!spec) return [];
  const counts = new Map<string, number>();
  for (const op of spec.operations) counts.set(op.method, (counts.get(op.method) ?? 0) + 1);
  const chips: { label: string; tone: Tone }[] = [
    { label: `${spec.kind}${spec.version === "" ? "" : ` · v${spec.version}`}`, tone: "info" },
    ...[...counts].map(([method, n]) => ({
      label: `${method} ${n}`,
      tone: config.methodTones[method] ?? ("neutral" as const),
    })),
  ];
  if (view.session.lint) {
    const found = count(view.issues);
    chips.push(
      { label: `${found.errors} errors`, tone: found.errors > 0 ? "danger" : "success" },
      { label: `${found.warnings} warnings`, tone: found.warnings > 0 ? "warning" : "success" },
    );
  }
  return [
    text(
      "title",
      clip(
        `${spec.title}${spec.description === "" ? "" : ` - ${spec.description.replaceAll(/\s+/gu, " ")}`}`,
        300,
      ),
    ),
    badgesNode("about", chips, drawn),
    ...(spec.servers.length > 0
      ? [text("servers", `Servers: ${clip(spec.servers.join(", "), 300)}`)]
      : []),
  ];
}

function lintNodes(view: View, config: Configuration, drawn: Drawn, scale: number): Node[] {
  if (!view.session.lint) return [];
  const shown = view.issues.slice(0, Math.max(1, Math.floor(config.lintRows / scale)));
  return [
    group("check", "Spec check", [
      view.issues.length === 0
        ? text("clean", "No problems found.")
        : tableNode(
            "issues",
            ["Severity", "Code", "Where", "Message"],
            shown.map((issue) => [issue.severity, issue.code, issue.where, issue.message]),
            drawn,
            Math.floor(120 / scale),
          ),
      ...(view.issues.length > shown.length
        ? [
            text(
              "more-issues",
              `${view.issues.length - shown.length} more: openapi.validate lists them all.`,
            ),
          ]
        : []),
    ]),
  ];
}

function detail(
  view: View,
  spec: Spec,
  op: Operation,
  config: Configuration,
  drawn: Drawn,
  scale: number,
): Node[] {
  const chars = Math.floor(config.exampleChars / scale);
  const tone = config.methodTones[op.method] ?? "neutral";
  const out: Node[] = [
    badgesNode(
      "op-badges",
      [
        { label: op.method, tone },
        ...(op.deprecated ? [{ label: "deprecated", tone: "warning" as const }] : []),
        ...op.tags.map((tag) => ({ label: tag, tone: "neutral" as const })),
      ],
      drawn,
    ),
    text("op-path", clip(op.path, 300)),
  ];
  const words = [
    op.summary,
    clip(op.description.trim(), Math.floor(config.descriptionChars / scale)),
  ].filter(Boolean);
  if (words.length > 0) out.push(text("op-text", words.join("\n\n")));
  if (op.security.length > 0) out.push(text("op-auth", `Auth: ${authText(spec, op)}`));
  if (op.params.length > 0)
    out.push(
      tableNode(
        "params",
        PARAM_COLUMNS,
        paramRows(spec, op).slice(0, 30),
        drawn,
        Math.floor(160 / scale),
      ),
    );
  if (op.body) {
    const [first] = op.body.contents;
    out.push(
      group("request-body", `Request body${op.body.required ? " (required)" : ""}`, [
        text(
          "body-types",
          op.body.contents.map((content) => content.type).join(", ") || "no media type",
        ),
        ...(first
          ? [
              text("body-schema-label", "Schema"),
              codeNode(
                "body-schema",
                "typescript",
                clip(schemaText(spec, config, first), chars),
                drawn,
              ),
              text("body-example-label", "Example"),
              codeNode("body-example", "json", clip(exampleText(spec, first), chars), drawn),
            ]
          : []),
      ]),
    );
  }
  const examples = op.replies
    .filter((reply) => reply.contents.length > 0)
    .slice(0, config.examplesShown);
  out.push(
    group("replies", "Responses", [
      tableNode(
        "reply-table",
        REPLY_COLUMNS,
        replyRows(spec, op).slice(0, 30),
        drawn,
        Math.floor(160 / scale),
      ),
      ...examples.flatMap((reply, at) => {
        const [content] = reply.contents;
        return content
          ? [
              text(`reply-${at}`, `${reply.status} ${content.type}`),
              codeNode(
                `reply-example-${at}`,
                "json",
                clip(exampleText(spec, content), chars),
                drawn,
              ),
            ]
          : [];
      }),
    ]),
  );
  const actions: Node[] = [button("try", view.session.trying ? "Hide the form" : "Try it")];
  if (spec.path !== "") actions.push(...intent("edit", spec.path, "Open the spec file"));
  out.push(group("op-actions", "Operation", actions));
  if (view.session.trying && view.draft) {
    const { notice, reply } = view.session;
    const key = `${spec.name}|${op.key}`;
    if (notice !== "") out.push(text("notice", clip(notice, 600)));
    if (reply?.key === key) out.push(replyNodes(reply, config, drawn, scale));
    out.push(tryNodes(spec, op, view.draft, config, drawn));
  }
  return out;
}

/** The request builder: one field per parameter, the body, and the request as curl. */
function tryNodes(
  spec: Spec,
  op: Operation,
  draft: Draft,
  config: Configuration,
  drawn: Drawn,
): Node {
  const servers = serversFor(op, spec, config);
  const children: Node[] = [];
  if (servers.length > 1)
    children.push(
      choice(
        "server",
        "Server",
        servers.slice(0, 8).map((url, at) => ({ id: String(at), label: clip(url, 80) })),
        String(servers.indexOf(draft.server)),
      ),
    );
  fieldsOf(op, config.tryFields).forEach(({ key, param }, at) =>
    children.push(
      input(
        `arg:${at}`,
        clip(
          `${param.name} (${param.in}${param.required ? ", required" : ""}) ${briefType(spec.root, param.schema)}`,
          120,
        ),
        draft.values[key] ?? "",
      ),
    ),
  );
  const types = op.body?.contents ?? [];
  if (types.length > 1)
    children.push(
      choice(
        "ctype",
        "Body type",
        types.slice(0, 8).map((content, at) => ({ id: String(at), label: content.type })),
        String(types.findIndex((content) => content.type === draft.type)),
      ),
    );
  if (op.body) children.push(input("body", `Body (${draft.type || "any type"})`, draft.body, 8192));
  const built: Built = build(op, draft);
  const command = curl(built, op, spec, config);
  children.push(
    ...(built.missing.length > 0
      ? [text("missing", `Still missing: ${built.missing.join(", ")}`)]
      : []),
    codeNode("curl", "bash", clip(command, 6000), drawn),
    text("payload:curl", command),
    ...intent("copy", "payload:curl", "Copy the curl command"),
  );
  children.push(button("send", "Send the request…"), button("reset", "Reset the form"));
  return group("tryit", `Try ${heading(op, config)}`.slice(0, 120), children);
}

/** The panel's nodes; `scale` shrinks the long parts when the whole view would be too big for a frame. */
export function panelChildren(view: View, config: Configuration, drawn: Drawn, scale = 1): Node[] {
  const out: Node[] = [];
  const { session, spec } = view;
  // A request waiting for Approve leads the view: a panel scrolled to its top must show what is about to be sent.
  if (
    spec &&
    view.op &&
    session.trying &&
    view.draft &&
    session.staged?.key === `${spec.name}|${view.op.key}`
  )
    out.push(approvalNodes(session.staged, spec.name, drawn));
  // With the form open the notice, the approval card and the reply sit above the form, where the person just pressed.
  if (session.notice !== "" && !(session.trying && view.draft))
    out.push(text("notice", clip(session.notice, 600)));
  if (view.entries.length > 1)
    out.push(
      choice(
        "spec",
        "Spec",
        view.entries.map((entry, at) => ({
          id: String(at),
          label: clip(entry.kind === "remote" ? `${entry.name} (URL)` : entry.name, 80),
        })),
        String(view.entries.findIndex((entry) => entry.name === spec?.name)),
      ),
    );
  if (!spec) {
    out.push(
      text(
        "none",
        view.entries.length === 0
          ? "No OpenAPI or Swagger spec found in the workspace. Add one (openapi.yaml, swagger.json), list files in the `specs` setting, or give a URL under `remotes`."
          : "Pick a spec above.",
      ),
      button("refresh", "Refresh"),
    );
    return out;
  }
  out.push(...about(view, config, drawn));
  out.push(
    input("filter", "Filter operations (Enter applies; empty shows all)", session.filter, 200),
  );
  const all = rows(spec, session, config);
  if (all.length === 0)
    out.push(
      text(
        "empty",
        session.filter === "" ? "This spec has no operations." : "No operation matches the filter.",
      ),
    );
  else {
    const shown = windowed(all, session.offset, config.panelRows);
    const picked =
      view.op === undefined
        ? undefined
        : shown.find((row) =>
            row.id.endsWith(`/o${spec.operations.indexOf(view.op as Operation)}`),
          );
    out.push(choice("tree", `Operations (${spec.operations.length})`, shown, picked?.id ?? null));
  }
  if (view.op)
    out.push(
      group(
        "op",
        clip(heading(view.op, config), 120),
        detail(view, spec, view.op, config, drawn, scale),
      ),
    );
  out.push(...lintNodes(view, config, drawn, scale));
  out.push(
    button("lint", session.lint ? "Hide the spec check" : "Check the spec"),
    button("refresh", "Refresh"),
  );
  return out;
}

/** What the saved transcript keeps of the panel: the notice, else which spec and operation it showed. */
export function summaryText(view: View, config: Configuration): string {
  if (view.session.notice !== "") return view.session.notice;
  const { spec, op } = view;
  if (!spec) return "No API spec to show.";
  const head = `${spec.title} (${spec.kind}, ${spec.operations.length} operations)`;
  return op ? `${head}\n${heading(op, config)}` : head;
}
