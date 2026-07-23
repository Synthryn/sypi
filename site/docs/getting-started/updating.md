# Updating

```bash
pi update --extensions                          # reconcile installed packages to their configured git refs
pi update --all                                  # the above, plus update Pi itself
pi install git:github.com/jardo5/jardopi@<ref>   # move to a specific tag or commit
```

Re-running `pi install` also reconciles the clone.

Updating never touches your user config or profile edits (see
[Config sync](installation.md#config-sync)) — only the extension code itself.
