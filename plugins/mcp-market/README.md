# MCP servers (optional)

`@sypi/mcp-market` is separately installed; core neither imports nor bundles it. It browses MCP
servers from the official MCP registry and a bundled curated list, and adds one to a workspace
config file after the person approves it. It makes no model calls and adds no prompt text beyond the
tool description.

## `/mcp-market` (aliases `/mcpm`, `/servers`)

| You type                | What happens                                   |
| ----------------------- | ---------------------------------------------- |
| `/mcp-market`           | Opens the panel on the server list             |
| `/mcp-market <search>`  | The same, searching for those words            |
| `/mcp-market installed` | Opens the servers this panel added to the file |

## The panel

- **Show**: Browse or Installed.
- **Browse**: a search field, a Category button that steps through the categories, and one card per server: name, description, badges
  (publisher, `stdio` or `http`, category, verified or unverified, install count when the registry
  gives one), the exact command line or URL an install adds, the variables or headers it needs, and the
  repository. A server whose listing cannot be turned into a launch (an argument with no value, an
  address with variables, an unsupported package type) says why instead of showing Install.
- **Install** shows the plan first: the file, the exact entry and the variable names. **Write to file**
  then asks the host for a `workspace.write`; the host shows the diff and asks, and the write is bound
  to the digest of the file as read (a file changed in between is refused, and so is a new file that
  appeared). Nothing is ever run at install time.
- **Installed**: each entry of the file with **Turn off** / **Turn on** and **Remove**, each an
  approved write. A server turned off is moved to the file's `x-sypi-disabled` key, which no tool reads.

## How an install reaches SyPi

The plugin cannot reach the runtime's MCP settings, which own their files. It writes the
`mcpServers` format other tools use (`command`/`args`/`env`, or `type`/`url`) into `.mcp.json`, which
**Profiles → Find other tools** (press `o`) already reads: the server arrives turned off, a bare command
such as `npx` is resolved to an absolute path, and nothing runs until you turn it on.

Secrets never touch the file. For a variable the server needs, only its name is written (with an empty
value) and the host's importer records the name as a credential reference; the value is entered in MCP
settings, which stores it in the credential store. A remote server's bearer token or OAuth sign-in is
done there too.

## Where servers come from

- **Official registry**: `GET <registry>v0.1/servers?search=…&limit=100`. A package becomes `npx -y
name@version` (npm), `uvx name==version` (PyPI) or `docker run -i --rm … image` (OCI); a remote with
  an `https` address (or `http` on this machine) is preferred over a package. Anything else is listed
  as not installable. Reads go through the host's network destination consent: run the palette action
  **Connect an HTTP API** for `https://registry.modelcontextprotocol.io/` once (or list the address under
  `destinations` in the package settings). Without it, only the bundled list is shown, with a notice.
- **Bundled list**: a dozen well-known servers (Filesystem, Memory, Fetch, Git, Playwright, GitHub,
  Sentry, Linear, Notion, …) that work offline.

A listing is _verified_ when it is in the bundled list, or the registry gives a repository and an
`active` status; the rest are _unverified_ and hidden unless `showUnverified` is on. That is a
heuristic about the listing, not a review of the code: read the entry before you install.

## Settings (package settings)

| Setting          | Default                                         | Meaning                                                                   |
| ---------------- | ----------------------------------------------- | ------------------------------------------------------------------------- |
| `registries`     | `["https://registry.modelcontextprotocol.io/"]` | Base URLs that serve `v0.1/servers` (mirrors, private)                    |
| `useRegistry`    | `true`                                          | Off leaves the bundled list only; no network                              |
| `categories`     | all                                             | Categories offered: files, dev, data, web, cloud, productivity, ai, other |
| `showUnverified` | `false`                                         | List servers the registry could not vouch for                             |
| `resultsShown`   | `8`                                             | Cards in the panel (1–20)                                                 |
| `timeoutSeconds` | `20`                                            | One registry request (1–110)                                              |
| `configPath`     | `.mcp.json`                                     | The workspace JSON file an install writes                                 |
| `destinations`   | set by the guided setup                         | Consented GET destinations                                                |

## The tool

`mcp_market_search` (read-only) takes `query`, `category`, `transport` (`stdio` or `http`) and `limit`,
and returns each server's name, description, publisher, category, transport, verified flag, source,
repository, install count (when known), needs, the line an install would add and why one cannot. It
installs and writes nothing.

## Limits

- Install counts exist only when a registry puts one in a listing's metadata; the official one
  does not today.
- Install writes JSON; a config file with comments or a different shape is refused, not rewritten.
- One page of up to 100 registry results per search; narrow the search rather than paging.

## Build and pack

```
pnpm run build && pnpm run pack
```
