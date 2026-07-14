# Extensions map

Reference archive of the extension catalog. The authoritative **install list** is
now the `pi.extensions` array in [`package.json`](../package.json) (T-081 — Pi
packaging replaced the old `extensions.json` + `jardopi` CLI). This file preserves
the design metadata that catalog carried — build **tier** (rough dependency order)
and each extension's **core** modules — which the `pi` manifest has no place for.

All 32 extensions ship. Runtime npm deps are installed automatically by Pi when it
installs the package (`npm install --omit=dev` in the clone); the host libraries
(`@earendil-works/*`, `typebox`) come from `peerDependencies` and are aliased to the
host install, never bundled.

| Extension                 | Tier | Core modules used                        | Runtime deps                        | Notes                                     |
| ------------------------- | ---- | ---------------------------------------- | ----------------------------------- | ----------------------------------------- |
| jardopi-anthropic-billing | 1    | paths                                    | @anthropic-ai/sdk                   |                                           |
| jardopi-cc-seed           | 1    | —                                        | —                                   | optional                                  |
| jardopi-effort            | 1    | profile, paths                           | —                                   |                                           |
| jardopi-goal              | 1    | paths                                    | —                                   |                                           |
| jardopi-hashline          | 1    | —                                        | —                                   |                                           |
| jardopi-profile           | 1    | profile, paths                           | —                                   | seeds personal/work profiles + state.json |
| jardopi-prompt            | 1    | caveman, profile                         | —                                   |                                           |
| jardopi-rtk               | 1    | rtk, paths                               | —                                   |                                           |
| jardopi-statusline        | 1    | usage, profile, paths                    | —                                   | ships the `maple` theme                   |
| jardopi-checkpoint        | 2    | paths                                    | —                                   |                                           |
| jardopi-compaction        | 2    | paths                                    | —                                   |                                           |
| jardopi-memory            | 2    | paths                                    | fastembed, sqlite-vec               |                                           |
| jardopi-permissions       | 2    | perm-client, profile, paths              | —                                   | seeds readonly/default/git rulesets       |
| jardopi-redact            | 2    | secrets, paths                           | —                                   |                                           |
| jardopi-scratch           | 2    | paths                                    | —                                   |                                           |
| jardopi-ask               | 3    | —                                        | —                                   |                                           |
| jardopi-bash-timeout      | 3    | —                                        | —                                   |                                           |
| jardopi-codegraph         | 3    | paths                                    | —                                   |                                           |
| jardopi-mcp               | 3    | profile, paths                           | —                                   |                                           |
| jardopi-skills            | 3    | profile, paths                           | —                                   |                                           |
| jardopi-slashguard        | 3    | —                                        | —                                   |                                           |
| jardopi-tool-pair-guard   | 3    | —                                        | —                                   |                                           |
| jardopi-web               | 3    | profile, paths                           | @extractus/article-extractor, unpdf |                                           |
| jardopi-applypatch        | 4    | —                                        | —                                   |                                           |
| jardopi-ast-edit          | 4    | —                                        | —                                   |                                           |
| jardopi-atlassian         | 4    | oauth-code, oauth-device, profile, paths | —                                   |                                           |
| jardopi-code-intel        | 4    | paths                                    | —                                   |                                           |
| jardopi-fff               | 4    | —                                        | —                                   |                                           |
| jardopi-sessions          | 4    | paths                                    | —                                   |                                           |
| jardopi-subagents         | 4    | perm-client, paths                       | —                                   | bundles the 14-role `agents/` roster      |
| jardopi-view              | 4    | markdown                                 | —                                   |                                           |
| jardopi-xai-oauth         | 4    | oauth-device, paths                      | —                                   |                                           |

**Self-seeding on first session (formerly done by `jardopi install`):**

- `jardopi-profile` seeds `~/.pi/agent/jardopi/profiles/{personal,work}.json` + `state.json`.
- `jardopi-permissions` seeds `~/.pi/agent/jardopi/permissions/{readonly,default,git}.jsonl`.
- `jardopi-statusline` installs the `maple` theme into `~/.pi/agent/themes/`.

All are idempotent and never overwrite an existing file (L3).
