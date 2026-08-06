# sypi-plumber

Query a huge JSON/CSV blob or a captured tool response as SQL and get back only
the rows you want, instead of dumping 20k lines of heavily nested JSON into
context. The source is ingested once into a normalized relational view stored
under `~/.sypi` (never the repo, never context); only the queried result set comes
back. That is the whole token saving — every op re-reads and revalidates that
file, so what is saved is context, not disk I/O.

One tool, `plumber`, with behaviors behind `op:`:

- `op: "load"` - ingest a source and make it the current table.
  - `path` (preferred): a file path. The blob stays on disk and never enters
    context - this is the token-optimal path, and pairs with netpeek-captured
    responses.
  - `data`: inline source text. Convenient, but the blob DOES enter context, so
    reserve it for small/medium inputs.
  - `format`: `json` | `csv` | `auto` (default `auto`, sniffs from the text).
  - `rootPath`: dotted path to the array/object to tabularize, e.g.
    `data.items`. Omit it to auto-detect the largest array-of-objects (so a
    `{ data: { items: [...] } }` envelope just works).
  - `name`: display name for the table (defaults to the filename).
- `op: "schema"` - list the current table's columns (with inferred types) and
  row count, so the model knows what to query without ever seeing the data.
- `op: "query"` - run a `sql` SELECT against the current table; returns the
  matching rows plus `matched` (total before LIMIT) and `truncated`.

Nested JSON objects flatten to dotted columns (`user.addr.city`); arrays and
over-deep subtrees become JSON-text cells so they stay queryable. CSV cells are
lightly coerced to number/boolean/null so `WHERE age > 30` works on text.

## Supported SQL

A small, strict, single-table subset (hand-rolled, no dependency):

```
SELECT ( * | col [AS alias] | FN(col|*) [AS alias] , ... )
[ FROM name ]                       -- accepted, ignored (one table per load)
[ WHERE expr ]                      -- = != < <= > >= LIKE IN IS [NOT] NULL, AND/OR/NOT, ( )
[ GROUP BY col , ... ]              -- with COUNT / SUM / AVG / MIN / MAX
[ ORDER BY col [ASC|DESC] , ... ]
[ LIMIT n [OFFSET m] ]
```

No JOIN, subquery, HAVING, or write statements; anything outside the grammar is
a clean parse error, never a silent misparse. Everything is deterministic with
zero LLM in the query path.

## Bounds

Sized for an 8GB ceiling and enforced on load: input capped at 64 MiB (checked
before the file is read), 200k rows, 512 columns, flatten depth 8. Query results
default to 1,000 rows and are hard-capped at 10,000, so a bare `SELECT *` can
never dump the whole table back into context.

## Design notes

- Imports only the extension API (`extensionStateDir`,
  `readAtomicStateObject`, `updateAtomicStateObject`).
- Exactly one registered tool; all behavior via `op:`.
- The loaded table is cached at `~/.sypi/plumber/current.json`,
  never the user's repo.
- Dependency-free. The JSON/CSV parsers, the SQL parser, and the query
  engine are all hand-rolled.
