# Terraform (optional)

`@sypi/terraform` is separately installed; core neither imports nor bundles it. It works through the
`terraform` or `tofu` program already on your machine (nothing is downloaded) so the agent and you can
plan a directory, review what changes, check it and apply exactly what was reviewed, with every apply
asked about first.

## What it adds

| Surface                     | What it does                                                                                                                                                                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/tf [directory]`           | A panel: program, workspace and directory badges, change chips (to add, to change, to destroy, to replace), a table of the resources a plan changes, the attributes of the chosen one as a diff, buttons to Plan, Validate, Check format and List state, and a box for the directory. |
| `tf.plan`                   | Runs `plan -out` into the plugin's private folder and reads it back (`show -json`): a table of resources with create / update / delete / replace, and in `text` each resource's attribute differences. Returns a **digest** naming the saved plan. `destroy` plans a teardown.        |
| `tf.validate` (read-only)   | `validate -json`: the diagnostics as a table, details as text.                                                                                                                                                                                                                        |
| `tf.fmt` (read-only)        | `fmt -check`: the files that would be reformatted, with their diff (`fmtDiff`). Changes no file.                                                                                                                                                                                      |
| `tf.state.list` (read-only) | The resource addresses in the state, with type and kind (managed or data).                                                                                                                                                                                                            |
| `tf.state.show` (read-only) | One resource as the state records it.                                                                                                                                                                                                                                                 |
| `tf.apply`                  | Applies a saved plan, only by its digest. Asks every call. Runs as a host job: the output streams to the Jobs tray and the call waits for it while the host allows.                                                                                                                   |
| Status segment              | `tf <workspace>` for the default directory (`dir`), in the host's danger colour in a protected place. Read from `.terraform/environment`; no process is started and nothing runs on a timer.                                                                                          |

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

The panel never applies. After a plan it offers **Ask the agent to apply it**, which only fills the message
(`client:insert`); the apply then goes through the agent and its every-call approval.

An apply is registered with the host as a job (`job.register`) before it starts: if the host refuses the
registration nothing runs. If the host's deadline for the call passes while it is still running, the call
returns `status: "running"` with the job id and the apply continues; stop in the Jobs tray interrupts it
(an interrupt, never a kill: Terraform finishes what is in flight and releases the state lock). After
`applyTimeoutSeconds` it is interrupted the same way.

## Protected places

`protectedDirs` (a case-insensitive regular expression on the directory relative to the workspace, default
matching `prod`, `production`, `live` path segments) and `protectedWorkspaces` (on the Terraform workspace name)
mark a place protected. It shows in the danger tone in the panel and the status line, and `protectedApply`
decides what an apply there does: `call` (default) refuses it unless the call sets `allowProtected: true`, `never`
refuses it always, `allow` removes the guard. Planning and reading are never blocked.

## Secrets

Values Terraform marks sensitive show as `(sensitive)`. Values of attributes whose name matches
`maskAttributes` (default: password, secret, token, private_key, access_key, api_key, credential) show as
`(hidden)` in plan text and in `tf.state.show`. Plan files can hold secrets; they live in the package's private
data folder (mode 0600) and the newest `keepPlans` are kept. The program runs with a fixed environment: `PATH`,
`HOME`, `TF_IN_AUTOMATION`, `TF_INPUT=0`, `CHECKPOINT_DISABLE`, and the variables whose names start with a
`passEnv` prefix (`TF_CLI_ARGS*` is never passed, so a variable cannot add flags to a plan or an apply). Nothing
goes through a shell; resource addresses and directories never start with `-`.

## Settings

Profile editor, Plugins, Review package settings; every field is optional.

| Setting                                                           | Default                                                 | Meaning                                                                                         |
| ----------------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `enabled`                                                         | `true`                                                  | Turn the tools, panel and status off without removing the plugin.                               |
| `binary`                                                          | `auto`                                                  | `terraform`, `tofu`, `auto` (first found, in that order) or an absolute path.                   |
| `path`                                                            | `[]`                                                    | Absolute folders searched before `PATH` and the usual install folders.                          |
| `dir`                                                             | `.`                                                     | The directory (relative to the workspace) a call uses when it names none.                       |
| `protectedDirs`, `protectedWorkspaces`                            | `prod`/`production`/`live` patterns                     | What counts as protected; empty matches nothing.                                                |
| `protectedApply`                                                  | `call`                                                  | `call`, `never` or `allow`.                                                                     |
| `planTimeoutSeconds`, `readTimeoutSeconds`, `applyTimeoutSeconds` | `300`, `60`, `1800`                                     | Time limits (past them the program is interrupted).                                             |
| `lockTimeoutSeconds`                                              | `10`                                                    | How long a plan or apply waits for the state lock.                                              |
| `planMaxAgeMinutes`, `keepPlans`                                  | `240`, `10`                                             | How long a saved plan can be applied, and how many are kept.                                    |
| `outputBytes`, `rows`                                             | `24000`, `100`                                          | Bytes of command output kept (the end), rows of a result table.                                 |
| `attributeLimit`, `valueChars`                                    | `20`, `80`                                              | Attributes shown per resource in plan text, characters of a value.                              |
| `maskAttributes`                                                  | secret-like names                                       | Case-insensitive regular expression of attribute names whose values are hidden.                 |
| `passEnv`                                                         | `TF_`, `AWS_`, `ARM_`, `GOOGLE_`, ...                   | Environment variable name prefixes handed to the program.                                       |
| `fmtDiff`                                                         | `true`                                                  | Whether `tf.fmt` also shows each file's diff.                                                   |
| `panelRows`, `panelAttributes`                                    | `12`, `12`                                              | Rows of the change table and attribute lines of the chosen resource in the panel.               |
| `statusSegment`, `statusFormat`, `statusTone`                     | `true`, `tf {workspace}`, `true`                        | The status segment, its text (`{workspace}`, `{dir}`) and the danger tone in a protected place. |
| `chipFormat`, `actionLabels`                                      | `{count} {action}`, to add / change / destroy / replace | The change chips and the names the table uses.                                                  |

To keep the panel beside the conversation, name `terraform` under _Plugins > Panels docked in a sidebar_
(`pluginViews.dockedPanels`) in the client settings.

## Not included

No `init` (it downloads providers), no `workspace select/new`, no `import`, no `state rm/mv`, no applying
anything but a saved plan, and no auto-approve. Run `terraform init` yourself in a new directory; `plan` and
`validate` then say so if it is missing.
