# Database

The plugin lets the model look at a database and, with your approval, change it. Connections are SQLite files (read with Node's own `node:sqlite`, nothing to install) and Postgres or MySQL servers (through the `psql` and `mysql` command-line clients you already have; nothing is downloaded).

## Install

```sh
sypi --plugin install database
```

Or open `/plugins` in a session, choose **Database**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface      | What it does                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `db.schema`  | With no `table`: every table and view with its columns. With `table`: its columns (type, null, default, key), indexes, foreign keys and constraints. `filter`, `limit`, `offset` page the list.                                 |
| `db.query`   | ONE read statement (`SELECT`, `WITH`, `VALUES`, `SHOW`, `EXPLAIN`, `DESCRIBE`, and the SQLite read pragmas), returned as a table page. Read-only is enforced twice (below).                                                     |
| `db.execute` | ONE statement that changes data or structure. **Every call asks you first and shows the exact statement**; no session or saved grant covers a later call. Refused on a connection with `readOnly: true`. Reports rows affected. |
| `/db`        | A panel: the connections, the tables (click one for its columns, keys and a preview), a query box (Enter runs it, **Next rows** / **Previous rows** page). `/db <connection>` switches, `/db <SELECT ...>` runs a query.        |

## Read-only is checked twice; a read-only role is the real protection

Connect with a role that can only read, because no list of dangerous functions is complete. For
PostgreSQL:

```sql
CREATE ROLE reader LOGIN PASSWORD 'choose one';
GRANT CONNECT ON DATABASE app TO reader;
GRANT USAGE ON SCHEMA public TO reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO reader;
```

A `readOnly` connection that logs in as a superuser refuses `db.query`.

`db.query` refuses anything that is not a single read statement: a second statement, `INSERT`/`DELETE`/DDL/`SET`/`BEGIN`/`COPY`, a data-changing `WITH`, `SELECT ... INTO`, MySQL `INTO OUTFILE` and `/*! */` comments, a backslash outside a string (so no `psql`/`mysql` client command can ride along), and a few server-side functions that act outside a transaction (`pg_terminate_backend`, `set_config`, `dblink_exec`, ...). Strings, quoted names and comments are blanked before the check, so words inside them do not count.

That check is the first guard. The second is the database's own read-only mode, which does not trust the text:

- SQLite: the file is opened with `readOnly`; a write fails inside SQLite.
- Postgres: the session runs with `default_transaction_read_only=on` and the statement runs inside `BEGIN READ ONLY ... ROLLBACK`.
- MySQL: the session starts with `SET SESSION TRANSACTION READ ONLY`.

The statement goes to `psql`/`mysql` as a command-line argument (never a script on stdin), so a `\` meta-command cannot be smuggled in.

`db.execute` also takes exactly one statement, so what you approve is all that runs. SQLite creates no file: a path that does not exist is an error.

## Package settings

Set under Settings → Plugins → Package settings (the form takes the connections as one line of JSON; a profile file may hold the list itself); every field is optional.

```json
{
  "connections": [
    { "id": "app", "kind": "sqlite", "path": "data/app.db" },
    {
      "id": "warehouse",
      "kind": "postgres",
      "host": "db.internal",
      "port": 5432,
      "database": "analytics",
      "user": "reader",
      "passwordFile": "~/.config/sypi/warehouse.pw",
      "readOnly": true,
      "ssl": "require"
    }
  ],
  "defaultConnection": "app"
}
```

| Setting                                     | Meaning                                                                                                                                                  | Default          |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `connections[]`                             | `id`, `kind` (`sqlite`, `postgres`, `mysql`), then `path` (SQLite; relative to the workspace) or `host`, `port`, `database`, `user`                      | none             |
| `connections[].passwordSecret`              | Use the password entered in Settings for this connection id (wins over `passwordFile`)                                                                   | false            |
| `connections[].passwordFile`                | A file holding only the password (absolute or `~/`); it must not be readable by group or others. Empty: the client's own lookup (`.pgpass`, `~/.my.cnf`) | empty            |
| `connections[].readOnly`                    | Refuse `db.execute` on this connection                                                                                                                   | false            |
| `connections[].ssl`                         | `default`, `require` or `disable` (`PGSSLMODE`, `--ssl-mode`)                                                                                            | default          |
| `defaultConnection`                         | Used when a call names none; with one connection it is that one                                                                                          | empty            |
| `rows`                                      | Rows in a result page (1-200)                                                                                                                            | 50               |
| `cellChars`                                 | Characters kept of one cell (10-300)                                                                                                                     | 120              |
| `outputChars`                               | Characters of one result; rows past it go to the next page (1000-40000)                                                                                  | 12000            |
| `timeoutSeconds`                            | A statement running longer is stopped (1-600)                                                                                                            | 30               |
| `maxOutputBytes`                            | Bytes `psql`/`mysql` may print before reading stops (10 KB - 50 MB)                                                                                      | 2000000          |
| `nullText`                                  | How NULL is written in a result                                                                                                                          | `NULL`           |
| `tablesShown` / `previewRows` / `panelRows` | Tables listed in the panel (1-60), preview rows of a table (1-20), rows of a typed query (1-30)                                                          | 25 / 5 / 10      |
| `psql` / `mysql`                            | The client programs (names found on `PATH` and the usual install folders, or absolute paths)                                                             | `psql` / `mysql` |

## Passwords

Enter a connection's password under **Settings → Plugins → Package secrets** (the secret is named by the connection id) and set `"passwordSecret": true` on the connection: the host keeps it in its credential store, hands it over for each call only (as `PGPASSWORD` / `MYSQL_PWD` to the client, never in arguments) and masks it in everything the package returns. It wins over `passwordFile`. The alternatives below still work.

The host's credential store is not readable by packages, so this package never sees a stored secret and keeps none of its own. Keep a database password out of the settings file by using one of: `passwordFile` (read on each call, handed to the client in `PGPASSWORD` / `MYSQL_PWD`, never in arguments or in a result), the client's own `~/.pgpass` or `~/.my.cnf`, or a passwordless local role (a unix socket). The clients run in a small fixed environment (`PATH`, `HOME`, `TMPDIR`), not the runtime's.

## Paging and caps

A result page holds `rows` rows (or `limit`), cut further to `outputChars`. A truncated result says so and names the `offset` for the next call. A SQLite result is read lazily; for Postgres and MySQL the client's output is read up to `maxOutputBytes` and then stopped, so put a `LIMIT` in a query over a huge table. Wide results show the first 40 columns.

## Limits

NULL in MySQL output is indistinguishable from the text `NULL` (the batch format has no marker); Postgres and SQLite keep them apart. A table's row count is the catalog's estimate. Only the default schema's tables are listed bare in Postgres; others appear as `schema.table`. A SQLite statement is run in a child Node process, so a slow one is stopped at the timeout or on cancel; `db.execute` stopped that way may or may not have committed (the result says so).

## Production and superusers

`db.execute` on a connection whose id, host, database or file path names production (`prod` anywhere in the name (not `nonprod` or `non-prod`), `prd` or `live` as a word, or `live` at the start) runs only after you confirm it in a dialog. A PostgreSQL superuser gets a warning on results, and `db.query` is refused when the connection is read-only: use an ordinary role.
