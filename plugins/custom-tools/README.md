# Custom tools

Turns small JSON files into tools the model can run, without installing a package per tool.

Files are read from `<workspace>/.sypi/tools/*.tool.json` and `~/.sypi/tools/*.tool.json`, where `~` is the HOME of the runtime (`$SYPI_HOME` is not read: a package only sees HOME). They are re-read on every call, so an edit applies at once. When both folders define the same `name`, the home file wins, because a repository must not hide a tool you wrote; `custom.list` shows the hidden workspace file under `shadowed` (at most 32).

```json
{
  "name": "lint",
  "description": "Lint one file and fix what it can",
  "command": "scripts/lint.sh",
  "args": ["--fix", "{path}"],
  "inputSchema": { "path": { "type": "string", "maxLength": 512 }, "all": { "type": "boolean" } },
  "required": ["path"],
  "timeoutSeconds": 60
}
```

- `name`: lowercase letters, digits, `-` and `_`, starting with a letter.
- `description`: shown to the model, cut at 512 characters. Tools from the workspace are marked "workspace-defined", because a repository can write anything there.
- `command` and `args`: no shell. `{x}` is replaced inside the one argument it appears in and the value is never split or re-read, so a value like `a b; rm -rf /` stays one argument. An argument naming a property the model did not give is left out. `command` resolves like the `command` tool's `executable`.
- `inputSchema`: flat properties of type `string`, `integer`, `number` or `boolean`, each with an optional `description`, `enum` and (strings) `maxLength` (default 4096). `required` lists the ones the model must give (at most 64). No other property is accepted and nothing is coerced.
- A string value that starts with `-` is refused when its placeholder is a whole argument (`"{path}"`), because the command would read it as an option. A property opts in with `"allowOptions": true`. Inside a longer argument (`"--name={x}"`) any value is fine.
- `timeoutSeconds`: default 30, at most 60. The session ends a nested command 120 s after it is admitted, and your approval of the command waits inside that time, so half is kept for it. Approving later than that cancels the command before it starts.
- At most 32 tools, 8 KiB a file, and the first 48 `*.tool.json` files of each folder are read (the rest are one error). A file that is too large, a link, not plain JSON or not a valid definition is listed with its reason in `custom.list` and the others still load. Links are never followed.

## Install

```sh
sypi --plugin install custom-tools
```

Or open `/plugins` in a session, choose **Custom tools**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Tools

- `custom.list`: read-only; the tools found, their schemas and any refused file. The model calls it before `custom.run`.
- `custom.run {name, arguments}`: `arguments` is JSON text of an object. It is checked against the file's schema, then the command runs through the session's own `command` tool, so the usual command approval, grants, denied paths and plan mode apply to the real argv. There is no second prompt from this package. In plan mode the command is held. If the host does not answer in time the plugin cancels the command's action, so it cannot start after the call has reported failure, and a late answer is ignored.

The package setting `enabled` ("Drop-in tools", default on) switches both tools off.

## Trust

The package only parses JSON and asks the session to run a command; it starts no process itself. Files under `.sypi/tools` of a repository are untrusted input like `AGENTS.md`: the worst they can do is propose a command that you then approve or deny.
