# jardopi-swagger

Query an OpenAPI/Swagger spec without pouring the whole document into context. One
tool (`swagger`), behaviors via `op:`: `load` fetches a spec by `url` or `path` (or,
with `discover:true`, treats `url` as a base and auto-resolves the spec via an RFC 8631
`service-desc`/`describedby` `Link` header, else the `/openapi.json`, `/openapi.yaml`,
`/swagger.json` conventions) and
normalizes Swagger 2.0 / OpenAPI 3.0 / 3.1 down to a single 3.1 shape (via
`@scalar/openapi-parser`'s `normalize` + `upgrade` + `validate`), so every later query
is version-agnostic - `definitions` and `components/schemas`, body params and
`requestBody`, `nullable` and type-arrays all read the same. Then `list-endpoints`
(tag filter + pagination), `describe-endpoint`, `get-schema`, `search`, `list-schemas`,
and `list-security` answer questions cheaply: list ops return names and summaries only,
and detail ops resolve `$ref` exactly one level, emitting deeper refs as links - which
keeps output compact and makes circular schemas safe (a link is never followed). The
fetch is hardened against SSRF/LFI: http(s) only, host-pinned across redirects,
size-capped, and external/`file:` `$ref`s are refused unless you pass
`allowExternalRefs`. The normalized doc is cached at
`~/.pi/agent/jardopi/swagger/` (L3 - never in a repo), keyed by source and etag with a
TTL and a `refresh` op.
