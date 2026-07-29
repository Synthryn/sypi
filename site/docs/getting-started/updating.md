# Updating

```bash
git pull                          # or: git checkout <tag-or-commit>
npm install
npm run build:packages
```

There is no separate package to reconcile — the vendored core and every
extension update together, in one clone.

Updating never touches your user config or profile edits (see
[Config sync](installation.md#config-sync)) — only the repo's own code.
