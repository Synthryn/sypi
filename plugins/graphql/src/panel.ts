import {
  isEnumType,
  isInterfaceType,
  isUnionType,
  type GraphQLNamedType,
  type GraphQLSchema,
} from "graphql";
import type { Configuration } from "./config.ts";
import {
  describeKind,
  findType,
  kindOf,
  memberText,
  members,
  rootKind,
  search,
  signature,
  userTypes,
  type Member,
} from "./explore.ts";
import type { Entry } from "./history.ts";
import type { Loaded, Source } from "./library.ts";
import {
  badgesNode,
  button,
  choice,
  clip,
  codeNode,
  group,
  input,
  oneLine,
  tableNode,
  text,
  type Drawn,
  type Node,
  type Tone,
} from "./nodes.ts";
import type { Outcome, Prepared } from "./run.ts";

/** What a session's panel shows; it outlives the runs that publish it. */
export interface Session {
  source: string | undefined;
  /** Schema files opened by path (`/gql path`), kept on offer. */
  extra: string[];
  filter: string;
  offset: number;
  /** The selected type's name. */
  type: string | undefined;
  /** The selected member of that type. */
  field: string | undefined;
  fieldOffset: number;
  query: string;
  variables: string;
  operation: string;
  /** A request waiting for the person's word. */
  confirm: boolean;
  /** What the last offline check found; undefined before any check. */
  checked: Prepared | undefined;
  outcome: Outcome | undefined;
  /** What the outcome answers, for its heading. */
  outcomeTitle: string;
  notice: string;
  /** The person has the panel open: a tool call redraws it. */
  opened: boolean;
}

export const blankSession = (): Session => ({
  source: undefined,
  extra: [],
  filter: "",
  offset: 0,
  type: undefined,
  field: undefined,
  fieldOffset: 0,
  query: "",
  variables: "",
  operation: "",
  confirm: false,
  checked: undefined,
  outcome: undefined,
  outcomeTitle: "",
  notice: "",
  opened: false,
});

/** Everything the panel draws, gathered by the consumer. */
export interface View {
  readonly sources: readonly Source[];
  readonly loaded: Loaded | undefined;
  /** Why the schema could not be read. */
  readonly problem: string;
  readonly session: Session;
  readonly history: readonly Entry[];
  readonly endpoint: string;
  /** The query's operation names, for the picker when it holds several. */
  readonly operations: readonly string[];
}

const KIND_TONES: Record<string, Tone> = {
  object: "info",
  interface: "info",
  union: "neutral",
  enum: "success",
  input: "warning",
  scalar: "neutral",
};

/** The type's neighbours to follow: implemented interfaces, union members, implementations of an interface. */
export function neighbours(schema: GraphQLSchema, type: GraphQLNamedType): GraphQLNamedType[] {
  if (isUnionType(type)) return [...type.getTypes()];
  if (isInterfaceType(type)) return [...schema.getPossibleTypes(type)];
  if ("getInterfaces" in type) return [...type.getInterfaces()];
  return [];
}

/** The part of a list a choice shows, with earlier and later rows around it. */
function windowed(
  all: readonly { id: string; label: string }[],
  offset: number,
  size: number,
  before: string,
  after: string,
): { id: string; label: string }[] {
  const from = Math.min(Math.max(0, offset), Math.max(0, all.length - 1));
  return [
    ...(from > 0 ? [{ id: before, label: `↑ ${from} earlier` }] : []),
    ...all.slice(from, from + size),
    ...(from + size < all.length
      ? [{ id: after, label: `↓ ${all.length - from - size} more` }]
      : []),
  ];
}

