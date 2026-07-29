# sypi

sypi is a personal coding-agent setup: a hard fork of an upstream
coding-agent monorepo, vendored straight into this repo with no upstream
remote, plus 69 independent extensions of my own built on top and declared
under the `pi.extensions` key in the package's `package.json`.

The core rule behind the extensions: never install or import someone
else's ready-made extension. Every feature here — memory, LSP,
permissions, subagents, OAuth logins, the statusline — is rebuilt from
scratch, on the platform's own APIs (`pi.registerTool`, `ctx.ui.*`, native
OAuth helpers). Reading another extension's source for ideas is fine;
depending on it is not — the vendored core is the one exception, credited
under its own license rather than reimplemented.

## Where to start

- **[Installation](getting-started/installation.md)** — clone the repo and
  build it; there is nothing separate to install first.
- **[Profiles](concepts/profiles.md)** — the one concept that determines
  everything else: which extensions load, which model runs, which
  permissions apply.
- **[Extensions reference](reference/extensions.md)** — what each of the 69
  extensions does.

## License

MIT throughout — the vendored core keeps the permissive license it arrived
under, and everything built on top of it in this repo is MIT as well.

That is one license but two grants, under different copyright holders, and
[`LICENSE`](https://github.com/jardo5/sypi/blob/master/LICENSE) carries both
notices separately. Reuse anything here on the usual MIT terms; keep both
notices with it.
