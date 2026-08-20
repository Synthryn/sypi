# Extension index

Status: provisional.

The document behind the discoverable install path: the index of optional
extensions this project publishes. This file owns the document's format,
where copies of it live, how they layer, how a name resolves through it,
and what being listed does and does not mean. The install flow itself, including
what an install writes and the refusals it states, is owned by
`extension-api.md` §5; the direct-source path specified there never
consults this document at all.

No registry is hosted yet. The bundled copy is the only distribution
today. Hosting changes how a copy arrives, not what it contains: the
format and resolution rules here are the contract a hosted index serves
when it exists, which is why they are fixed now.

## 1. Document format

An index is a single JSON object:

```json
{
  "version": 2,
  "extensions": [
    {
      "name": "web",
      "extension": "sypi-web",
      "summary": "key-free web fetch and search, ssrf-safe",
      "extensionApi": ">=0.5 <0.6",
      "source": { "kind": "bundled", "path": "extensions/sypi-web" },
      "requirements": [{ "kind": "system-tool", "name": "npm" }],
      "official": true,
      "core": true,
      "tokenCost": 145,
      "category": "agent-core",
      "tags": ["web", "fetch", "search"],
      "homepage": "https://example.test/sypi-web",
      "docs": "https://example.test/sypi-web/README.md",
      "repository": "https://example.test/sypi",
      "author": "Synthryn",
      "license": "MIT"
    }
  ]
}
```

`version` is the document's own on-disk shape integer, currently `2`. A
reader accepts exactly the versions it knows how to read; any other value
makes the copy malformed (§3). Changing the document's shape bumps the
integer, and migration branches on it, never on the product version, as
`state-layout.md` §5 requires of every on-disk artifact. A version 1 copy
is an unknown version to a v2 reader; the seeder migrates it to v2 in
place, preserving every v1 field, so a state copy seeded by an older
product survives the bump with its edits intact.

`extensions` holds the entries. Each entry:

| Field          | Meaning                                                                                    | Required |
| -------------- | ------------------------------------------------------------------------------------------ | -------- |
| `name`         | the short name a user installs by                                                          | yes      |
| `extension`    | the extension directory's name                                                             | yes      |
| `summary`      | one line, shown wherever entries are listed                                                | yes      |
| `extensionApi` | the range the packaged extension declares                                                  | yes      |
| `source`       | where the entry installs from, discriminated by its `kind`                                 | yes      |
| `requirements` | external requirements disclosed before install                                             | yes      |
| `official`     | the release contract, `true` only                                                          | no       |
| `core`         | the entry's extension also ships in the product's bundled default tier                     | no       |
| `tokenCost`    | measured model-context delta per request; the listing-time value for a not-installed entry | no       |
| `category`     | one grouping label for search and listing                                                  | no       |
| `tags`         | keywords for search and grouping                                                           | no       |
| `homepage`     | project home URL                                                                           | no       |
| `docs`         | documentation URL                                                                          | no       |
| `repository`   | source repository URL (npm-sourced entries; feeds the deterministic npm→git fallback)      | no       |
| `author`       | package author disclosure                                                                  | no       |
| `license`      | package license disclosure                                                                 | no       |

An entry listed outside the index, meaning a source installed directly, derives
its tags from the package's declared `sypi.tags` and npm keywords when the
board synthesizes its row.

Constraints:

- **`name`** is unique within a document; a reader resolving a duplicate
  takes the first entry carrying it. A name must not be source-shaped
  under §4's classification. A name that starts with `.`, is an absolute
  path, or carries a scheme would classify as a source and be unreachable
  by lookup.
- **`extension`** is the name the profile gate runs the extension under
  (`extension-api.md` §2), recorded so an install can do its gate
  bookkeeping before any code is on disk.
- **`extensionApi`** uses the range grammar of `extension-api.md` §4. It
  is recorded here so a listing can state compatibility without fetching
  anything, and it must agree with the range in the installed package's
  own manifest. The two are checked to agree, per that section.
- **`source`** takes one of two shapes:
  - `{ "kind": "bundled", "path": "<relative path>" }`: a path resolved
    against the product's own install root. The entry installs code that
    already shipped with the product; nothing is fetched.
  - `{ "kind": "remote", "spec": "<source spec>", "integrity": "<hash>" }`:
    a source string handed to the package layer, in any form the
    direct-source path accepts (`extension-api.md` §5). `spec` is either
    `npm:<name>@<exact>` or `git:<host>/<path>@<ref>`. `integrity`
    records, for an npm source, the sha512 of the decompressed tarball.
    the tar stream, whose bytes are platform-stable where the gzip
    wrapper is not, or the 40-hex commit sha a git ref must resolve
    to, and is verified at install: the fetch result must match,
    failing closed on any mismatch.
