# jardopi

jardopi is a personal [Pi](https://pi.dev) coding-agent setup: one repo bundling
69 independent extensions, declared under the `pi.extensions` key in the
package's `package.json`. Pi (`@earendil-works/pi-coding-agent`) is the host
and framework; jardopi is what's built on top of it.

The core rule behind the whole repo: never install or import someone else's
Pi extension. Every feature here — memory, LSP, permissions, subagents,
OAuth logins, the statusline — is rebuilt from scratch, on Pi's own platform
APIs (`pi.registerTool`, `ctx.ui.*`, native OAuth helpers), the same way you'd
import React rather than reimplement a rendering engine. Reading another
extension's source for ideas is fine; depending on it is not.

## Where to start

- **[Installation](getting-started/installation.md)** — install Pi, then
  install jardopi as a Pi package.
- **[Profiles](concepts/profiles.md)** — the one concept that determines
  everything else: which extensions load, which model runs, which
  permissions apply.
- **[Extensions reference](reference/extensions.md)** — what each of the 69
  extensions does.

## License

GNU General Public License v2. Derivatives stay open under GPLv2 — see the
[license](https://github.com/jardo5/jardopi/blob/master/LICENSE) for the full
terms.
