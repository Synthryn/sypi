# @synthryn/sypi-storage-sqlite-node

SQLite storage backend for `@synthryn/sypi-agent-core` sessions. Provides the
`node:sqlite` adapter, an injected synchronous-runtime adapter used by Bun, and
the shared session repo/storage implementation (`SqliteSessionRepo`, migrations,
materialized views). Runtime selection stays with the host; this package owns
the single async storage contract layered over the selected handle.