- **`requirements[]`** entries are `{ "kind", "name" }`. Kinds:
  `external-account`, `api-key`, `token`, `password`, `system-tool`, and
  `runtime`: the last covers a node version, a native binary, or an MCP
  server the entry needs.
- **`official: true`** is the release contract: an exact npm spec with a
  sha512 integrity, or a git spec with a ref and a full commit sha, a
  bounded extension-api range, and the matching system-tool requirement.
  Anything else fails closed and the entry is never advertised.
- **`search`** matches an entry by `name`, `summary`, `category`, and
  `tags`; every whitespace-separated query term must appear in at least
  one of those fields, case-insensitively.

Behavior that is core in the `extension-api.md` §6 sense, compiled into a
product package, never lists here. Extension packages that ship in the
product's bundled default tier may list: `core: true` marks such an entry
so the shipped set is discoverable from the same document. The flag is a
listing annotation, not the selector. The product build stages the
bundled tier from its own package tier, and that staging alone decides
what ships and loads. The annotation is one-directional: an entry without
it makes no claim either way, so a reader must not present a bare entry
as necessarily requiring an install before it runs.

## 2. Copies and precedence

At most three copies exist, read in order, later-wins:

1. the bundled default, resolved relative to the module that owns it
2. `<state root>/ext/index.json` in the global state directory
3. `<project override>/ext/index.json`, trust-gated

Roots and the override directory are as `state-layout.md` §1 and §3 name
them. A later readable copy replaces the whole document. Layering never
merges entries, because a merge would let a stale global copy resurrect an
entry a later copy deliberately dropped.

The bundled copy is seeded to the global path on session start, write-only
when absent, under `state-layout.md` §4's seeding rules. When a hosted
registry exists, a refresh writes the global copy in this same format and
changes nothing else: seeding, layering, and the project override's last
word all hold unchanged.

## 3. Malformed copies

A copy that is absent, unreadable, not valid JSON, not matching §1's
shape, or carrying an unknown `version` contributes nothing, and the other
layers answer. This is never fatal and fails open deliberately: the index
is a discovery surface, not a safety registry. A broken copy degrades
discovery, never the session, and never widens what runs. A version 1
copy is an unknown version here; migrating it is the seeder's job (§1),
not the reader's.

## 4. Name resolution

An install argument is classified before anything is looked up. An
argument that carries a source scheme (`npm:`, `git:`, `ssh://`,
`git://`, `http://`, `https://`), starts with `.`, or is an absolute path
is a source, taken verbatim; the index is never consulted. Anything else
is a name, looked up in the resolved document of §2.

A hit installs the entry's `source` through the flow `extension-api.md`
§5 specifies, exactly as if the user had typed that source themselves,
the index contributes the name-to-source resolution, the gate name, and the
exact `extensionApi` range persisted for later agreement checks. A miss is a
stated refusal naming the argument; it is never treated as a guess at a source.

## 5. What listing means

Installing an extension runs its code with the user's full privileges,
and the approval gate has no jurisdiction over extension code. That holds
identically for both install paths. An entry in this index is curated,
chosen, summarized, and pointed at a source. It is not audited: listing is not
a safety guarantee, and no install surface may present it as one. Any
surface that describes an entry's provenance says what the index actually
did, no more. `integrity` narrows but does not close that gap: it pins the
artifact a listed source must deliver, it does not vouch for the code
inside it.

## 6. What moves

Hosting, including where a published copy lives, how a refresh fetches it, and
how it is authenticated, is undecided and deliberately outside this file;
when it lands, it writes the global copy of §2 and adds no new layer.
Which entries the index carries is curation, not contract. The document
format (§1), the layering (§2), the fail-open rule (§3), and the
resolution rules (§4, §5) are the contract and are not expected to move.

**Usage statistics.** Statistics (download counts, stars) are a document
property, never a per-display fetch. A hosted registry's refresh, when it
exists, writes the global copy including statistics, ahead of any display;
the board never phones out. Whether the picker shows statistics is gated by
the profile setting `catalog.showStats` (default off), and offline mode
blocks refresh. Adding statistics fields to an entry changes the document's
shape and bumps the version integer per §1.
