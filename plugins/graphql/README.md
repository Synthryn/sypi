# GraphQL (optional)

`@sypi/graphql` is separately installed; core neither imports nor bundles it. It reads the schema of a GraphQL
API, from a file in your workspace or by introspecting the endpoint, so you and the agent can browse types and
fields, write a query, have it checked against the schema offline, run it and read the result, without pasting
a schema into the chat.

## What it adds

| Surface                      | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/gql [type, file, text]`    | A panel: a schema source picker, a search box and the types (roots first, then objects, interfaces, unions, enums, inputs, scalars). A picked type shows its kind, description, fields with their arguments (deprecated ones marked), enum values as a table, union members and implementations as links. A field shows its arguments, descriptions and deprecation reason, **Go to** its type, and, on the query and mutation roots, **Write a query for it in the editor** (a runnable query with variables for the required arguments). Below: the query and variables editor, **Check**, **Run**, the result as JSON code (and a table when the data holds a list of objects), and the history. A type name picks that type, a path to a `.graphql`, `.graphqls`, `.gql` or `.json` file inside the workspace opens it as a source, other text searches. |
| `graphql.schema` (read-only) | No arguments: the root types and a table of every type. `type`: one type as SDL with descriptions and deprecations. `search`: types by words in names, fields, enum values and descriptions. `source` picks the schema, `limit` the rows.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `graphql.query` (read-only)  | Runs a query. The document is checked against the schema offline first (syntax, fields, arguments, variable types and values); one with problems is not sent and the problems come back. The result carries the JSON, the server's errors and a table for a list. A mutation is refused with a pointer to `graphql.mutate`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `graphql.mutate`             | Runs a mutation (or a query). **Asks the person every call** and shows the document. Checked offline like a query.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Context menu                 | A file path in a message: **Explore as a GraphQL schema**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Subscriptions need a websocket and are refused. Variables are passed as JSON text (`variables`): the host's own JSON
carries no decimals, the text does.

## Where schemas come from

The sources are listed in this order, and the first is shown:

| Source        | How                                                                                                                                                                                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaFile`  | A setting: one SDL file, an introspection result (`.json`, the answer of an introspection query or its `data`), or a folder whose `.graphql`, `.graphqls` and `.gql` files are read together.                                                                                            |
| By hand       | `/gql path/to/schema.graphql` opens a file inside the workspace (links followed; one outside is refused) and keeps it on offer for the session.                                                                                                                                          |
| The workspace | A scan (four folders deep, never `node_modules`, `.git`, `dist`, `build`) lists `schema.graphql`, `schema.gql`, `*.graphqls`, `introspection.json`, `supergraph.graphql` and a `schema.json` that holds an introspection result. SDL is read leniently: unknown directives are accepted. |
| The endpoint  | Introspection through a POST destination you have approved. The answer is kept in the package's data folder for `cacheMinutes`; **Introspect again** asks again.                                                                                                                         |

A file costs no request, so it comes before the endpoint. Queries always go to the endpoint, whichever schema is
shown.

## Connecting an endpoint

Run the palette action **Connect an HTTP API** with the endpoint's address (for example
`https://api.example.org/graphql`) and, if it needs one, a token. That creates consented destinations for the
address (the token is stored as a credential the host adds; the plugin never sees it) and writes them to the package
settings. Set `endpoint` to use a different exact URL under a connected address. If the setup lists several
packages that use it, it writes into the first enabled one.

**The host hands back at most 16 KB of an answer.** Introspection therefore asks for the whole schema once and,
when that is cut, fetches the type names and then the types in batches that shrink until each fits. A single type
larger than 16 KB, or a server that switches introspection off, is reported with the way out: export the schema
to a file and set `schemaFile`. A query result larger than 16 KB is reported too; ask for fewer fields or a
smaller page.

## Safety

- Nothing is sent except to a destination you approved. A mutation is never sent without a person's word: the
  panel asks (**Send mutation** / **Do not send**) and `graphql.mutate` asks on every call.
- `confirmQueries` makes the panel ask before a query too. `graphql.query` is read-only and follows the host's
  normal tool consent (a grant for it does not cover `graphql.mutate`).
- A network failure while sending a mutation says the request may have been delivered; check the server before
  retrying.
- Variables are kept in the history in the package's data folder: do not put secrets in them. The token travels
  only as the destination's credential.

## Settings

Profile editor, Plugins, Review package settings; every field is optional.

| Setting                        | Default        | Meaning                                                                                                            |
| ------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------ |
| `endpoint`                     | `""`           | The GraphQL URL; empty means the address of the first POST destination.                                            |
| `schemaFile`                   | `""`           | A schema file or folder in the workspace, listed first.                                                            |
| `confirmQueries`               | `false`        | The panel asks before running a query (a mutation always asks).                                                    |
| `cacheMinutes`                 | `60`           | Minutes a saved introspection is reused (0 to 10080); `0` introspects every time.                                  |
| `descriptions`                 | `true`         | Whether introspection asks for descriptions (a smaller answer without them).                                       |
| `timeoutSeconds`               | `30`           | Seconds a request may take (1 to 110).                                                                             |
| `userAgent`                    | `sypi-graphql` | The User-Agent header; empty sends none.                                                                           |
| `resultChars`                  | `4000`         | Characters of a result a tool returns and the panel shows (200 to 12000).                                          |
| `tableRows` / `tableColumns`   | `20` / `6`     | Rows (1 to 64) and columns (1 to 8) of the result table; `tableRows` is also the default rows of `graphql.schema`. |
| `typesShown` / `fieldsShown`   | `14` / `14`    | Types and fields listed at once in the explorer (4 to 32), with paging rows around them.                           |
| `descriptionChars`             | `300`          | Characters of a description shown (40 to 2000).                                                                    |
| `historyKept` / `historyShown` | `20` / `8`     | Queries kept (1 to 50) and listed in the panel (1 to 32). The same query with the same variables is kept once.     |

## Limits

- Offline checking uses the schema you are looking at. A server with a different schema may still answer with
  errors; they are shown with their path.
- Persisted queries, file uploads and websockets are not supported.