function typeNodes(view: View, schema: GraphQLSchema, config: Configuration, drawn: Drawn): Node[] {
  const { session } = view;
  const type = session.type === undefined ? undefined : findType(schema, session.type);
  if (!type) return [];
  const root = rootKind(schema, type);
  const list = members(type);
  const picked = list.find((member) => member.name === session.field);
  const out: Node[] = [
    badgesNode(
      "type-badges",
      [
        { label: kindOf(type), tone: KIND_TONES[kindOf(type)] ?? "neutral" },
        ...(root ? [{ label: `${root} root`, tone: "success" as const }] : []),
        { label: describeKind(type), tone: "neutral" as const },
      ],
      drawn,
    ),
  ];
  if (type.description)
    out.push(text("type-description", oneLine(type.description, config.descriptionChars)));
  if (isEnumType(type))
    out.push(
      tableNode(
        "values",
        ["Value", "Notes"],
        type
          .getValues()
          .slice(0, config.fieldsShown * 2)
          .map((value) => [
            value.name,
            value.deprecationReason
              ? `deprecated: ${value.deprecationReason}`
              : oneLine(value.description ?? "", config.descriptionChars),
          ]),
        drawn,
      ),
    );
  if (list.length > 0) {
    const rows = list.map((member) => ({
      id: member.name,
      label: clip(
        `${member.deprecated === undefined ? "" : "(deprecated) "}${signature(member)}`,
        100,
      ),
    }));
    out.push(
      choice(
        "field",
        `${list.length} ${kindOf(type) === "input" ? "input fields" : "fields"}`,
        windowed(rows, session.fieldOffset, config.fieldsShown, "fprev", "fnext"),
        picked?.name ?? null,
      ),
    );
  }
  if (picked) out.push(...memberNodes(schema, type, picked, config));
  const near = neighbours(schema, type);
  if (near.length > 0)
    out.push(
      choice(
        "refs",
        isUnionType(type)
          ? "Member types"
          : isInterfaceType(type)
            ? "Implemented by"
            : "Implements",
        near.slice(0, 32).map((item) => ({ id: item.name, label: item.name })),
        null,
      ),
    );
  return out;
}

function memberNodes(
  schema: GraphQLSchema,
  type: GraphQLNamedType,
  member: Member,
  config: Configuration,
): Node[] {
  const out: Node[] = [text("field-detail", memberText(member, config.descriptionChars))];
  const user = findType(schema, member.target.name);
  if (user && !user.name.startsWith("__") && user.name !== type.name)
    out.push(button("goto", `Go to ${clip(user.name, 60)}`));
  const root = rootKind(schema, type);
  if (root === "query" || root === "mutation")
    out.push(button("insert", `Write a ${root} for ${clip(member.name, 40)} in the editor`));
  return out;
}

function schemaGroup(view: View, config: Configuration, drawn: Drawn): Node {
  const { loaded, session, sources, problem } = view;
  const children: Node[] = [];
  if (sources.length > 1)
    children.push(
      choice(
        "source",
        "Schema source",
        sources.slice(0, 32).map((source, at) => ({
          id: `s${at}`,
          label: clip(
            source.kind === "endpoint" ? `introspect ${view.endpoint}` : source.name,
            100,
          ),
        })),
        `s${sources.findIndex((source) => source.name === (loaded?.source.name ?? session.source))}`,
      ),
    );
  if (!loaded) {
    children.push(text("schema-status", problem));
    return group("schema", "Schema", [...children, button("reload", "Try again")]);
  }
  const { schema } = loaded;
  const hits = search(schema, session.filter);
  const rows = hits.map(({ type, via }) => ({
    id: type.name,
    label: clip(
      `${kindOf(type)}  ${type.name}${via.length > 0 ? `  · ${via.slice(0, 2).join(", ")}` : ""}`,
      100,
    ),
  }));
  children.push(
    badgesNode(
      "schema-badges",
      [
        { label: loaded.source.kind === "endpoint" ? "introspected" : "file", tone: "info" },
        {
          label: `${hits.length} of ${userTypes(schema).length} types`,
          tone: "neutral",
        },
        ...(loaded.how === "saved" ? [{ label: "saved copy", tone: "warning" as const }] : []),
      ],
      drawn,
    ),
    input("filter", "Search types, fields and descriptions", session.filter, 200),
    rows.length === 0
      ? text("no-types", "No type matches.")
      : choice(
          "types",
          `Types (${hits.length})`,
          windowed(rows, session.offset, config.typesShown, "prev", "next"),
          session.type ?? null,
        ),
    ...typeNodes(view, schema, config, drawn),
    button("reload", loaded.source.kind === "endpoint" ? "Introspect again" : "Reload schema"),
  );
  return group(
    "schema",
    `Schema · ${clip(loaded.source.name === "endpoint" ? view.endpoint : loaded.source.name, 80)}`,
    children,
  );
}

