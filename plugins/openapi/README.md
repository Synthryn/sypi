# API specs

The plugin reads the OpenAPI 3.x and
Swagger 2 specs of your workspace (json or yaml), or one from a URL you have approved, so you and the agent can
answer "which endpoint does this?" without pasting a spec into the chat. It never writes a file in your
project. The model's tools only read; a request is sent only from the panel's **Try it** form, to an address you
connected, after you approve the exact request on a card.

## Install

```sh
sypi --plugin install openapi
```

Or open `/plugins` in a session, choose **API specs**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                                 | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/openapi [spec] [text]` (alias `/api`) | A panel: the spec's title and method chips, a spec picker (several specs), a filter, and the operations as a tree (tags, then `METHOD /path  summary`; a branch opens with Enter or the right arrow; long trees page with ↑ / ↓ rows). A picked operation shows its parameters, request body (schema and example as code), responses with examples, **Try it** (build, approve, send, read the reply) and **Check the spec**. A spec name or a workspace path picks that spec, other text filters. |
| `openapi_search` (read-only)            | Operations by words (every word must match: operationId, path, method, summary, tag, parameter names, description), `tag`, `method`, `limit`, `spec`. Rows: spec, id, method, path, tags, summary.                                                                                                                                                                                                                                                                                                 |
| `openapi_describe` (read-only)          | One operation in full by operationId or `METHOD /path`: parameters, body schema and example, every response with schema and example, the credentials it needs and a curl command.                                                                                                                                                                                                                                                                                                                  |
| `openapi_validate` (read-only)          | Lints a spec: `missing-operation-id`, `duplicate-operation-id`, `unresolved-ref`, `external-ref` (a reference into another document is not followed), `unused-schema`, `undeclared-path-param`, `unused-path-param`, `no-responses`.                                                                                                                                                                                                                                                               |
| Context menu                            | A file path in a message: **Browse as an API spec**.                                                                                                                                                                                                                                                                                                                                                                                                                                               |

All three tools are read-only. A call without `spec` covers every spec found in the workspace (remote specs
only once they are loaded); `spec` names one by its workspace path (or its end, when that is unambiguous) or by a
configured remote's name.

## Try it

**Try it** shows one field per parameter (path, query, header), the body, a server choice when the spec lists
several, and the request as a curl command that updates as you type. Values start from the spec's examples and
defaults. Credentials the operation needs appear only as placeholders (`$TOKEN`, `$API_KEY`, `-u "$USER:$PASSWORD"`);
nothing from your environment is read.

- **Copy the curl command** puts it on the clipboard (a client button, setting _Plugins > Buttons that fill the message_).
- **Send the request…** checks the request against your connected destinations and puts it on an approval card at the
  top of the panel: the method, the full URL, every header and the body, exactly as they would go. Nothing is sent until
  you press **Approve and send**; **Discard** (or any other press or edit) drops the card. Then the panel shows the
  status, the time, the response headers (cookies and credentials are never reported) and the body (indented when it is
  JSON, cut at `responseChars`).
- A request goes only to an address you connected: run the palette action **Connect an HTTP API** with the server's
  address (and a token if it needs one; the host adds it, the plugin never sees it). The guided setup writes one
  destination per method into `destinations`. A request no destination covers is refused with that instruction.
- Headers the host owns (`Authorization`, `Cookie`, `X-Api-Key`, `Host`, ...) are left out of the request and named on
  the card. HEAD, OPTIONS and TRACE operations cannot be sent. A write that fails in transit may still have been
  applied: the panel says so.

## Where specs come from

| Source        | How                                                                                                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The workspace | A scan (`discover`, to `discoverDepth` folders, never in `excludeFolders`) lists files named like `openapi.yaml`, `swagger.json`, `shop.openapi.json` (`discoverNames`) whose first 8 KiB declare an `openapi` or `swagger` version. `specs` lists files the scan would not find.           |
| By hand       | `/openapi path/to/spec.yaml` opens any json or yaml file inside the workspace (links followed; one outside is refused) and keeps it on offer for the session.                                                                                                                               |
| A URL         | `remotes`: `[{name, url, destinationId, destinationRevision}]`. Create the destination under **Plugins > Network destinations**: a `GET` destination for the exact URL with `maxFileBytes` (the host writes a response of that size to a workspace file instead of the 4 KiB inline limit). |

A remote spec is fetched when you select it (or a tool names it), not on a scan. The host saves it into a fresh
file in `cacheDir` (`.openapi-cache`), the plugin reads it and deletes the file and the folder. It is kept in memory for
`remoteCacheMinutes`. Relative `servers` of a remote spec resolve against its URL; those of a file use `server`.

Files are parsed as data: YAML aliases are capped, `$ref`s are followed only inside the document, and no
example is ever executed.

## Settings

Settings > Plugins tab > Package settings > API specs settings; every field is optional.

| Setting                                             | Default                                                  | Meaning                                                                                                                                                           |
| --------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                                           | `true`                                                   | Turn the tools and the panel off without removing the plugin.                                                                                                     |
| `specs`                                             | `[]`                                                     | Spec files (relative to the workspace, up to 32) always listed.                                                                                                   |
| `discover` / `discoverNames` / `discoverDepth`      | `true` / openapi, swagger names / `5`                    | Whether the workspace is scanned, which file names it looks at (a case-insensitive regex), how deep.                                                              |
| `excludeFolders`                                    | `node_modules .git dist build target vendor`             | Folder names the scan never enters.                                                                                                                               |
| `maxSpecBytes`                                      | `4000000`                                                | Largest spec read.                                                                                                                                                |
| `remotes` / `remoteCacheMinutes` / `cacheDir`       | `[]` / `30` / `.openapi-cache`                           | URL specs, how long one is kept, the workspace folder the host saves a download in.                                                                               |
| `server`                                            | `http://localhost:8080`                                  | Where requests go when a spec names no server.                                                                                                                    |
| `destinations`                                      | `[]`                                                     | Where a request may be sent: one entry per method and address prefix (`destinationId`, `destinationRevision`, `method`, `url`), written by “Connect an HTTP API”. |
| `timeoutSeconds` / `responseChars`                  | `30` / `3000`                                            | Seconds a sent request may take; characters of the reply's body the panel shows.                                                                                  |
| `curlAuth` / `curlMultiline`                        | `true` / `true`                                          | Credential placeholders in the curl command; one argument per line.                                                                                               |
| `lintIgnore`                                        | `[]`                                                     | Lint rules not reported (names above).                                                                                                                            |
| `untagged`                                          | `untagged`                                               | The tag of an operation without one.                                                                                                                              |
| `searchLimit` / `outputBytes`                       | `20` / `24000`                                           | Rows a search returns, bytes of a result's text.                                                                                                                  |
| `descriptionChars` / `schemaDepth` / `exampleChars` | `400` / `3` / `1500`                                     | Panel and `openapi.operation` text: description length, how many levels of a schema are expanded, an example's length.                                            |
| `examplesShown`                                     | `2`                                                      | Responses whose example the panel shows.                                                                                                                          |
| `panelRows` / `tryFields` / `lintRows`              | `12` / `10` / `12`                                       | Tree rows in the window (the rest page with the arrows), form fields, lint rows.                                                                                  |
| `startOpen`                                         | `first`                                                  | Which tags start open: `first`, `all`, `none`. A filter opens every matching tag.                                                                                 |
| `openGlyph` `closedGlyph` `deprecatedGlyph`         | `▾ ▸ ⚠`                                                  | The marks in the tree.                                                                                                                                            |
| `methodTones`                                       | GET success, POST info, PUT/PATCH warning, DELETE danger | Chip colour per method: `neutral`, `info`, `success`, `warning`, `danger`.                                                                                        |

To keep the panel beside the conversation, name `openapi` under _Plugins > Panels docked in a sidebar_
(`pluginViews.dockedPanels`) in the client settings.

## Limits

- Only references inside the document are followed; a reference to another file is reported by `openapi_validate`
  (`external-ref`) and drawn as its name.
- A published panel is one frame of at most 64 KiB: long descriptions, schemas, examples and tables are cut to fit,
  and the tree shows a window of `panelRows` rows with ↑ / ↓ rows to page.
- Cookie parameters are listed but not part of the form or the curl command; multipart and file bodies are
  described, not built.
- A spec that is a single minified line with the version key past its first 8 KiB is not found by the scan; list it
  under `specs` or open it with `/openapi path`.
