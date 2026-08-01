# sypi-edit design

What this file settles: the union shape, the transaction guarantee with every
failure path named, the declared AST scope, and what evidence lets a kind ship. Per-kind resolvers are not
designed here - they are separately ticketed, and each inherits behaviour from a
working extension rather than being invented.

## 1. The union

```
edit({ edits: [ { kind, path, ... }, ... ] })
```

One flat array. `path` sits on each member rather than on a per-file wrapper.
That repeats `path` in the schema and costs bytes, and it is still the right
trade: the wrapper shape puts three levels of nesting between the model and the
common single-edit case, and a mis-nested `edits` key is a structural error that
no amount of description prevents. Grouping by path is done in code, where it
belongs, before the transaction opens.

Eight kinds:

| kind         | required beyond `path`        | picked when                          |
| ------------ | ----------------------------- | ------------------------------------ |
| `create`     | `content`                     | the file does not exist              |
| `rewrite`    | `content`                     | the whole file is being replaced     |
| `deleteFile` | -                             | the file is being removed            |
| `anchor`     | `anchor`, `text`              | one line changes                     |
| `range`      | `anchor`, `endAnchor`, `text` | a span of lines changes              |
| `insert`     | `anchor`, `text`              | lines are added and none removed     |
| `delete`     | `anchor`                      | lines are removed, the file stays    |
| `ast`        | `lang`, `pattern`, `rewrite`  | one structural change in many places |

Two of these are not in the original six-kind sketch. `delete` and `deleteFile`
were added because the six had no way to remove a line or a file, and a kind
that cannot be reached is the same defect class as the routing dead end this
tool exists to remove: the model would fall through to a shell command with no
transaction, no snapshot, and no receipt.

They are deliberately two kinds rather than one kind with an optional `anchor`.
An omitted optional field must never escalate a line delete into a file delete.
`delete` requires `anchor`, so the omission fails schema validation instead of
removing the file.

### Making a wrong kind hard, and cheap when it happens

The declared test model is not a frontier model, and a fat union is exactly what
a cheap model fumbles. Five defences, in the order they fire:

1. **Disjoint required fields.** Every member's required set differs, and each
   member is `additionalProperties: false`. `kind: "anchor"` carrying a
   `pattern`, or `kind: "create"` carrying an `anchor`, fails validation. A
   mis-picked kind is usually also a mis-shaped object, and the schema catches it.
2. **A mechanical decision table.** Stated once on the `edits` array, keyed on
   two facts the caller already has - whether the file exists, and what is being
   addressed. No judgement, so nothing to get wrong by taste.
3. **Existence beats the model's guess.** `create` and `rewrite` are the only
   pair with the same required fields, and the tie is broken in code by whether
   the file exists, never by the model (`routing.ts`).
4. **Auto-selection where it is unambiguous, refusal where it is not.** An
   absent file plus `rewrite` becomes a `create` - the whole file was supplied,
   so nothing is invented - and the receipt discloses the reroute. An absent file
   plus any fragment kind refuses, because guessing the rest of the file would be
   invention. `create` onto an existing file always refuses; it never overwrites.
5. **Every refusal carries the remedy.** `edit <path>: <what> - <action>`, with
   the kind that would have worked named in the text. This is the specific fix
   for the routing dead end: the old failure said `cannot read <path>` and named
   no tool that could create one.

Nothing is written before all of this has passed, so a wrong kind costs a turn
and no disk state.

### Schema cost

Serialized parameters: **4549 bytes**; **4730** with the tool name and
description. The three tools it replaces total **2862**. That is **+65%**, and
it is a real standing cost - the schema sits in the prefix of every turn.

It is worth it for three reasons that are not schema bytes: a call that today
costs a deferral round-trip (one tool call answering "use the other tool") is
one call here; a five-file change is one call and one tool result instead of
five; and the deferral path is the defect this tool was chartered to remove.
The budget is enforced (`EDIT_SCHEMA_BUDGET_BYTES`, asserted in `test.ts`) with
roughly one member of headroom, so a ninth kind has to be argued rather than
absorbed silently.

Cheapest available savings, already taken: `lang` is a JSON Schema `enum`
rather than a union of ten literals (402 bytes to 96, same validation), and the
decision table is stated once on the array rather than per member.

### What each kind inherits

- `anchor`, `range`, `insert`, `delete` - **sypi-hashline**, whole. The 8-hex
  line anchor, the exact-then-whitespace-relaxed match tiers, hard failure with
  a candidate table on ambiguity, `occurrence` as the disambiguator, `endAnchor`
  resolved at-or-after the start anchor, `@start`/`@end`, the fresh-anchor
  context window in the receipt, and the post-edit bracket and code-fence
  warnings. Eight archived tickets closed bugs in this resolver. It is not
  rewritten - it is lifted, with one change: it returns new content instead of
  calling `writeFileSync`, so the transaction owns the write.
