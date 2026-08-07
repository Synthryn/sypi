# sypi-code-intel

Adds one `code_intel` tool for language-server diagnostics, definitions, references, hover, rename previews and edits, code actions, workspace symbols, and inlay hints. Language servers start lazily by file type and communicate over LSP stdio. Host-resolved `codeIntel.servers` settings may override launch commands; `SYPI_LSP_SERVERS` and language-specific environment variables remain explicit binary overrides. The package persists nothing. Rename and applied code-action operations may edit project files.

## Requirements

- SyPi extension API `>=0.3 <0.4`
- npm for catalog installation
- A language server on `PATH` for each used language; TypeScript/JavaScript defaults to `typescript-language-server`
