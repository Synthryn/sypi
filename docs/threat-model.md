# Threat model

What SyPi defends, against whom, and what is left. How each control works is in
[Security](security.md) and [Permissions](permissions.md); report a hole privately as
[SECURITY.md](https://github.com/Synthryn/sypi/blob/master/SECURITY.md) says.
Reaching SyPi from another device, which is not built, has
[its own page](remote-access-threat-model.md).

## What is protected, and from whom

SyPi protects your source code, your credentials (provider keys, plugin secrets, MCP environment),
your shell and your terminal.

Model output, files, web pages, tool results, repositories, plugins and MCP servers are untrusted.
The boundary is your operating system user: a program that already runs as you can do what SyPi can.
The runtime enforces permissions, but SyPi as a whole is not an OS sandbox.

## Threats

What is left in the last column is accepted as it stands; no work is planned for it.

| Threat                                                                    | What stands against it                                                                                                                                                                                  | What is left                                                                                                                                   |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Text from a file, page or tool result steers the model (prompt injection) | Such text is labelled untrusted and approves nothing; tools ask according to the approval mode                                                                                                          | A convincing text can still make the model propose a command that you approve. With automatic approval only the command rules stand in the way |
| A repository runs code when you open it                                   | SyPi's own git calls switch off the programs a repository's git settings can name; the version segment never runs a tool inside the folder; [folder trust](configuration.md#folder-trust) can ask first | Folder trust is off by default, so rule files are read without a question                                                                      |
| A plugin does more than it declares                                       | Effects routed through the host are checked against its permissions; `plugins.sandbox` confines unofficial plugins' processes (macOS, Linux)                                                            | Official plugins, and every plugin on Windows or with the switch off, have your user's access                                                  |
| An MCP server misbehaves                                                  | Consent is bound to the server, the tool's description and the arguments; a changed description asks again; private network addresses are refused                                                       | A local server runs as you. Its results are untrusted text, as in the first row                                                                |
| An editor connected over ACP misbehaves                                   | The server uses stdin and stdout and opens no port; only a clear yes approves                                                                                                                           | The editor is trusted as you are                                                                                                               |
| Secrets reach a transcript, a log or the screen                           | [Redaction](security.md#redaction)                                                                                                                                                                      | Patterns miss some formats. The model and the files on disk get [unmasked text](security.md#what-is-stored-unmasked)                           |
| Data leaves the machine unasked                                           | [The list of requests](security.md#what-leaves-your-machine); offline mode stops the version check and plugin requests                                                                                  | Every turn carries the working directory, the branch and the rule files                                                                        |
| Another program reads SyPi's files                                        | Conversations and credential files can be read by your user only; the runtime socket needs a token                                                                                                      | Any program running as you can read them, and so can anyone with your backups. Without an OS secret store, credentials are not encrypted       |
| A command reaches a path it should not                                    | Deny and ask rules, questions for critical commands, the optional command sandbox                                                                                                                       | The command sandbox is off by default. Without it the rules read the command's text, which a determined command can get around                 |