- `create`, `deleteFile` - core `apply_patch` add-file and delete-file behavior
  semantics: parent directories created, refusing to add over an existing file,
  refusing to delete what is not there. The envelope format, the freeform patch
  parser, and the model gating do not survive; the gating is the root of the
  routing dead end.
- `rewrite` - hashline's full-range replace, minus the requirement to name
  anchors for a file being replaced wholesale.
- `ast` - **sypi-ast-edit**'s two-phase design and its injected process runner,
  with one required change (§3).

## 2. Transaction

Phases, in order. Nothing before phase 5 touches the tree.

1. **Group** edits by path, and reject a batch that mixes a whole-file kind with
   a fragment kind for the same path.
2. **Snapshot** each target: `lstat`, resolve symlinks, `stat`, read, hash.
3. **Route** each kind against existence (§1), applying reroutes and collecting
   refusals.
4. **Resolve** every anchor and every pattern, in memory, across every file. Any
   unresolved or ambiguous anchor aborts the whole call.
5. **Validate transaction shape**: one snapshot and at most one resolved change
   per target; malformed internal plans abort before any target is staged.
6. **Verify** that no source moved since phase 2, by re-reading and re-hashing.
7. **Stage** every new content into a sibling `.<name>.sypi-edit-<hex>.tmp`,
   fsynced, with the original's permission bits restored explicitly.
8. **Commit** by `rename` in order, then fsync each touched directory. A
   rollback also fsyncs every directory it restored.

### The guarantee, stated exactly

**Per-file atomicity.** A write lands by same-directory rename over a file that
was fully written and fsynced first. No reader ever sees a half-written file,
and a crash cannot corrupt one.

**Not cross-file atomicity.** Renames happen one after another. There is no
filesystem primitive that makes five renames one operation, and calling this a
transaction without saying so would be a lie.

### Failure paths

| failure                            | when                                   | result                                                                         |
| ---------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------ |
| schema validation                  | malformed call                         | nothing read, nothing written                                                  |
| routing refusal                    | kind impossible for what is on disk    | nothing written; message names the kind that works                             |
| anchor unresolved or ambiguous     | phase 4, any file                      | whole call aborts; candidates returned                                         |
| `dangling-symlink`, `symlink-loop` | phase 2                                | aborts; remedy names the real file                                             |
| `not-a-regular-file`               | phase 2, path is a directory or device | aborts                                                                         |
| `unreadable`                       | phase 2                                | aborts                                                                         |
| `concurrent-modification`          | phase 6, file changed under the call   | aborts; nothing written; caller re-reads                                       |
| `invalid-transaction`              | phase 5, duplicate/missing target plan | aborts before staging; report package bug                                      |
| `stage-failed`                     | phase 7                                | every staging file discarded; **no target touched at all**                     |
| `commit-failed`                    | phase 8, a rename fails                | earlier renames rolled back from the snapshot; tree as it was; staging cleaned |
| `rollback-failed`                  | phase 8, and the rollback also fails   | each stranded file named with the path its pre-edit bytes were dumped to       |

**File three of five fails.** Files one and two are already committed. Their
pre-edit bytes are in the snapshot, so they are staged and renamed back, in
reverse order; a file that phase 8 had created is rolled back by removing it.
Files four and five were never renamed - their staging files are discarded. The
tree ends as it started and the call reports `commit-failed`. If a rollback
rename itself fails, that file's original bytes are written into the recovery
directory and the error names every stranded path and its recovery copy, so the
failure is loud and manually recoverable rather than silent.

**Crash mid-apply.** Staging files are orphaned - harmless, and swept by name
(`isStagedLeftover`). Targets not yet renamed are untouched. Targets already
renamed hold complete, valid content. So: a crash cannot corrupt a file, and it
can leave a subset of a multi-file edit applied. Both halves of that sentence
are the guarantee.

### Symlinks, modes, ownership, hard links

- **Symlinks are written through, not over.** Renaming onto a symlink replaces
  the link with a regular file. The link is resolved first and the real file is
  the one staged and renamed; the link survives. The receipt discloses it.
  A dangling link refuses - there is no file to edit and inventing one silently
  would be a create the caller did not ask for.
- **Modes are preserved explicitly.** The staging file is `chmod`ed to the
  original's permission bits, because passing a mode to `open` lets the umask
  mask it off. A new file keeps the umask default, deliberately - it inherits
  nothing.
- **Ownership changes.** Rename replaces the inode, so a file owned by another
  user becomes owned by this process's user. It cannot be prevented without
  privileges, so it is detected and warned rather than hidden.
- **Hard links break.** Rename gives the path a new inode; other names for the
  old inode keep the old content. Detected via `nlink` and warned.

### Content hashes

Two levels, deliberately not one:

