# Terraform

The plugin works through the
`terraform` or `tofu` program already on your machine (nothing is downloaded) so the agent and you can
plan a directory, review what changes, check it and apply exactly what was reviewed, with every apply
asked about first.

## Install

```sh
sypi --plugin install terraform
```

Or open `/plugins` in a session, choose **Terraform**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                         | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/tf [directory]`               | A panel built for a phone: stacked rows, short labels with a glyph, one tap each. Program, workspace and directory badges; root modules found below the workspace as buttons to pick from; change chips (to add, to change, to destroy, to replace); destroys and replacements named in the danger tone above the table; a table of the resources a plan changes, paged with Previous / Next; the attributes of the chosen one as a diff; buttons to Plan, Apply, Validate, Check format, List state and Workspaces, and a box for any other directory. |
| `tf.plan`                       | Runs `plan -out` into the plugin's private folder and reads it back (`show -json`): a table of resources with create / update / delete / replace, and in `text` each resource's attribute differences. Returns a **digest** naming the saved plan. A teardown is planned by `tf.plan.destroy`, its own tool.                                                                                                                                                                                                                                            |
| `tf.plan.summary` (read-only)   | A page of a saved plan, by digest: the same table and attribute text as `tf.plan`, `pageRows` resources a page, the counts always those of the whole plan. Runs nothing against the infrastructure (it reads the saved file with `show -json`).                                                                                                                                                                                                                                                                                                         |
| `tf.validate`                   | `validate -json`: the diagnostics as a table, details as text. Asks every call: it runs the providers.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `tf.fmt` (read-only)            | `fmt -check`: the files that would be reformatted, with their diff (`fmtDiff`). Changes no file.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `tf.state.list` (read-only)     | The resource addresses in the state, with type and kind (managed or data).                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `tf.state.show`                 | One resource as the state records it. Asks every call: it runs the providers and may show secrets.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `tf.workspace.list` (read-only) | The workspaces of a directory, the current one marked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `tf.workspace.select`           | Makes another existing workspace the directory's current one. Asks every call. A saved plan still applies only to the workspace it was made for.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `tf.apply`                      | Applies a saved plan, only by its digest. Asks every call. Runs as a host job: the output streams to the Jobs tray and the call waits for it while the host allows.                                                                                                                                                                                                                                                                                                                                                                                     |
| Status segment                  | `tf <workspace>` for the default directory (`dir`), in the host's danger colour in a protected place. Read from `.terraform/environment`; no process is started and nothing runs on a timer.                                                                                                                                                                                                                                                                                                                                                            |

A call refused before anything ran (no program, a directory outside the workspace, an unknown digest, a
protected place) comes back as a result with `refused: true` and the reason.

## Apply only what was reviewed

`tf.plan` saves the plan file under a digest of its bytes, the directory and the workspace. `tf.apply`
takes that digest and nothing else that selects what runs:

- the file must still exist, hash to the digest, be younger than `planMaxAgeMinutes`, and have been made by the
  same program (`terraform` or `tofu`) the settings select;
- it runs in the directory and workspace it was planned for (`TF_WORKSPACE` is set explicitly; a call naming
  another `dir` is refused);
- it is single use: after a successful apply the plan is deleted (Terraform also refuses a stale plan);
- one apply per directory and workspace at a time.

The panel's **Apply** button applies the same saved plan and nothing else. Pressing it shows the counts
("2 to add, 1 to change, 2 to destroy"), the directory and workspace and the command, and waits: **Confirm**
applies. A plan that destroys or replaces resources, or sits in a protected place, needs a second Confirm that
lists what is destroyed first. A `protectedApply` of `never` still refuses. The panel waits about 20 seconds
for the job; a longer apply keeps running in the Jobs tray. Nothing in the panel runs an apply without that
Confirm, and any other press drops a pending apply.

An apply is registered with the host as a job (`job.register`) before it starts: if the host refuses the
registration nothing runs. If the host's deadline for the call passes while it is still running, the call
returns `status: "running"` with the job id and the apply continues; stop in the Jobs tray interrupts it
(an interrupt, never a kill: Terraform finishes what is in flight and releases the state lock). After
`applyTimeoutSeconds` it is interrupted the same way.

## Large plans

`terraform show -json` of a real plan is megabytes, so it is read whole (up to 32 MB; a larger one is refused,
never guessed at). A result lists `pageRows` resources (default 25) with their attribute text, so it stays well
inside the host's response limit; its summary says `Page 1 of 5` and `tf.plan.summary` with the digest and a
`page` returns the rest. The panel pages the same plan `panelRows` at a time.

## Protected places

`protectedDirs` (a case-insensitive regular expression on the directory relative to the workspace, default
matching `prod`, `prd`, `production` or `live` as a word) and `protectedWorkspaces` (on the Terraform workspace name)
mark a place protected. It shows in the danger tone in the panel and the status line, and `protectedApply`
decides what an apply there does: `call` (default) asks you in a separate question that names the target, `never`
refuses it always, `allow` removes the guard. Planning and reading are never blocked.

`tf.validate`, `tf.state.show` and `tf.plan` start the providers under `.terraform`, so they are refused when git
tracks a file there (a cloned repository would otherwise run its own programs).

## Secrets

Values Terraform marks sensitive show as `(sensitive)`. Values of attributes whose name matches
`maskAttributes` (default: password, secret, token, private_key, access_key, api_key, credential) show as
`(hidden)` in plan text and in `tf.state.show`. Plan files can hold secrets; they live in the package's private
data folder (mode 0600) and the newest `keepPlans` are kept. The program runs with a fixed environment: `PATH`,
`HOME`, `TF_IN_AUTOMATION`, `TF_INPUT=0`, `CHECKPOINT_DISABLE`, and the runtime variables whose names start with an
`envPassthroughPrefixes` prefix, for example `["TF_", "AWS_"]` (none by default; `TF_CLI_ARGS*` is never passed, so a variable cannot add flags to a plan or an apply). Nothing
goes through a shell; resource addresses and directories never start with `-`.

## Settings

Settings > Plugins tab > Package settings > Terraform settings; every field is optional.

| Setting                                                           | Default                                                                                                | Meaning                                                                                         |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `enabled`                                                         | `true`                                                                                                 | Turn the tools, panel and status off without removing the plugin.                               |
| `binary`                                                          | `auto`                                                                                                 | `terraform`, `tofu`, `auto` (first found, in that order) or an absolute path.                   |
| `path`                                                            | `[]`                                                                                                   | Absolute folders searched before `PATH` and the usual install folders.                          |
| `dir`                                                             | `.`                                                                                                    | The directory (relative to the workspace) a call uses when it names none.                       |
| `protectedDirs`, `protectedWorkspaces`                            | `prod`, `prd`, `production` or `live` as a word; workspaces also when they start with `prod` or `live` | What counts as protected; empty matches nothing.                                                |
| `protectedApply`                                                  | `call`                                                                                                 | `call`, `never` or `allow`.                                                                     |
| `planTimeoutSeconds`, `readTimeoutSeconds`, `applyTimeoutSeconds` | `300`, `60`, `1800`                                                                                    | Time limits (past them the program is interrupted).                                             |
| `lockTimeoutSeconds`                                              | `10`                                                                                                   | How long a plan or apply waits for the state lock.                                              |
| `planMaxAgeMinutes`, `keepPlans`                                  | `240`, `10`                                                                                            | How long a saved plan can be applied, and how many are kept.                                    |
| `outputBytes`, `rows`, `pageRows`                                 | `24000`, `100`, `25`                                                                                   | Bytes of command output kept (the end), rows of a result table, resources a plan page lists.    |
| `attributeLimit`, `valueChars`                                    | `20`, `80`                                                                                             | Attributes shown per resource in plan text, characters of a value.                              |
| `maskAttributes`                                                  | secret-like names                                                                                      | Case-insensitive regular expression of attribute names whose values are hidden.                 |
| `envPassthroughPrefixes`                                          | `[]`                                                                                                   | Runtime environment variable name prefixes handed to the program.                               |
| `fmtDiff`                                                         | `true`                                                                                                 | Whether `tf.fmt` also shows each file's diff.                                                   |
| `panelRows`, `panelAttributes`                                    | `12`, `12`                                                                                             | Rows of the change table and attribute lines of the chosen resource in the panel.               |
| `statusSegment`, `statusFormat`, `statusTone`                     | `true`, `tf {workspace}`, `true`                                                                       | The status segment, its text (`{workspace}`, `{dir}`) and the danger tone in a protected place. |
| `chipFormat`, `actionLabels`                                      | `{count} {action}`, to add / change / destroy / replace                                                | The change chips and the names the table uses.                                                  |

To keep the panel beside the conversation, name `terraform` under _Plugins > Panels docked in a sidebar_
(`pluginViews.dockedPanels`) in the client settings.

## Not included

No `init` (it downloads providers), no `workspace new/delete`, no `import`, no `state rm/mv`, no applying
anything but a saved plan, and no auto-approve. Run `terraform init` yourself in a new directory; `plan` and
`validate` then say so if it is missing.
