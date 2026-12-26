# Database migrations

The plugin finds the migration
tool a project uses from its files, shows the migrations in the order they run with their applied or pending
state and the SQL (or code) of each, and creates, applies or rolls back migrations with the project's own tool,
after you approve it. Before it changes a production-looking database it also asks you, naming the host.

## Install

```sh
sypi --plugin install db-migrations
```

Or open `/plugins` in a session, choose **Database migrations**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                                   | What it does                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/migrate`                                | A panel: chips for the tool and the applied / pending counts, a table of the migrations (newest page first), a choice of the migration whose text is drawn as a code block (both files for up/down tools), a name field with **Create migration**, **Apply pending** and **Roll back one**, **Older** / **Newer**, **Rescan**. |
| `/migrate apply\|rollback\|create <name>` | Hands the run to `migrations.apply` as a run of its own (no model turn): the tool's approval prompt, guard, limits and Jobs-tray entry apply.                                                                                                                                                                                  |
| `migrations.status`                       | A table of `migration` and `status` (applied, pending, failed, unknown), counts, notes. `refresh` scans again.                                                                                                                                                                                                                 |
| `migrations.apply`                        | `action`: `apply` runs the pending migrations, `rollback` undoes the newest applied one, `create` writes a new migration called `name`. Waits up to `waitSeconds`, then keeps running as a background job.                                                                                                                     |

The panel's buttons do not run anything: they put `/migrate apply`, `/migrate rollback` or `/migrate create <name>`
in the message box, so every change goes through the approval prompt.

## Supported tools

Detected from the project's files, in this order (the first match is used; the others are named in a note; the
`tool` setting picks one).

| Tool           | Detected by                                                | Status                            | Apply                   | Roll back one              | Create                              |
| -------------- | ---------------------------------------------------------- | --------------------------------- | ----------------------- | -------------------------- | ----------------------------------- |
| Prisma         | `schema.prisma`                                            | `prisma migrate status`           | `prisma migrate deploy` | not possible               | `prisma migrate dev --create-only`  |
| Drizzle Kit    | `drizzle.config.*`                                         | none (state unknown)              | `drizzle-kit migrate`   | not possible               | `drizzle-kit generate --name`       |
| Knex           | `knexfile.*`                                               | `knex migrate:list`               | `knex migrate:latest`   | `knex migrate:rollback`    | `knex migrate:make`                 |
| TypeORM        | `typeorm` dependency and a data source or `ormconfig.json` | `typeorm migration:show`          | `migration:run`         | `migration:revert`         | `migration:create`                  |
| Sequelize      | `.sequelizerc` or `sequelize-cli`                          | `sequelize db:migrate:status`     | `db:migrate`            | `db:migrate:undo`          | `migration:generate --name`         |
| Alembic        | `alembic.ini`                                              | `alembic history -i`              | `alembic upgrade head`  | `alembic downgrade -1`     | `alembic revision -m`               |
| Django         | `manage.py`                                                | `manage.py showmigrations --plan` | `migrate`               | `migrate <app> <previous>` | `makemigrations --name`             |
| Rails          | `db/migrate` and a Gemfile or `bin/rails`                  | `rails db:migrate:status`         | `rails db:migrate`      | `rails db:rollback`        | `rails generate migration`          |
| Diesel         | `diesel.toml`, or the `diesel` crate and `migrations/`     | `diesel migration list`           | `migration run`         | `migration revert`         | `migration generate`                |
| SQLx           | the `sqlx` crate and `migrations/`                         | `sqlx migrate info`               | `sqlx migrate run`      | `sqlx migrate revert`      | `sqlx migrate add`                  |
| Flyway         | `flyway.conf`, or `V<n>__*.sql` files                      | `flyway info`                     | `flyway migrate`        | `flyway undo` (paid)       | none: add `V<n>__name.sql` yourself |
| goose          | SQL files with `-- +goose Up`                              | `goose -dir D status`             | `goose up`              | `goose down`               | `goose create name sql`             |
| golang-migrate | `NNN_name.up.sql` files                                    | `migrate version`                 | `migrate up`            | `migrate down 1`           | `migrate create -ext sql -seq`      |

Local tools are preferred: `node_modules/.bin/<tool>`, `.venv/bin/python`, `bin/rails`; otherwise the program must be
on `PATH` (the `path` setting adds folders). A missing tool is a note and the states read `unknown`; nothing is installed.
Drizzle Kit has no status command, so its migrations are listed without a state.

## Production guard

The database address is read from the workspace's env files (`envFiles`, default `.env.local` then `.env`) under the
variable `urlVariable` (default `DATABASE_URL`); it is passed to the tool, and the commands get no other inherited
environment. When `guard` is `refuse` (default), **apply and rollback ask you first** if the address looks like
production, naming the host; declining, or a session that cannot show the question, refuses the run. It looks like
production when it matches one of `productionPatterns` (`prod`, `prd`, `production` or `live` as a word) or, with
`remoteIsProduction`, when its host is not this machine (`localhost`, loopback, `*.local`, `host.docker.internal`, a bare
service name such as `db`). Creating a migration is not guarded. No address found means no guard; the status note says
so. The address and its password are never shown: tool output and notes have them replaced by `[redacted]`.

## Consent

`migrations.status` asks on every call, because the status command runs the project's own code and connects to the database; the panel runs the same command for you. `migrations.apply` changes
the database or the project, so the host asks for each call until you grant it for the session; `/migrate apply` reaches
it the same way. Only one migration command runs at a time.

## Limits worth knowing

- Commands run inside the plugin process without a shell, in the workspace, with a fixed environment, and end when SyPi
  stops. A run is registered with the host (`job.register`): it shows in the Jobs tray and `/jobs` with its output.
- A scan is kept for `cacheSeconds`; a run, Rescan or a changed setting drops it.
- Django rolls back the newest applied migration of its app to the one before it (or `zero`).
- Monorepos: only the workspace root is looked at; `directory` points at another migrations folder.
- Alembic lists revisions in chain order, read from each file's `revision` and `down_revision`.

## Settings

Settings > Plugins tab > Package settings > Database migrations settings; every field is optional.

| Setting                                        | Default                                               | Meaning                                                                  |
| ---------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------ |
| `enabled`                                      | `true`                                                | Turn the tools and panel off without removing the plugin.                |
| `tool`                                         | `auto`                                                | One of the tools above to use instead of the first detected.             |
| `directory`                                    | empty                                                 | The migrations folder (workspace-relative); empty uses the tool's own.   |
| `path`                                         | `[]`                                                  | Absolute folders searched for programs first.                            |
| `guard`                                        | `refuse`                                              | `refuse` or `off`.                                                       |
| `urlVariable` / `envFiles`                     | `DATABASE_URL` / `.env.local`, `.env`                 | The variable and the files it is read from.                              |
| `productionPatterns`                           | `(^\|[^a-z])(prod\|prd\|production\|live)([^a-z]\|$)` | Regular expressions on the address that make it production.              |
| `remoteIsProduction`                           | `true`                                                | A host other than this machine counts as production.                     |
| `timeoutSeconds` / `cacheSeconds`              | 60 / 30                                               | Status command time limit; how long a scan is reused.                    |
| `waitSeconds` / `runTimeoutSeconds`            | 60 / 600                                              | How long a call waits for a run; how long a run may take.                |
| `outputBytes`                                  | 12000                                                 | Output kept per stream.                                                  |
| `hostJobs`                                     | `true`                                                | List runs in the host's Jobs tray.                                       |
| `rowsShown` / `toolRows` / `previewBytes`      | 10 / 100 / 6000                                       | Migrations per panel page; rows `migrations.status` returns; text shown. |
| `applyLabel` / `rollbackLabel` / `createLabel` | Apply pending / Roll back one / Create migration      | Button labels.                                                           |
| `appliedTone` / `pendingTone` / `failedTone`   | success / warning / danger                            | Chip tones (`neutral`, `info`, `success`, `warning`, `danger`).          |