- **Within a call**, every source is re-hashed immediately before staging.
  A file that changed since it was read is a `concurrent-modification` abort.
  This is free and always on.
- **Across turns**, the line anchor already is content addressing: a changed
  line changes its hash and the edit fails on the anchor. That covers the six
  line-addressed kinds without a byte of schema. The two whole-file kinds have
  no anchor, so they take an optional `expectSha`, which an earlier edit receipt
  supplies (every receipt returns the post-commit sha per path).

Honest limit: a `rewrite` or `deleteFile` issued without `expectSha` against a
file changed since it was read is caught only by the unread-file correctness
gate, not by this layer.

## 3. AST scope

- **Parser: `ast-grep`**, invoked as an external binary through the injected
  runner. The `sg` alias still resolves but now warns that it is deprecated, so
  `ast-grep` is the name used and `sg` is a fallback only.
- **Version: 0.45.0 minimum**, refused below rather than assumed compatible -
  pattern semantics and the JSON stream shape have both moved between minors.
  Honest caveat: this pins what is accepted, not what ships. The binary is the
  user's until the vendoring pattern already used for other tools extends here.
- **Languages, declared explicitly:** `ts`, `tsx`, `js`, `jsx`, `python`,
  `rust`, `go`, `java`, `c`, `cpp`. The list is what the benchmark covers, not
  what the binary happens to accept. Anything else is refused by the schema
  itself, and `unsupportedLanguageMessage` names `kind:range` as the text
  alternative.
- **Writes go through the transaction.** The current extension applies rewrites
  with `--update-all`, which writes to disk itself and would bypass staging
  entirely. That must change: the rewrite runs in preview mode, per-file
  replacements come back as JSON, they are applied in memory, and the same
  staged-write commit path writes them. Without this, `ast` has none of §2's
  guarantees.

### Parse failure

A tree-sitter parser always returns a tree; a syntax error surfaces as `ERROR`
nodes rather than a failed parse. So "parse failure" is defined here as any of:

1. the pattern itself does not parse - refuse, and never retry as a literal
   string search;
2. the parser exits non-zero - refuse with its stderr;
3. a target file contains `ERROR` nodes - refuse.

Case 3 is detected by a preflight probe: an inline rule matching `kind: ERROR`
over the target files, verified against 0.45.0. One unparseable file aborts the
whole call, since the call is atomic anyway, and the message names the file, the
line, and `kind:range` as the way to edit it as text.

**There is no text fallback, at all.** An edit tool that quietly degrades to
string replacement when the parse fails corrupts code that only looked
structural, and does it silently. Refusing is worse UX and better behaviour.

Stated limit so the probe is not read as more than it is: `ERROR` nodes catch
structural corruption, not every syntax error. Tree-sitter recovers from many
mistakes - an unclosed block at end of file parses clean - so a file can be
invalid to its real compiler and still pass this probe. The probe is a floor.

## 4. What may ship

A kind is registered only when a recorded measurement says it is correct, and
`enablement.ts` is the only thing that decides it. It reads results archived
under the state directory - outside any repository, never committed - and takes
the newest one that names a kind as that kind's verdict. Green is every case
correct with no wrong-kind pick, on the model the caller requires; `exact` is
reported but not demanded, since the scorer counts a whitespace-only difference
as a pass and reporting the tier is its job, not this gate's. Unmeasured,
non-green, measured on another model, and measured at another commit all mean
disabled, and there is deliberately no enabled-with-a-warning state - a warning
still ships the kind.

It never triggers a run. A benchmark spends credits and depends on a model, so
putting one anywhere near the decision to ship would make shipping cost money
and vary by weather; the archive is a record of a measurement a human chose to
take. A malformed or impossible result authorises nothing and is reported, which
is the fail-closed half of the seeding rule rather than the skip-and-continue
half.

Read against the one measurement recorded so far, every kind is disabled. That
run scored the union shape rather than the kinds - it has no per-kind numbers at
all - so it cannot authorise anything, and the gate says so instead of implying
silence means fine.

## 5. Not in this pass

Tool registration and the card renderer. The domain stays out of the runtime
manifest until they land, and `test.ts` grows its harness mock-loop assertion
when there is a registered tool to drive. Registration is what calls
`enablement.ts`; until it exists the gate is asserted by `test.ts` and by
nothing else.

Landed since: the per-kind resolvers (`resolvers.ts`, `ast-resolve.ts`), the
batch that runs §2's phases one to four over a whole call (`apply.ts`), and the
deterministic fixture gate (`test/edit-benchmark.test.ts`). Its five fixtures
cover single-line, in-function, new-file, new-method, and multi-file edits;
they replay recorded calls through the real edit path and score the resulting
tree exactly, including missing and extra files. It makes no model or network
call. A live comparison remains a separate owner-authorized measurement, so no
current result supports the round-trip argument in §1.