function editorGroup(view: View): Node {
  const { session, operations } = view;
  const checked = session.checked;
  const children: Node[] = [
    input("query", "Query (a mutation asks before it runs)", session.query, 6000, 10),
    input("variables", "Variables (JSON object)", session.variables, 2000, 4),
  ];
  if (operations.length > 1)
    children.push(
      choice(
        "operation",
        "Operation to run",
        operations.slice(0, 32).map((name, at) => ({ id: `o${at}`, label: name || "(anonymous)" })),
        `o${operations.indexOf(session.operation)}`,
      ),
    );
  if (checked)
    children.push(
      text(
        "findings",
        checked.findings.length === 0
          ? checked.validated
            ? "Valid against the schema."
            : "Parsed; there is no schema to check it against."
          : checked.findings.slice(0, 12).join("\n"),
      ),
    );
  if (session.confirm)
    children.push(
      text(
        "confirm",
        `This ${checked?.kind ?? "request"} ${checked?.kind === "mutation" ? "changes data on the server" : "goes to the server"}${
          view.endpoint === "" ? "" : ` (${clip(view.endpoint, 80)})`
        }. Send it now?`,
      ),
      button("send", `Send ${checked?.kind ?? "request"}`),
      button("cancel", "Do not send"),
    );
  else children.push(button("check", "Check"), button("run", "Run"));
  return group("editor", "Query", children);
}

function resultGroup(view: View, drawn: Drawn, scale: number): Node[] {
  const { outcome } = view.session;
  if (!outcome) return [];
  const failed = outcome.errors.length > 0;
  const children: Node[] = [
    badgesNode(
      "result-badges",
      [
        { label: `HTTP ${outcome.status}`, tone: outcome.status < 400 ? "success" : "danger" },
        { label: `${outcome.ms} ms`, tone: "neutral" },
        ...(failed ? [{ label: `${outcome.errors.length} errors`, tone: "danger" as const }] : []),
      ],
      drawn,
    ),
    ...(failed ? [text("result-errors", outcome.errors.slice(0, 8).join("\n"))] : []),
    ...(outcome.table
      ? [
          text(
            "table-title",
            `${outcome.table.path === "" ? "List" : outcome.table.path}: ${outcome.table.total} rows${outcome.table.total > outcome.table.rows.length ? `, first ${outcome.table.rows.length}` : ""}`,
          ),
          tableNode(
            "table",
            outcome.table.columns,
            outcome.table.rows.slice(0, Math.ceil(outcome.table.rows.length / scale)),
            drawn,
            Math.floor(60 / scale),
          ),
        ]
      : []),
    codeNode("result", "json", clip(outcome.text, Math.floor(outcome.text.length / scale)), drawn),
  ];
  return [group("result-view", `Result · ${clip(view.session.outcomeTitle, 70)}`, children)];
}

function historyGroup(view: View, config: Configuration): Node[] {
  const entries = view.history.slice(-config.historyShown).toReversed();
  if (entries.length === 0) return [];
  return [
    group("history-view", `History (${view.history.length})`, [
      choice(
        "history",
        "Run again from",
        entries.map((entry) => ({
          id: `h${entry.at}`,
          label: clip(
            `${entry.kind}${entry.operation === "" ? "" : ` ${entry.operation}`} · ${entry.status}${entry.errors > 0 ? ` · ${entry.errors} errors` : ""} · ${oneLine(entry.query, 60)}`,
            100,
          ),
        })),
        null,
      ),
      button("clear-history", "Clear history"),
    ]),
  ];
}

/** `scale` shrinks the result (halved until the whole view fits one frame). */
export function panelChildren(view: View, config: Configuration, drawn: Drawn, scale = 1): Node[] {
  return [
    ...(view.session.notice === "" ? [] : [text("notice", view.session.notice)]),
    schemaGroup(view, config, drawn),
    editorGroup(view),
    ...resultGroup(view, drawn, scale),
    ...historyGroup(view, config),
    button("refresh", "Refresh"),
  ];
}

export function summaryText(view: View): string {
  const { loaded } = view;
  if (!loaded) return view.problem === "" ? "GraphQL" : clip(view.problem, 300);
  return `GraphQL schema ${loaded.source.name}: ${userTypes(loaded.schema).length} types`;
}
