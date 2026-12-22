# API mock

The plugin serves a local mock HTTP
server from an OpenAPI 3 or Swagger 2 spec of your workspace (json or yaml), so a client you are building (or
the agent) can call the API before it exists, and shows every request the mock answered.

The server runs as a job in the Jobs tray (the tray's stop ends it), listens on `127.0.0.1` only unless the
`host` setting says otherwise, and stops when the plugin process ends. It never writes a file in your project.

## Install

```sh
sypi --plugin install api-mock
```

Or open `/plugins` in a session, choose **API mock**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                   | What it does                                                                                                                                                                                                                                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/mock`                   | The request log panel: status chips (running, address, spec, routes, requests), Start/Stop/Restart, Refresh, Clear, Copy URL, the settings in force, the overrides file's state, and a table of the newest requests (`#`, time, method, path, status, ms). Choose a request to see its headers and request and response bodies. |
| `/mock start [spec file]` | Serves the named spec (else the `spec` setting, else the first spec the scan finds). `stop`, `restart` and `clear` do what they say. A bare path to a spec file starts it too (the context menu item **Serve as a mock API** on a file path).                                                                                   |
| `mock.start`              | The model starts the server (optional `spec` and `port`); the result is the base URL and every route with its full path. Starting a running server is a no-op that says where it listens.                                                                                                                                       |
| `mock.stop`               | Stops the server; the log stays until the next start.                                                                                                                                                                                                                                                                           |
| `mock.requests`           | Read-only. The log newest first (`#id METHOD path status time`), filtered by `method` and `path`, or one request in full by `id`: headers (credentials replaced by `[redacted]`) and both bodies.                                                                                                                               |

## How a request is answered

1. The route is the operation whose method and path template match (static segments beat `{params}`). The
   first server's path (`https://api.dev/v1` gives `/v1`) is the mount point unless `useServerPath` is off. An
   unknown path is `404`; a known path with another method is `405`; a cross-origin preflight is `204` only when `cors` is on.
2. The status is the lowest `2xx` the operation documents (else `default` as 200, else the first listed). A request
   header `x-mock-status: 404` picks another status (the documented response for it, else `default` for an
   error, else an empty body).
3. The body is the response's example when the spec has one (`examples: spec`, the default), else a value made
   from the schema: `enum`/`const`, formats (`date-time`, `uuid`, `email`...), `minimum`/`maximum`,
   `minLength`/`maxLength`, `allOf` merged, the first `oneOf`/`anyOf`, `arrayItems` items per array. With
   `examples: schema` examples and defaults are ignored and everything is made. The content type follows the
   request's `Accept`, else JSON.
4. Generated values come from the `seed` and the route: the same seed gives the same answer every time, a
   different seed a different one. The latency/error draws use the seed too, so a run repeats.
5. Latency is `latencyMs` plus up to `jitterMs` drawn per request. `errorRate` percent of requests get
   `errorStatus` and a JSON body naming the injection; the log marks them.

## Per-route overrides

`overridesFile` (default `.sypi/api-mock.json`, inside the workspace) is read again whenever it changes; a
broken edit keeps the last good file and the panel says what is wrong.

```json
{
  "*": { "delayMs": 50 },
  "GET /pets/{petId}": {
    "status": 404,
    "body": { "error": "gone" },
    "headers": { "X-Why": "demo" }
  },
  "POST /webhooks": { "status": 202, "body": "queued", "errorRate": 25 }
}
```

Keys are `METHOD /path` as the spec writes it, or `*` for every route; a key the spec lacks adds a route.
Fields: `status` (100-599), `body` (a string goes out as it is, anything else as JSON), `headers`, `delayMs`
and `errorRate` (whole numbers). A route's own values win over `*`, which wins over the settings.

## Settings

Settings > Plugins tab > Package settings > API mock settings; every field is optional. A running server picks up changed
settings at the next `/mock` use or tool call; `host` and `port` apply at the next start.

| Setting                                              | Default                                      | Meaning                                                                                                                             |
| ---------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `enabled` / `modelTool`                              | `true` / `true`                              | Turn the plugin off; whether the model may use the three tools.                                                                     |
| `spec`                                               | `""`                                         | The spec file served (workspace-relative); empty uses the scan.                                                                     |
| `discoverNames` / `discoverDepth` / `excludeFolders` | openapi, swagger names / `4` / build folders | Which files the scan looks at, how deep, which folders it skips.                                                                    |
| `maxSpecBytes`                                       | `4000000`                                    | Largest spec read.                                                                                                                  |
| `host` / `port`                                      | `127.0.0.1` / `0`                            | Where it listens; `0` picks a free port.                                                                                            |
| `useServerPath`                                      | `true`                                       | Mount under the first server's path.                                                                                                |
| `examples`                                           | `spec`                                       | `spec`: the spec's examples first. `schema`: always made from the schema.                                                           |
| `seed` / `arrayItems`                                | `1` / `2`                                    | The generator's start and the items in a generated array.                                                                           |
| `latencyMs` / `jitterMs`                             | `0` / `0`                                    | Delay per request, plus up to this much more.                                                                                       |
| `errorRate` / `errorStatus`                          | `0` / `500`                                  | Percent of requests answered with an injected error, and its status (400-599).                                                      |
| `cors`                                               | `false`                                      | Off: no cross-origin headers, so a web page cannot read mock responses. On: preflight answers and `access-control-allow-origin: *`. |
| `overridesFile`                                      | `.sypi/api-mock.json`                        | The per-route overrides.                                                                                                            |
| `logKeep` / `bodyBytes`                              | `200` / `4000`                               | Requests kept and bytes of each body kept.                                                                                          |
| `panelRows` / `bodyChars`                            | `15` / `1500`                                | Requests in the table (up to 32) and characters of a body in the panel.                                                             |
| `hostJobs`                                           | `true`                                       | Show the server and its request lines in the Jobs tray.                                                                             |

## Limits

Request bodies are not validated against the spec. `Accept` is matched in the order written (no `q` weights).
Only specs in the workspace are served. Bodies over 1 MB are refused with `413`.
