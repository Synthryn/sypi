# Extension index

Status: provisional.

The document behind the discoverable install path: the index of optional
extensions this project publishes. This file owns the document's format,
where copies of it live, how they layer, how a name resolves through it,
and what being listed does and does not mean. The install flow itself —
what an install writes and the refusals it states — is owned by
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
  "version": 1,
  "extensions": [
    {
      "name": "web",
      "extension": "sypi-web",
      "summary": "key-free web fetch and search, ssrf-safe",
      "extensionApi": ">=0.2 <0.3",
      "source": { "kind": "bundled", "path": "extensions/sypi-web" }
    }
  ]
}
```

`version` is the document's own on-disk shape integer, currently `1`. A
reader accepts exactly the versions it knows how to read; any other value
makes the copy malformed (§3). Changing the document's shape bumps the
integer, and migration branches on it — never on the product version — as
`state-layout.md` §5 requires of every on-disk artifact.

`extensions` holds the entries. Each entry:

| Field          | Meaning                                                    |
| -------------- | ---------------------------------------------------------- |
| `name`         | the short name a user installs by                          |
| `extension`    | the extension directory's name                             |
| `summary`      | one line, shown wherever entries are listed                |
| `extensionApi` | the range the packaged extension declares                  |
| `source`       | where the entry installs from, discriminated by its `kind` |

All five fields are required. Constraints:

- **`name`** is unique within a document; a reader resolving a duplicate
  takes the first entry carrying it. A name must not be source-shaped
  under §4's classification — a name that starts with `.`, is an absolute
  path, or carries a scheme would classify as a source and be unreachable
  by lookup.
- **`extension`** is the name the profile gate runs the extension under
  (`extension-api.md` §2), recorded so an install can do its gate
  bookkeeping before any code is on disk.
- **`extensionApi`** uses the range grammar of `extension-api.md` §4. It
  is recorded here so a listing can state compatibility without fetching
  anything, and it must agree with the range in the installed package's
  own manifest — the two are checked to agree, per that section.
- **`source`** takes one of two shapes:
  - `{ "kind": "bundled", "path": "<relative path>" }` — a path resolved
    against the product's own install root. The entry installs code that
    already shipped with the product; nothing is fetched.
  - `{ "kind": "remote", "spec": "<source spec>" }` — a source string
    handed to the package layer verbatim, in any form the direct-source
    path accepts (`extension-api.md` §5).

Every entry is optional by definition: an extension listed here is not in
the shipped default set, and the two lists never overlap
(`extension-api.md` §6).

## 2. Copies and precedence

At most three copies exist, read in order, later-wins:

1. the bundled default, resolved relative to the module that owns it
2. `<state root>/ext/index.json` in the global state directory
3. `<project override>/ext/index.json`, trust-gated

Roots and the override directory are as `state-layout.md` §1 and §3 name
them. A later readable copy replaces the whole document — layering never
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
is a discovery surface, not a safety registry — a broken copy degrades
discovery, never the session, and never widens what runs.

## 4. Name resolution

An install argument is classified before anything is looked up. An
argument that carries a source scheme (`npm:`, `git:`, `ssh://`,
`git://`, `http://`, `https://`), starts with `.`, or is an absolute path
is a source, taken verbatim; the index is never consulted. Anything else
is a name, looked up in the resolved document of §2.

A hit installs the entry's `source` through the flow `extension-api.md`
§5 specifies, exactly as if the user had typed that source themselves —
the index contributes the name-to-source resolution, the gate name, and the
exact `extensionApi` range persisted for later agreement checks. A miss is a
stated refusal naming the argument; it is never treated as a guess at a source.

## 5. What listing means

Installing an extension runs its code with the user's full privileges,
and the approval gate has no jurisdiction over extension code. That holds
identically for both install paths. An entry in this index is curated —
chosen, summarized, and pointed at a source — not audited: listing is not
a safety guarantee, and no install surface may present it as one. Any
surface that describes an entry's provenance says what the index actually
did, no more.

## 6. What moves

Hosting — where a published copy lives, how a refresh fetches it, and how
it is authenticated — is undecided and deliberately outside this file;
when it lands, it writes the global copy of §2 and adds no new layer.
Which entries the index carries is curation, not contract. The document
format (§1), the layering (§2), the fail-open rule (§3), and the
resolution rules (§4, §5) are the contract and are not expected to move.
