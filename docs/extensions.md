# Extensions, MCP, skills and the browser package

The core is a coding agent with file and command tools. Everything else is optional and
installed on purpose: packages (extensions), MCP servers and skills. Installation alone adds
nothing to a model request; a package's tools join a profile only when you select them, and every
tool has its own consent.

## Extensions

**Extensions** (`extensions.open`, palette) is the manager. It lists what is installed with its
state, and the catalog's packages that are not installed yet (`extensions.showCatalog`). The
bundled catalog holds `goal`, `memory`, `plan`, `search-fetch`, `notifications`,
`code-intelligence`, `subagents`, `reducer` and the optional `browser`.

1. Choose a catalog package (**Details**) or give the path of a local extension folder (**Review**).
2. Read the review: origin, version, digest, the permission declaration and the **unsigned**
   label. Packages run with full user access; managed permissions are not an OS sandbox.
3. **Install**. Editing the path discards the review.

**Update** goes through the same review and shows progress with drain and cancel. **Enable** and
**Disable** apply where `extensions.enableScope` says (`project`, `global` or `profile`).
**Remove** asks first (`extensions.confirmRemove`) and can keep or delete the package's data
(`extensions.purgeOnRemove` sets the default); the review names the data namespaces and discloses
command collisions with live commands. Plugin execution order and sidebar layout are edited in the
profile draft. The lifecycle rules are in [plugin lifecycle](plugin-lifecycle.md) and
[plugin installation](plugin-installation.md).

What an enabled package may add to the interface is described in [slots](slots.md#what-packages-can-do):
status segments, palette actions, slash commands (such as `/goal` or `/plan <text>`), views and
sidebar modules.

## MCP

**MCP servers** (`mcp.open`, also on the settings page) manages the servers a profile may use:

- A _command_ (stdio) server has a command line and environment variables. Values you type are
  stored by the runtime, kept out of approval and review text, and shown only as `value stored`.
- A _remote_ server uses HTTP(S) with destinations pinned and private addresses refused unless
  you allow them. Bearer tokens are supported; MCP OAuth is not.
- Connecting is explicit, and each server's tools are listed (`mcp.maxTools` at a time) and admitted
  one by one.
- **Resources and prompts.** A server's advertised resources and prompts are listed without
  reading anything. Reading a resource asks for an exact consent of its own; the output is stored
  and never sent to the model (**Read stored context output** shows it, labelled untrusted).
  Prompts you map become slash commands whose result lands in the composer for review
  (`mcpContext.insertPrompts`). While mappings load, or if they failed, an unknown slash message
  is held instead of reaching the model (`mcpContext.hold`).

See [permissions](permissions.md) and the [capability inventory](capability-support.md) for what
is and is not qualified.

## Skills

A skill is a folder with a `SKILL.md`. The runtime discovers skills in the declared roots (the
composer's `$` completes them from `composer.skillRoots`, default `.agents/skills`, relative to the
workspace) and a profile enables the ones it wants; the **Skills** page (`skills.open`) lists them
with their path and a preview (`skills.showPath`, `skills.previewLines`). A skill's metadata
grants no tool authority.

## Search and fetch

The optional [`@sypi/search-fetch`](../plugins/search-fetch/README.md) package gives the agent
`web.fetch` and `web.search`, each use consented, through the host network backend, with results
drawn as search and fetch cards (`search.*`). It needs no paid service; search needs an explicit
compatible endpoint.

## Browser package

The optional [`@sypi/browser`](../plugins/browser/README.md) package drives a locally installed
Chromium-family browser (Chrome, Chromium, Edge or Brave) headless over the DevTools protocol, with
a throwaway profile. Nothing is downloaded: if no engine is found `browser.open` says what to
install.

| Tool                 | What it does                                                   |
| -------------------- | -------------------------------------------------------------- |
| `browser.open`       | Open a URL and wait for the load event                         |
| `browser.read`       | The open page as Markdown plus up to 50 links (untrusted text) |
| `browser.screenshot` | A JPEG of the viewport or full page, drawn inline              |
| `browser.har`        | Write the visit's network activity to `.sypi/har/<name>.har`   |
| `browser.close`      | Close the page and stop the engine                             |

Every host the browser loads a document from needs its own approval (the same network
destinations as search and fetch; see **Network destinations**, `destinations.open`). HAR files hold
URLs, headers, timings and sizes with credential headers redacted and no response bodies; the
agent can also read a `.har` you attach to a prompt with its `har` tool, shown as a HAR card
(`har.*`).
